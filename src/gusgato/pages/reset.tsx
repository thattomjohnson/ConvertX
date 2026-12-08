import { Elysia, t } from "elysia";

import { BaseHtml } from "../../components/base";
import { Header } from "../../components/header";
import { ALLOW_UNAUTHENTICATED, BRANDING, HIDE_HISTORY, WEBROOT } from "../../helpers/env";
import { audit } from "../audit";
import { db } from "../db";
import { sendResetEmail } from "../emails";
import { mailEnabled, recentTo } from "../mail";
import { claimToken, findValidToken, unclaimToken } from "../tokens";

const PER_ADDRESS_PER_HOUR = 3;
const PER_IP_PER_HOUR = 10;
const ipHits = new Map<string, number[]>();

function ipAllowed(ip: string): boolean {
  const now = Date.now();
  const hits = (ipHits.get(ip) ?? []).filter((t) => now - t < 3600_000);
  if (hits.length >= PER_IP_PER_HOUR) {
    ipHits.set(ip, hits);
    return false;
  }
  hits.push(now);
  ipHits.set(ip, hits);
  return true;
}

function Page({ title, children }: { title: string; children: JSX.Element }) {
  return (
    <BaseHtml webroot={WEBROOT} title={`ConvertX | ${title}`}>
      <>
        <Header
          webroot={WEBROOT}
          branding={BRANDING}
          allowUnauthenticated={ALLOW_UNAUTHENTICATED}
          hideHistory={HIDE_HISTORY}
        />
        <main
          class={`
            w-full flex-1 px-2
            sm:px-4
          `}
        >
          <article class="article">
            <h1 class="mb-4 text-xl" safe>
              {title}
            </h1>
            {children}
          </article>
        </main>
      </>
    </BaseHtml>
  );
}

const inputClass = "rounded-sm bg-neutral-800 p-3";

function ForgotForm() {
  return (
    <Page title="Forgot password">
      <form method="post" class="flex flex-col gap-4">
        <label class="flex flex-col gap-1">
          Email
          <input type="email" name="email" class={inputClass} autocomplete="email" required />
        </label>
        <input type="submit" value="Email me a reset link" class="w-full btn-primary" />
      </form>
    </Page>
  );
}

function Sent() {
  return (
    <Page title="Check your email">
      <p>
        If that address has an account, a reset link is on its way. It works once, for 30 minutes.
      </p>
    </Page>
  );
}

function ResetForm({ error }: { error?: string | undefined }) {
  return (
    <Page title="Choose a new password">
      <form method="post" class="flex flex-col gap-4">
        {error ? (
          <div
            class="rounded-sm border border-red-500/40 bg-red-500/10 px-3 py-2 text-red-300"
            role="alert"
          >
            <p safe>{error}</p>
          </div>
        ) : null}
        <label class="flex flex-col gap-1">
          New password (at least 8 characters)
          <input
            type="password"
            name="password"
            class={inputClass}
            autocomplete="new-password"
            minlength="8"
            required
          />
        </label>
        <input type="submit" value="Save password" class="w-full btn-primary" />
      </form>
    </Page>
  );
}

function Invalid() {
  return (
    <Page title="This link is no longer valid">
      <p>
        Reset links work once, for 30 minutes.{" "}
        <a
          class="
          text-accent-600
          hover:underline
        "
          href={`${WEBROOT}/forgot`}
        >
          Ask for a new one.
        </a>
      </p>
    </Page>
  );
}

export const reset = new Elysia()
  .get("/forgot", ({ set }) => {
    if (!mailEnabled()) {
      set.status = 404;
      return "Not found";
    }
    return <ForgotForm />;
  })
  .post(
    "/forgot",
    async ({ body, request, server, set }) => {
      if (!mailEnabled()) {
        set.status = 404;
        return "Not found";
      }
      const ip =
        request.headers.get("cf-connecting-ip") ?? server?.requestIP(request)?.address ?? "local";
      const email = body.email.trim();
      // Same answer whether or not the address exists, so nobody can probe for accounts.
      if (!ipAllowed(ip) || recentTo(email, "reset") >= PER_ADDRESS_PER_HOUR) return <Sent />;
      const user = db
        .query(
          `SELECT u.id, u.email FROM users u LEFT JOIN gx_user_meta m ON m.user_id = u.id
           WHERE lower(u.email) = lower(?) AND COALESCE(m.disabled, 0) = 0`,
        )
        .get(email) as { id: number; email: string } | null;
      if (user) {
        const r = await sendResetEmail(user.id, user.email);
        audit(null, "user.reset_requested", user.email, r.ok ? "sent" : r.reason);
      }
      return <Sent />;
    },
    { body: t.Object({ email: t.String() }) },
  )
  .get(
    "/reset/:token",
    ({ params, set }) => {
      if (!findValidToken("reset", params.token)) {
        set.status = 410;
        return <Invalid />;
      }
      return <ResetForm />;
    },
    { params: t.Object({ token: t.String() }) },
  )
  .post(
    "/reset/:token",
    async ({ params, body, set, redirect }) => {
      const row = findValidToken("reset", params.token);
      if (!row?.user_id || !claimToken(row.id)) {
        set.status = 410;
        return <Invalid />;
      }
      if (body.password.length < 8) {
        unclaimToken(row.id);
        set.status = 400;
        return <ResetForm error="Passwords need at least 8 characters." />;
      }
      const hash = await Bun.password.hash(body.password);
      db.transaction(() => {
        db.query("UPDATE users SET password = ? WHERE id = ?").run(hash, row.user_id);
        db.query("UPDATE gx_user_meta SET temp_password_hash = NULL WHERE user_id = ?").run(
          row.user_id,
        );
        // any other outstanding reset links for this account stop working too
        db.query(
          "UPDATE gx_tokens SET used_at = ? WHERE kind = 'reset' AND user_id = ? AND used_at IS NULL",
        ).run(new Date().toISOString(), row.user_id);
      })();
      audit(row.user_id, "user.reset_done", row.email ?? "");
      return redirect(`${WEBROOT}/login`, 302);
    },
    { params: t.Object({ token: t.String() }), body: t.Object({ password: t.String() }) },
  );
