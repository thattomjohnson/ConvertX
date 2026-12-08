import { Elysia, t } from "elysia";

import { version as upstreamVersion } from "../../../package.json";
import { BaseHtml } from "../../components/base";
import { Header } from "../../components/header";
import {
  ACCOUNT_REGISTRATION,
  ALLOW_UNAUTHENTICATED,
  AUTO_DELETE_EVERY_N_HOURS,
  BRANDING,
  HIDE_HISTORY,
  HTTP_ALLOWED,
  LANGUAGE,
  MAX_CONVERT_PROCESS,
  TIMEZONE,
  WEBROOT,
} from "../../helpers/env";
import { userService } from "../../services/user";
import { accessGuard } from "../access";
import { audit, recentAudit } from "../audit";
import { INVITE_TTL_HOURS, sendInviteEmail, sendResetEmail } from "../emails";
import { mailConfig, mailEnabled, recentMail, sendMail, sentToday } from "../mail";
import {
  deleteJob,
  deleteUserEverywhere,
  formatBytes,
  listJobs,
  purgeOlderThan,
  totalDiskUsage,
  userDiskUsage,
} from "../storage";
import { createToken, openInvites, revokeToken } from "../tokens";
import {
  AdminActionError,
  createUser,
  emailOf,
  generatePassword,
  isAdmin,
  listUsers,
  setDisabled,
  setRole,
  setTemporaryPassword,
} from "../users";
import { GUSGATO_SOURCE_URL, GUSGATO_VERSION } from "../version";

const tabs = [
  ["", "Overview"],
  ["/users", "Users"],
  ["/invites", "Invites"],
  ["/jobs", "Jobs & storage"],
  ["/settings", "Settings"],
  ["/audit", "Audit log"],
] as const;

const fmtTime = (iso: string | null) =>
  iso
    ? new Date(iso).toLocaleString(LANGUAGE, {
        timeZone: TIMEZONE,
        dateStyle: "medium",
        timeStyle: "short",
      })
    : "never";

const tableClass = `
  w-full table-auto text-left text-sm
  [&_td]:px-2 [&_td]:py-2
  [&_th]:px-2 [&_th]:py-2
  [&_tr]:border-b [&_tr]:border-neutral-800
`;

const smallBtn = `
  cursor-pointer rounded-sm bg-neutral-700 px-2 py-1 text-xs
  hover:bg-neutral-600
`;
const dangerBtn = `
  cursor-pointer rounded-sm bg-red-800 px-2 py-1 text-xs text-white
  hover:bg-red-700
`;

function Notice({ msg, err }: { msg?: string | undefined; err?: string | undefined }) {
  if (err) {
    return (
      <div
        class="mb-4 rounded-sm border border-red-500/40 bg-red-500/10 px-3 py-2 text-red-300"
        role="alert"
      >
        <p safe>{err}</p>
      </div>
    );
  }
  if (msg) {
    return (
      <div
        class={`
          mb-4 rounded-sm border border-accent-500/40 bg-accent-500/10 px-3 py-2 text-neutral-100
        `}
        role="status"
      >
        <p safe>{msg}</p>
      </div>
    );
  }
  return null;
}

function AdminLayout({
  active,
  title,
  msg,
  err,
  children,
}: {
  active: string;
  title: string;
  msg?: string | undefined;
  err?: string | undefined;
  children: JSX.Element;
}) {
  return (
    <BaseHtml webroot={WEBROOT} title={`ConvertX | Admin | ${title}`}>
      <>
        <Header
          webroot={WEBROOT}
          branding={BRANDING}
          allowUnauthenticated={ALLOW_UNAUTHENTICATED}
          hideHistory={HIDE_HISTORY}
          loggedIn
        />
        <main
          class={`
            w-full flex-1 px-2
            sm:px-4
          `}
        >
          <article class="article">
            <nav class="mb-4 flex flex-wrap gap-2 border-b border-neutral-800 pb-3 text-sm">
              {tabs.map(([path, label]) => (
                <a
                  href={`${WEBROOT}/admin${path}`}
                  class={
                    active === path
                      ? "rounded-sm bg-accent-500 px-3 py-1 text-contrast"
                      : `
                        rounded-sm px-3 py-1 text-accent-600
                        hover:bg-neutral-800
                      `
                  }
                >
                  {label}
                </a>
              ))}
            </nav>
            <h1 class="mb-4 text-xl" safe>
              {title}
            </h1>
            <Notice msg={msg} err={err} />
            {children}
          </article>
        </main>
      </>
    </BaseHtml>
  );
}

function UsersPage({
  actorId,
  msg,
  err,
  temp,
  tempFor,
}: {
  actorId: number;
  msg?: string | undefined;
  err?: string | undefined;
  temp?: string | undefined;
  tempFor?: string | undefined;
}) {
  const users = listUsers();
  return (
    <AdminLayout active="/users" title="Users" msg={msg} err={err}>
      <>
        {temp ? (
          <div class="mb-4 rounded-sm bg-neutral-800 p-3 text-sm">
            Temporary password for <strong safe>{tempFor ?? ""}</strong> (shown once; they must
            change it at next sign-in):{" "}
            <code class="rounded-sm bg-neutral-900 px-2 py-1 select-all" safe>
              {temp}
            </code>
          </div>
        ) : null}
        <div class="overflow-x-auto">
          <table class={tableClass}>
            <thead>
              <tr>
                <th>Email</th>
                <th>Role</th>
                <th>Status</th>
                <th class="max-sm:hidden">Last seen</th>
                <th class="max-sm:hidden">Jobs</th>
                <th class="max-sm:hidden">Disk</th>
                <th>Actions</th>
              </tr>
            </thead>
            <tbody>
              {users.map((u) => {
                const self = u.id === actorId;
                return (
                  <tr>
                    <td safe>{u.email}</td>
                    <td>{u.role}</td>
                    <td>
                      {u.disabled ? "disabled" : u.must_change ? "must change password" : "active"}
                    </td>
                    <td class="max-sm:hidden" safe>
                      {fmtTime(u.last_seen_at)}
                    </td>
                    <td class="max-sm:hidden" safe>
                      {String(u.job_count)}
                    </td>
                    <td class="max-sm:hidden" safe>
                      {formatBytes(userDiskUsage(u.id))}
                    </td>
                    <td>
                      {self ? (
                        <span class="text-xs text-neutral-500">you</span>
                      ) : (
                        <div class="flex flex-wrap gap-1">
                          <form method="post" action={`${WEBROOT}/admin/users/${u.id}/role`}>
                            <input
                              type="hidden"
                              name="role"
                              value={u.role === "admin" ? "user" : "admin"}
                            />
                            <button class={smallBtn} type="submit">
                              {u.role === "admin" ? "Make user" : "Make admin"}
                            </button>
                          </form>
                          <form
                            method="post"
                            action={`${WEBROOT}/admin/users/${u.id}/${u.disabled ? "enable" : "disable"}`}
                          >
                            <button class={smallBtn} type="submit">
                              {u.disabled ? "Enable" : "Disable"}
                            </button>
                          </form>
                          <form
                            method="post"
                            action={`${WEBROOT}/admin/users/${u.id}/temp-password`}
                          >
                            <button class={smallBtn} type="submit">
                              Temp password
                            </button>
                          </form>
                          {mailEnabled() ? (
                            <form
                              method="post"
                              action={`${WEBROOT}/admin/users/${u.id}/reset-email`}
                            >
                              <button class={smallBtn} type="submit">
                                Email reset link
                              </button>
                            </form>
                          ) : null}
                          <form
                            method="post"
                            action={`${WEBROOT}/admin/users/${u.id}/delete`}
                            onsubmit="return confirm('Delete this account and all of its files?')"
                          >
                            <button class={dangerBtn} type="submit">
                              Delete
                            </button>
                          </form>
                        </div>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
        <h2 class="mt-6 mb-2 text-lg">Add an account</h2>
        <form
          method="post"
          action={`${WEBROOT}/admin/users`}
          class={`
            flex flex-col gap-2
            sm:flex-row sm:items-end
          `}
        >
          <label class="flex flex-1 flex-col gap-1 text-sm">
            Email
            <input type="email" name="email" required class="rounded-sm bg-neutral-800 p-2" />
          </label>
          <label class="flex flex-col gap-1 text-sm">
            Role
            <select name="role" class="rounded-sm bg-neutral-800 p-2">
              <option value="user">user</option>
              <option value="admin">admin</option>
            </select>
          </label>
          <button type="submit" class="btn-primary">
            Create with temp password
          </button>
        </form>
        <p class="mt-2 text-xs text-neutral-500">
          Prefer an invite (Invites tab): they choose their own password.
        </p>
      </>
    </AdminLayout>
  );
}

function InvitesPage({
  msg,
  err,
  link,
}: {
  msg?: string | undefined;
  err?: string | undefined;
  link?: string;
}) {
  const invites = openInvites();
  const origin = process.env.PUBLIC_URL?.replace(/\/$/, "") ?? "";
  return (
    <AdminLayout active="/invites" title="Invites" msg={msg} err={err}>
      <>
        {link ? (
          <div class="mb-4 rounded-sm bg-neutral-800 p-3 text-sm">
            Invite link (shown once, valid 7 days, single use):
            <div class="mt-2 rounded-sm bg-neutral-900 p-2 break-all select-all" safe>
              {`${origin}${WEBROOT}/invite/${link}`}
            </div>
          </div>
        ) : null}
        <form
          method="post"
          action={`${WEBROOT}/admin/invites`}
          class={`
            flex flex-col gap-2
            sm:flex-row sm:items-end
          `}
        >
          <label class="flex flex-1 flex-col gap-1 text-sm">
            Email (optional: locks the invite to this address)
            <input type="email" name="email" class="rounded-sm bg-neutral-800 p-2" />
          </label>
          {mailEnabled() ? (
            <label class="flex items-center gap-2 text-sm">
              <input type="checkbox" name="send" value="on" checked />
              Email it
            </label>
          ) : null}
          <button type="submit" class="btn-primary">
            Create invite link
          </button>
        </form>
        <h2 class="mt-6 mb-2 text-lg">Open invites</h2>
        {invites.length === 0 ? (
          <p class="text-sm text-neutral-400">None.</p>
        ) : (
          <table class={tableClass}>
            <thead>
              <tr>
                <th>For</th>
                <th>Created</th>
                <th>Expires</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {invites.map((i) => (
                <tr>
                  <td safe>{i.email ?? "anyone with the link"}</td>
                  <td safe>{fmtTime(i.created_at)}</td>
                  <td safe>{fmtTime(i.expires_at)}</td>
                  <td>
                    <form method="post" action={`${WEBROOT}/admin/invites/${i.id}/revoke`}>
                      <button class={dangerBtn} type="submit">
                        Revoke
                      </button>
                    </form>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </>
    </AdminLayout>
  );
}

function EmailSection() {
  const enabled = mailEnabled();
  const log = recentMail(20);
  const rows: [string, string][] = [
    ["Status", enabled ? "on" : "off (set SMTP_HOST, SMTP_PASSWORD and MAIL_FROM)"],
    [
      "SMTP",
      `${mailConfig.host || "(not set)"}:${mailConfig.port} ${mailConfig.secure ? "TLS" : "STARTTLS"}`,
    ],
    ["From", mailConfig.from || "(not set)"],
    ["Sent in the last 24 h", `${sentToday()} of ${mailConfig.dailyLimit} (MAIL_DAILY_LIMIT)`],
  ];
  return (
    <>
      <h2 class="mt-6 mb-2 text-lg">Email</h2>
      <table class={tableClass}>
        <tbody>
          {rows.map(([k, v]) => (
            <tr>
              <td safe>{k}</td>
              <td safe>{v}</td>
            </tr>
          ))}
        </tbody>
      </table>
      {enabled ? (
        <form method="post" action={`${WEBROOT}/admin/settings/test-email`} class="mt-3">
          <button type="submit" class={smallBtn}>
            Send me a test email
          </button>
        </form>
      ) : null}
      {log.length > 0 ? (
        <>
          <h3 class="mt-4 mb-2">Recent emails</h3>
          <table class={tableClass}>
            <tbody>
              {log.map((m) => (
                <tr>
                  <td safe>{fmtTime(m.at)}</td>
                  <td safe>{m.kind}</td>
                  <td safe>{m.to_addr}</td>
                  <td safe>{m.ok ? "sent" : `failed: ${m.error ?? ""}`}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </>
      ) : null}
    </>
  );
}

function back(path: string, params: Record<string, string>) {
  const q = new URLSearchParams(params).toString();
  return `${WEBROOT}/admin${path}${q ? `?${q}` : ""}`;
}

const idParam = t.Object({ id: t.Numeric() });
const queryMsg = t.Object({ msg: t.Optional(t.String()), err: t.Optional(t.String()) });

export const admin = new Elysia({ prefix: "/admin" })
  .use(userService)
  .onBeforeHandle(({ request, set }) => {
    const denied = accessGuard(request);
    if (denied) {
      set.status = 403;
      return denied;
    }
  })
  .guard({ auth: true }, (app) =>
    app
      .resolve(({ user }) => ({ actorId: Number(user.id) }))
      .onBeforeHandle(({ actorId, set }) => {
        if (!isAdmin(actorId)) {
          set.status = 403;
          return "Admins only.";
        }
      })
      // ---------------------------------------------------------------- overview
      .get(
        "",
        ({ query }) => {
          const users = listUsers();
          const jobs = listJobs(100000);
          return (
            <AdminLayout active="" title="Overview" msg={query.msg} err={query.err}>
              <>
                <div
                  class={`
                    grid grid-cols-2 gap-4
                    sm:grid-cols-4
                  `}
                >
                  {[
                    ["Users", String(users.length)],
                    ["Disabled", String(users.filter((u) => u.disabled).length)],
                    ["Jobs kept", String(jobs.length)],
                    ["Disk used", formatBytes(totalDiskUsage())],
                  ].map(([label, value]) => (
                    <div class="rounded-sm bg-neutral-800 p-4">
                      <div class="text-sm text-neutral-400" safe>
                        {label}
                      </div>
                      <div class="text-2xl" safe>
                        {value}
                      </div>
                    </div>
                  ))}
                </div>
                <p class="mt-4 text-sm text-neutral-400">
                  <span
                    safe
                  >{`convertx-gusgato ${GUSGATO_VERSION} on ConvertX v${upstreamVersion}.`}</span>{" "}
                  <a
                    class="
                      text-accent-600
                      hover:underline
                    "
                    href={GUSGATO_SOURCE_URL}
                  >
                    Source
                  </a>
                </p>
              </>
            </AdminLayout>
          );
        },
        { query: queryMsg },
      )
      // ---------------------------------------------------------------- users
      .get(
        "/users",
        ({ query, actorId }) => <UsersPage actorId={actorId} msg={query.msg} err={query.err} />,
        { query: queryMsg },
      )
      .post(
        "/users",
        async ({ body, actorId, redirect }) => {
          try {
            const password = generatePassword();
            const id = await createUser(
              body.email,
              password,
              body.role === "admin" ? "admin" : "user",
            );
            const temp = await setTemporaryPassword(id);
            audit(actorId, "user.create", body.email, `role=${body.role}`);
            return (
              <UsersPage
                actorId={actorId}
                msg="Account created."
                temp={temp}
                tempFor={body.email}
              />
            );
          } catch (e) {
            if (e instanceof AdminActionError)
              return redirect(back("/users", { err: e.message }), 303);
            throw e;
          }
        },
        { body: t.Object({ email: t.String(), role: t.String() }) },
      )
      .post(
        "/users/:id/:action",
        async ({ params, body, actorId, redirect }) => {
          const target = params.id;
          const email = emailOf(target) ?? `#${target}`;
          try {
            switch (params.action) {
              case "disable":
                setDisabled(target, actorId, true);
                audit(actorId, "user.disable", email);
                return redirect(back("/users", { msg: `${email} disabled and signed out.` }), 303);
              case "enable":
                setDisabled(target, actorId, false);
                audit(actorId, "user.enable", email);
                return redirect(back("/users", { msg: `${email} enabled.` }), 303);
              case "role": {
                const role = body?.role === "admin" ? "admin" : "user";
                setRole(target, actorId, role);
                audit(actorId, "user.role", email, `role=${role}`);
                return redirect(back("/users", { msg: `${email} is now ${role}.` }), 303);
              }
              case "temp-password": {
                if (target === actorId)
                  throw new AdminActionError("Use Account to change your own password.");
                const temp = await setTemporaryPassword(target);
                audit(actorId, "user.temp_password", email);
                return (
                  <UsersPage
                    actorId={actorId}
                    msg="Temporary password set."
                    temp={temp}
                    tempFor={email}
                  />
                );
              }
              case "reset-email": {
                const r = await sendResetEmail(target, email);
                audit(actorId, "user.reset_email", email, r.ok ? "sent" : r.reason);
                return redirect(
                  back(
                    "/users",
                    r.ok ? { msg: `Reset link sent to ${email}.` } : { err: r.reason },
                  ),
                  303,
                );
              }
              case "delete":
                if (target === actorId)
                  throw new AdminActionError("You can't delete your own account.");
                if (
                  isAdmin(target) &&
                  listUsers().filter((u) => u.role === "admin" && !u.disabled).length <= 1
                ) {
                  throw new AdminActionError("That is the last admin; delete is not allowed.");
                }
                deleteUserEverywhere(target);
                audit(actorId, "user.delete", email);
                return redirect(back("/users", { msg: `${email} and their files deleted.` }), 303);
              default:
                return redirect(back("/users", { err: "Unknown action." }), 303);
            }
          } catch (e) {
            if (e instanceof AdminActionError)
              return redirect(back("/users", { err: e.message }), 303);
            throw e;
          }
        },
        {
          params: t.Object({ id: t.Numeric(), action: t.String() }),
          body: t.Optional(t.Object({ role: t.Optional(t.String()) })),
        },
      )
      // ---------------------------------------------------------------- invites
      .get("/invites", ({ query }) => <InvitesPage msg={query.msg} err={query.err} />, {
        query: queryMsg,
      })
      .post(
        "/invites",
        async ({ body, actorId, redirect }) => {
          const email = body.email?.trim() || null;
          if (email && !email.includes("@")) {
            return redirect(back("/invites", { err: "Enter a valid email address." }), 303);
          }
          const token = createToken("invite", {
            email,
            createdBy: actorId,
            ttlHours: INVITE_TTL_HOURS,
          });
          audit(actorId, "invite.create", email ?? "(open)");
          if (email && body.send === "on" && mailEnabled()) {
            const r = await sendInviteEmail(email, token);
            audit(actorId, "invite.email", email, r.ok ? "sent" : r.reason);
            return r.ok ? (
              <InvitesPage msg={`Invite emailed to ${email}.`} link={token} />
            ) : (
              <InvitesPage
                err={`Invite created, but ${r.reason} Copy the link instead.`}
                link={token}
              />
            );
          }
          return <InvitesPage msg="Invite created." link={token} />;
        },
        { body: t.Object({ email: t.Optional(t.String()), send: t.Optional(t.String()) }) },
      )
      .post(
        "/invites/:id/revoke",
        ({ params, actorId, redirect }) => {
          revokeToken(params.id);
          audit(actorId, "invite.revoke", `#${params.id}`);
          return redirect(back("/invites", { msg: "Invite revoked." }), 303);
        },
        { params: idParam },
      )
      // ---------------------------------------------------------------- jobs
      .get(
        "/jobs",
        ({ query }) => {
          const jobs = listJobs(200);
          return (
            <AdminLayout active="/jobs" title="Jobs & storage" msg={query.msg} err={query.err}>
              <>
                <p class="mb-4 text-sm text-neutral-400">
                  <span safe>
                    Disk used by uploads and results: {formatBytes(totalDiskUsage())}.
                  </span>{" "}
                  <span>
                    Automatic cleanup:{" "}
                    {AUTO_DELETE_EVERY_N_HOURS > 0 ? `every ${AUTO_DELETE_EVERY_N_HOURS} h` : "off"}
                    .
                  </span>
                </p>
                <form
                  method="post"
                  action={`${WEBROOT}/admin/jobs/purge`}
                  class="mb-6 flex items-end gap-2"
                  onsubmit="return confirm('Delete every job older than this, for all users?')"
                >
                  <label class="flex flex-col gap-1 text-sm">
                    Delete all jobs older than (hours)
                    <input
                      type="number"
                      name="hours"
                      min="0"
                      value="24"
                      class="w-32 rounded-sm bg-neutral-800 p-2"
                    />
                  </label>
                  <button type="submit" class={dangerBtn}>
                    Purge now
                  </button>
                </form>
                <div class="overflow-x-auto">
                  <table class={tableClass}>
                    <thead>
                      <tr>
                        <th>Job</th>
                        <th>User</th>
                        <th>Created</th>
                        <th>Files</th>
                        <th>Status</th>
                        <th />
                      </tr>
                    </thead>
                    <tbody>
                      {jobs.map((j) => (
                        <tr>
                          <td safe>{String(j.id)}</td>
                          <td safe>{j.email ?? `#${j.user_id}`}</td>
                          <td safe>{fmtTime(j.date_created)}</td>
                          <td safe>{`${j.files_done}/${j.num_files}`}</td>
                          <td safe>{j.status}</td>
                          <td>
                            <form method="post" action={`${WEBROOT}/admin/jobs/${j.id}/delete`}>
                              <button class={dangerBtn} type="submit">
                                Delete
                              </button>
                            </form>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </>
            </AdminLayout>
          );
        },
        { query: queryMsg },
      )
      .post(
        "/jobs/purge",
        ({ body, actorId, redirect }) => {
          try {
            const n = purgeOlderThan(body.hours);
            audit(actorId, "jobs.purge", "", `older_than_h=${body.hours} deleted=${n}`);
            return redirect(back("/jobs", { msg: `Deleted ${n} job(s).` }), 303);
          } catch (e) {
            if (e instanceof AdminActionError)
              return redirect(back("/jobs", { err: e.message }), 303);
            throw e;
          }
        },
        { body: t.Object({ hours: t.Numeric() }) },
      )
      .post(
        "/jobs/:id/delete",
        ({ params, actorId, redirect }) => {
          try {
            deleteJob(params.id);
            audit(actorId, "job.delete", `#${params.id}`);
            return redirect(back("/jobs", { msg: `Job ${params.id} deleted.` }), 303);
          } catch (e) {
            if (e instanceof AdminActionError)
              return redirect(back("/jobs", { err: e.message }), 303);
            throw e;
          }
        },
        { params: idParam },
      )
      // ---------------------------------------------------------------- settings
      .get(
        "/settings",
        ({ query }) => {
          const rows: [string, string, string][] = [
            [
              "ACCOUNT_REGISTRATION",
              String(ACCOUNT_REGISTRATION),
              "Open sign-up. Keep false: invite people instead.",
            ],
            ["ALLOW_UNAUTHENTICATED", String(ALLOW_UNAUTHENTICATED), "Use without an account."],
            [
              "AUTO_DELETE_EVERY_N_HOURS",
              String(AUTO_DELETE_EVERY_N_HOURS),
              "Delete jobs older than N hours (0 = off).",
            ],
            [
              "MAX_CONVERT_PROCESS",
              String(MAX_CONVERT_PROCESS || "unlimited"),
              "Conversions running at once.",
            ],
            ["HIDE_HISTORY", String(HIDE_HISTORY), "Hide the History page."],
            ["HTTP_ALLOWED", String(HTTP_ALLOWED), "Allow cookies over plain HTTP (LAN)."],
            ["BRANDING", BRANDING, "Name in the header."],
            ["LANGUAGE", LANGUAGE, "Date format locale."],
            ["TZ", TIMEZONE ?? "UTC", "Time zone."],
            [
              "PUBLIC_URL",
              process.env.PUBLIC_URL ?? "(not set)",
              "Used in invite and email links.",
            ],
            [
              "NOTIFY_MIN_SECONDS",
              process.env.NOTIFY_MIN_SECONDS ?? "60",
              "Conversions shorter than this send no ready email.",
            ],
            ["ADMIN_EMAILS", process.env.ADMIN_EMAILS ?? "(not set)", "Always admins."],
          ];
          return (
            <AdminLayout active="/settings" title="Settings" msg={query.msg} err={query.err}>
              <>
                <p class="mb-4 text-sm text-neutral-400">
                  These come from the container environment. Change them in the Portainer stack,
                  then redeploy. Secrets (JWT_SECRET, SMTP password) are never shown.
                </p>
                <table class={tableClass}>
                  <tbody>
                    {rows.map(([name, value, help]) => (
                      <tr>
                        <td class="font-mono text-xs" safe>
                          {name}
                        </td>
                        <td safe>{value}</td>
                        <td class="text-neutral-400" safe>
                          {help}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
                <EmailSection />
              </>
            </AdminLayout>
          );
        },
        { query: queryMsg },
      )
      .post("/settings/test-email", async ({ actorId, redirect }) => {
        const to = emailOf(actorId) ?? "";
        const r = await sendMail(
          "test",
          to,
          "ConvertX test email",
          "This is a test email from the ConvertX admin page. Email works.\n",
        );
        audit(actorId, "mail.test", to, r.ok ? "sent" : r.reason);
        return redirect(
          back("/settings", r.ok ? { msg: `Test email sent to ${to}.` } : { err: r.reason }),
          303,
        );
      })
      // ---------------------------------------------------------------- audit
      .get("/audit", () => {
        const rows = recentAudit();
        return (
          <AdminLayout active="/audit" title="Audit log">
            <div class="overflow-x-auto">
              <table class={tableClass}>
                <thead>
                  <tr>
                    <th>When</th>
                    <th>Who</th>
                    <th>What</th>
                    <th>Target</th>
                    <th class="max-sm:hidden">Detail</th>
                  </tr>
                </thead>
                <tbody>
                  {rows.map((r) => (
                    <tr>
                      <td safe>{fmtTime(r.at)}</td>
                      <td safe>
                        {r.actor_email ?? (r.actor_id === null ? "system" : `#${r.actor_id}`)}
                      </td>
                      <td safe>{r.action}</td>
                      <td safe>{r.target ?? ""}</td>
                      <td class="max-sm:hidden" safe>
                        {r.detail ?? ""}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </AdminLayout>
        );
      }),
  );
