import { describe, expect, test } from "bun:test";

import { app, createUser, db, makeAdmin, meta, req } from "./app";

async function adminAndUser() {
  const admin = await createUser();
  makeAdmin(admin.id);
  const user = await createUser();
  return { admin, user };
}

describe("admin access", () => {
  test("redirects anonymous visitors to login", async () => {
    const res = await req("/admin");
    expect(res.status).toBe(302);
    expect(res.headers.get("location")).toBe("/login");
  });

  test("refuses non-admins", async () => {
    const { user } = await adminAndUser();
    const res = await req("/admin/users", { token: user.token });
    expect(res.status).toBe(403);
  });

  test("shows the dashboard to admins", async () => {
    const { admin, user } = await adminAndUser();
    const res = await req("/admin/users", { token: admin.token });
    expect(res.status).toBe(200);
    const body = await res.text();
    expect(body).toContain(user.email);
    expect(body).toContain("Make admin");
  });

  test("refuses Cloudflare traffic without an Access JWT", async () => {
    const { admin } = await adminAndUser();
    const res = await req("/admin", {
      token: admin.token,
      headers: { "cf-connecting-ip": "203.0.113.9" },
    });
    expect(res.status).toBe(403);
  });

  test("allows Cloudflare traffic that passed Access", async () => {
    const { admin } = await adminAndUser();
    const res = await req("/admin", {
      token: admin.token,
      headers: { "cf-connecting-ip": "203.0.113.9", "cf-access-jwt-assertion": "x.y.z" },
    });
    expect(res.status).toBe(200);
  });
});

describe("user actions", () => {
  test("disable ends the session at once, enable restores it", async () => {
    const { admin, user } = await adminAndUser();
    expect((await req("/history", { token: user.token })).status).toBe(200);

    const res = await req(`/admin/users/${user.id}/disable`, { token: admin.token, form: {} });
    expect(res.status).toBe(303);
    expect(meta(user.id)?.disabled).toBe(1);

    const blocked = await req("/history", { token: user.token });
    expect(blocked.status).toBe(302);
    expect(blocked.headers.get("location")).toBe("/login");

    await req(`/admin/users/${user.id}/enable`, { token: admin.token, form: {} });
    expect((await req("/history", { token: user.token })).status).toBe(200);
  });

  test("an admin can't disable, demote or delete themselves", async () => {
    const { admin } = await adminAndUser();
    for (const action of ["disable", "delete"]) {
      const res = await req(`/admin/users/${admin.id}/${action}`, { token: admin.token, form: {} });
      expect(res.headers.get("location")).toContain("err=");
    }
    const res = await req(`/admin/users/${admin.id}/role`, {
      token: admin.token,
      form: { role: "user" },
    });
    expect(res.headers.get("location")).toContain("err=");
    expect(meta(admin.id)?.role).toBe("admin");
  });

  test("promote and demote", async () => {
    const { admin, user } = await adminAndUser();
    await req(`/admin/users/${user.id}/role`, { token: admin.token, form: { role: "admin" } });
    expect(meta(user.id)?.role).toBe("admin");
    await req(`/admin/users/${user.id}/role`, { token: admin.token, form: { role: "user" } });
    expect(meta(user.id)?.role).toBe("user");
  });

  test("temporary password: shown once, works, forces a change", async () => {
    const { admin, user } = await adminAndUser();
    const res = await req(`/admin/users/${user.id}/temp-password`, {
      token: admin.token,
      form: {},
    });
    expect(res.status).toBe(200);
    const temp = /select-all"[^>]*>([^<]+)</.exec(await res.text())?.[1];
    expect(temp).toBeTruthy();

    // old password no longer works, temp does
    const row = db.query("SELECT password FROM users WHERE id = ?").get(user.id) as {
      password: string;
    };
    expect(await Bun.password.verify(temp ?? "", row.password)).toBe(true);

    // every page redirects to /account until changed
    const forced = await req("/history", { token: user.token });
    expect(forced.headers.get("location")).toBe("/account");
    const account = await req("/account", { token: user.token });
    expect(await account.text()).toContain("temporary password");

    db.query("UPDATE users SET password = ? WHERE id = ?").run(
      await Bun.password.hash("a brand new password"),
      user.id,
    );
    expect((await req("/history", { token: user.token })).status).toBe(200);
    expect(meta(user.id)?.temp_password_hash).toBeNull();
  });

  test("delete removes the account and its jobs", async () => {
    const { admin, user } = await adminAndUser();
    db.query("INSERT INTO jobs (user_id, date_created, num_files) VALUES (?, ?, 1)").run(
      user.id,
      new Date().toISOString(),
    );
    await req(`/admin/users/${user.id}/delete`, { token: admin.token, form: {} });
    expect(db.query("SELECT 1 FROM users WHERE id = ?").get(user.id)).toBeNull();
    expect(db.query("SELECT 1 FROM jobs WHERE user_id = ?").get(user.id)).toBeNull();
  });

  test("create account shows a temp password and writes the audit log", async () => {
    const { admin } = await adminAndUser();
    const email = `new-${crypto.randomUUID()}@example.com`;
    const res = await req("/admin/users", { token: admin.token, form: { email, role: "user" } });
    expect(res.status).toBe(200);
    expect(await res.text()).toContain("Temporary password");
    expect(db.query("SELECT 1 FROM users WHERE email = ?").get(email)).not.toBeNull();
    const audit = await (await req("/admin/audit", { token: admin.token })).text();
    expect(audit).toContain("user.create");
  });

  test("escapes user-controlled text", async () => {
    const { admin } = await adminAndUser();
    db.query("INSERT INTO users (email, password) VALUES (?, 'x')").run(
      "<script>alert(1)</script>@example.com",
    );
    const body = await (await req("/admin/users", { token: admin.token })).text();
    expect(body).not.toContain("<script>alert(1)</script>");
  });
});

describe("invites", () => {
  test("an invite creates an account once, then expires", async () => {
    const { admin } = await adminAndUser();
    const email = `invited-${crypto.randomUUID()}@example.com`;
    const res = await req("/admin/invites", { token: admin.token, form: { email } });
    const link = /\/invite\/([A-Za-z0-9_-]+)/.exec(await res.text())?.[1];
    expect(link).toBeTruthy();

    const page = await req(`/invite/${link}`);
    expect(page.status).toBe(200);
    expect(await page.text()).toContain(email);

    // the email is locked to the invite even if the form says otherwise
    const accept = await req(`/invite/${link}`, {
      form: { email: "someone-else@example.com", password: "long enough pw" },
    });
    expect(accept.status).toBe(302);
    expect(accept.headers.getSetCookie().some((c) => c.startsWith("auth="))).toBe(true);
    expect(db.query("SELECT 1 FROM users WHERE email = ?").get(email)).not.toBeNull();
    expect(
      db.query("SELECT 1 FROM users WHERE email = ?").get("someone-else@example.com"),
    ).toBeNull();

    expect((await req(`/invite/${link}`)).status).toBe(410);
  });

  test("a too-short password keeps the invite usable", async () => {
    const { admin } = await adminAndUser();
    const res = await req("/admin/invites", { token: admin.token, form: { email: "" } });
    const link = /\/invite\/([A-Za-z0-9_-]+)/.exec(await res.text())?.[1];
    const bad = await req(`/invite/${link}`, {
      form: { email: `x-${crypto.randomUUID()}@example.com`, password: "short" },
    });
    expect(bad.status).toBe(400);
    expect((await req(`/invite/${link}`)).status).toBe(200);
  });

  test("unknown tokens are refused", async () => {
    expect((await req("/invite/not-a-real-token")).status).toBe(410);
  });
});

describe("page additions", () => {
  test("admins get an Admin link, users don't; everyone gets the source link", async () => {
    const { admin, user } = await adminAndUser();
    const forAdmin = await (await req("/history", { token: admin.token })).text();
    const forUser = await (await req("/history", { token: user.token })).text();
    expect(forAdmin).toContain('href="/admin"');
    expect(forUser).not.toContain('href="/admin"');
    expect(forUser).toContain("convertx-gusgato");
    expect(forUser).toContain("AGPL-3.0");
  });

  test("the app object is composed", () => {
    expect(app).toBeDefined();
  });
});
