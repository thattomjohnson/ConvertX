import { afterEach, beforeEach, describe, expect, test } from "bun:test";

import { setTransport } from "../../src/gusgato/mail";
import { pollJobs } from "../../src/gusgato/notify";
import { createUser, db, makeAdmin, req } from "./app";

type Sent = { to: string; subject: string; text: string };
let outbox: Sent[] = [];

beforeEach(() => {
  outbox = [];
  db.exec("DELETE FROM gx_email_log");
  setTransport({
    sendMail: async (m) => {
      outbox.push(m as unknown as Sent);
      return {};
    },
  });
});
afterEach(() => setTransport(null));

const linkIn = (text: string, path: string) =>
  new RegExp(`${path}/([A-Za-z0-9_-]+)`).exec(text)?.[1] ?? "";

describe("password reset", () => {
  test("login page links to it only when email is on", async () => {
    expect(await (await req("/login")).text()).toContain('href="/forgot"');
    setTransport(null);
    expect(await (await req("/login")).text()).not.toContain('href="/forgot"');
    expect((await req("/forgot")).status).toBe(404);
  });

  test("full flow: request, email, new password, link dies", async () => {
    const user = await createUser();
    const res = await req("/forgot", { form: { email: user.email.toUpperCase() } });
    expect(await res.text()).toContain("Check your email");
    expect(outbox).toHaveLength(1);
    expect(outbox[0]?.to).toBe(user.email);
    const token = linkIn(outbox[0]?.text ?? "", "/reset");
    expect(token).toBeTruthy();

    expect((await req(`/reset/${token}`)).status).toBe(200);
    const done = await req(`/reset/${token}`, { form: { password: "my new password" } });
    expect(done.status).toBe(302);
    const row = db.query("SELECT password FROM users WHERE id = ?").get(user.id) as {
      password: string;
    };
    expect(await Bun.password.verify("my new password", row.password)).toBe(true);
    expect((await req(`/reset/${token}`)).status).toBe(410);
  });

  test("unknown addresses get the same answer and no email", async () => {
    const res = await req("/forgot", { form: { email: "nobody@example.com" } });
    expect(await res.text()).toContain("Check your email");
    expect(outbox).toHaveLength(0);
  });

  test("at most 3 reset emails per address per hour", async () => {
    const user = await createUser();
    for (let i = 0; i < 5; i++) await req("/forgot", { form: { email: user.email } });
    expect(outbox).toHaveLength(3);
  });

  test("disabled accounts get no reset email", async () => {
    const user = await createUser();
    db.query(
      "INSERT INTO gx_user_meta (user_id, disabled) VALUES (?, 1) ON CONFLICT(user_id) DO UPDATE SET disabled = 1",
    ).run(user.id);
    await req("/forgot", { form: { email: user.email } });
    expect(outbox).toHaveLength(0);
  });

  test("short passwords are refused and the link keeps working", async () => {
    const user = await createUser();
    await req("/forgot", { form: { email: user.email } });
    const token = linkIn(outbox[0]?.text ?? "", "/reset");
    expect((await req(`/reset/${token}`, { form: { password: "short" } })).status).toBe(400);
    expect((await req(`/reset/${token}`)).status).toBe(200);
  });
});

describe("admin email actions", () => {
  test("invite by email sends a working link", async () => {
    const admin = await createUser();
    makeAdmin(admin.id);
    const email = `pal-${crypto.randomUUID()}@example.com`;
    const res = await req("/admin/invites", { token: admin.token, form: { email, send: "on" } });
    expect(await res.text()).toContain("Invite emailed");
    expect(outbox[0]?.to).toBe(email);
    const token = linkIn(outbox[0]?.text ?? "", "/invite");
    expect((await req(`/invite/${token}`)).status).toBe(200);
  });

  test("email reset link from the users page", async () => {
    const admin = await createUser();
    makeAdmin(admin.id);
    const user = await createUser();
    const res = await req(`/admin/users/${user.id}/reset-email`, { token: admin.token, form: {} });
    expect(res.headers.get("location")).toContain("msg=");
    expect(outbox[0]?.to).toBe(user.email);
  });

  test("test email goes to the admin", async () => {
    const admin = await createUser();
    makeAdmin(admin.id);
    await req("/admin/settings/test-email", { token: admin.token, form: {} });
    expect(outbox[0]?.to).toBe(admin.email);
  });

  test("the daily limit stops sending", async () => {
    const admin = await createUser();
    makeAdmin(admin.id);
    const now = new Date().toISOString();
    for (let i = 0; i < 20; i++) {
      db.query(
        "INSERT INTO gx_email_log (at, kind, to_addr, ok) VALUES (?, 'test', 'x@example.com', 1)",
      ).run(now);
    }
    const res = await req("/admin/settings/test-email", { token: admin.token, form: {} });
    expect(res.headers.get("location")).toContain("err=");
    expect(outbox).toHaveLength(0);
  });
});

describe("conversion ready", () => {
  function job(userId: number, status: string) {
    const { id } = db
      .query(
        "INSERT INTO jobs (user_id, date_created, num_files, status) VALUES (?, ?, 2, ?) RETURNING id",
      )
      .get(userId, new Date().toISOString(), status) as { id: number };
    return id;
  }

  test("opted-in users get one email for a long conversion", async () => {
    const user = await createUser();
    const toggle = await req("/account/notifications", { token: user.token, form: { on: "1" } });
    expect(toggle.status).toBe(303);
    const account = await (await req("/account", { token: user.token })).text();
    expect(account).toContain("Turn off");

    const id = job(user.id, "pending");
    const t0 = Date.now();
    await pollJobs(t0);
    db.query("UPDATE jobs SET status = 'completed' WHERE id = ?").run(id);
    await pollJobs(t0 + 120_000);
    await pollJobs(t0 + 180_000);
    const mine = outbox.filter((m) => m.to === user.email);
    expect(mine).toHaveLength(1);
    expect(mine[0]?.text).toContain(`/results/${id}`);
  });

  test("quick conversions and users who didn't opt in get nothing", async () => {
    const quick = await createUser();
    await req("/account/notifications", { token: quick.token, form: { on: "1" } });
    const optedOut = await createUser();

    const a = job(quick.id, "pending");
    const b = job(optedOut.id, "pending");
    const t0 = Date.now();
    await pollJobs(t0);
    db.query("UPDATE jobs SET status = 'completed' WHERE id IN (?, ?)").run(a, b);
    await pollJobs(t0 + 120_000);
    // b ran long, but its owner did not opt in
    expect(outbox.filter((m) => m.to === optedOut.email)).toHaveLength(0);

    const c = job(quick.id, "pending");
    await pollJobs(t0 + 200_000);
    db.query("UPDATE jobs SET status = 'completed' WHERE id = ?").run(c);
    await pollJobs(t0 + 205_000);
    expect(outbox.filter((m) => m.text.includes(`/results/${c}`))).toHaveLength(0);
  });
});
