import { Elysia, t } from "elysia";

import { BaseHtml } from "../../components/base";
import { Header } from "../../components/header";
import {
  ALLOW_UNAUTHENTICATED,
  BRANDING,
  HIDE_HISTORY,
  HTTP_ALLOWED,
  WEBROOT,
} from "../../helpers/env";
import { userService } from "../../services/user";
import { audit } from "../audit";
import { claimToken, findValidToken, unclaimToken } from "../tokens";
import { AdminActionError, createUser } from "../users";

function InvitePage({ email, locked, error }: { email: string; locked: boolean; error?: string }) {
  return (
    <BaseHtml webroot={WEBROOT} title="ConvertX | Accept invite">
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
            <h1 class="mb-4 text-xl">You're invited</h1>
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
                Email
                <input
                  type="email"
                  name="email"
                  class="rounded-sm bg-neutral-800 p-3"
                  value={email}
                  readonly={locked}
                  autocomplete="email"
                  required
                />
              </label>
              <label class="flex flex-col gap-1">
                Choose a password (at least 8 characters)
                <input
                  type="password"
                  name="password"
                  class="rounded-sm bg-neutral-800 p-3"
                  autocomplete="new-password"
                  minlength="8"
                  required
                />
              </label>
              <input type="submit" value="Create account" class="w-full btn-primary" />
            </form>
          </article>
        </main>
      </>
    </BaseHtml>
  );
}

function Expired() {
  return (
    <BaseHtml webroot={WEBROOT} title="ConvertX | Invite">
      <main class="w-full flex-1 p-4">
        <article class="article">
          <h1 class="mb-2 text-xl">This invite link is no longer valid</h1>
          <p>It was already used, revoked, or it expired. Ask for a new one.</p>
        </article>
      </main>
    </BaseHtml>
  );
}

export const invite = new Elysia()
  .use(userService)
  .get(
    "/invite/:token",
    ({ params, set }) => {
      const row = findValidToken("invite", params.token);
      if (!row) {
        set.status = 410;
        return <Expired />;
      }
      return <InvitePage email={row.email ?? ""} locked={!!row.email} />;
    },
    { params: t.Object({ token: t.String() }) },
  )
  .post(
    "/invite/:token",
    async ({ params, body, set, jwt, redirect, cookie: { auth } }) => {
      const row = findValidToken("invite", params.token);
      if (!row) {
        set.status = 410;
        return <Expired />;
      }
      const email = row.email ?? body.email;
      if (!claimToken(row.id)) {
        set.status = 410;
        return <Expired />;
      }
      try {
        const id = await createUser(email, body.password, "user");
        audit(id, "invite.accept", email);
        auth?.set({
          value: await jwt.sign({ id: String(id) }),
          httpOnly: true,
          secure: !HTTP_ALLOWED,
          maxAge: 60 * 60 * 24 * 7,
          sameSite: "strict",
        });
        return redirect(`${WEBROOT}/`, 302);
      } catch (e) {
        unclaimToken(row.id);
        if (e instanceof AdminActionError) {
          set.status = 400;
          return <InvitePage email={email} locked={!!row.email} error={e.message} />;
        }
        throw e;
      }
    },
    {
      params: t.Object({ token: t.String() }),
      body: t.Object({ email: t.String(), password: t.String() }),
    },
  );
