// Test app for the gusgato fork: upstream pages composed like src/index.tsx, with the
// gusgato plugin in front so its global hooks apply.
import { html } from "@elysiajs/html";
import { Elysia } from "elysia";

import { createUser, db } from "../pages/helpers/app";

const { gusgato } = await import("../../src/gusgato");
const { user } = await import("../../src/pages/user");
const { history } = await import("../../src/pages/history");
const { root } = await import("../../src/pages/root");

export const app = new Elysia().use(html()).use(gusgato).use(user).use(root).use(history);

export { createUser, db };

type Opts = { token?: string; form?: Record<string, string>; headers?: Record<string, string> };

export function req(path: string, { token, form, headers = {} }: Opts = {}) {
  const h: Record<string, string> = { accept: "text/html", ...headers };
  if (token) h.cookie = `auth=${token}`;
  let body: string | undefined;
  if (form) {
    h["content-type"] = "application/x-www-form-urlencoded";
    body = new URLSearchParams(form).toString();
  }
  return app.handle(
    new Request(`http://localhost${path}`, {
      method: body === undefined ? "GET" : "POST",
      headers: h,
      body,
    }),
  );
}

export function makeAdmin(id: number) {
  db.query(
    "INSERT INTO gx_user_meta (user_id, role) VALUES (?, 'admin') ON CONFLICT(user_id) DO UPDATE SET role = 'admin', disabled = 0",
  ).run(id);
}

export function meta(id: number) {
  return db.query("SELECT * FROM gx_user_meta WHERE user_id = ?").get(id) as {
    role: string;
    disabled: number;
    temp_password_hash: string | null;
  } | null;
}
