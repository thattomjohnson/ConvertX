import { randomBytes } from "node:crypto";

import { db } from "./db";

export type Role = "admin" | "user";

export type UserMeta = {
  user_id: number;
  role: Role;
  disabled: number;
  created_at: string | null;
  last_seen_at: string | null;
  temp_password_hash: string | null;
};

export type AdminUserRow = {
  id: number;
  email: string;
  role: Role;
  disabled: number;
  created_at: string | null;
  last_seen_at: string | null;
  must_change: number;
  job_count: number;
};

/** ADMIN_EMAILS (comma-separated) are always admins, whatever the dashboard says. */
function adminEmailsFromEnv(): string[] {
  return (process.env.ADMIN_EMAILS ?? "")
    .split(",")
    .map((e) => e.trim().toLowerCase())
    .filter(Boolean);
}

function ensureMeta(userId: number): void {
  db.query("INSERT OR IGNORE INTO gx_user_meta (user_id, created_at) VALUES (?, ?)").run(
    userId,
    new Date().toISOString(),
  );
}

/**
 * Every installation needs an admin. If none exists (first start of the fork, or a fresh install),
 * the oldest account becomes admin. ADMIN_EMAILS accounts are promoted too.
 */
export function ensureAdmin(): void {
  for (const email of adminEmailsFromEnv()) {
    const u = db.query("SELECT id FROM users WHERE lower(email) = ?").get(email) as {
      id: number;
    } | null;
    if (u) {
      ensureMeta(u.id);
      db.query("UPDATE gx_user_meta SET role = 'admin' WHERE user_id = ?").run(u.id);
    }
  }
  const hasAdmin = db
    .query(
      `SELECT 1 FROM gx_user_meta m JOIN users u ON u.id = m.user_id
       WHERE m.role = 'admin' AND m.disabled = 0`,
    )
    .get();
  if (hasAdmin) return;
  const oldest = db.query("SELECT id FROM users ORDER BY id LIMIT 1").get() as {
    id: number;
  } | null;
  if (oldest) {
    ensureMeta(oldest.id);
    db.query("UPDATE gx_user_meta SET role = 'admin', disabled = 0 WHERE user_id = ?").run(
      oldest.id,
    );
  }
}

function getMeta(userId: number | string): UserMeta | null {
  const id = Number(userId);
  if (!Number.isInteger(id)) return null;
  const exists = db.query("SELECT 1 FROM users WHERE id = ?").get(id);
  if (!exists) return null;
  ensureMeta(id);
  return db.query("SELECT * FROM gx_user_meta WHERE user_id = ?").get(id) as UserMeta;
}

export function isAdmin(userId: number | string): boolean {
  ensureAdmin();
  const meta = getMeta(userId);
  return !!meta && meta.role === "admin" && meta.disabled === 0;
}

export type SessionGate = "ok" | "disabled" | "must_change";

/**
 * Called by upstream's auth macro (src/services/user.ts) for every signed-in request. Disabled
 * accounts lose their session at once (upstream JWTs can't be revoked otherwise). An account with
 * an admin-set temporary password must change it on /account first.
 */
export function sessionGate(userId: number | string, pathname: string): SessionGate {
  const meta = getMeta(userId);
  if (!meta) return "ok"; // upstream handles deleted accounts itself
  if (meta.disabled) return "disabled";
  db.query("UPDATE gx_user_meta SET last_seen_at = ? WHERE user_id = ?").run(
    new Date().toISOString(),
    meta.user_id,
  );
  if (meta.temp_password_hash && !pathname.endsWith("/account") && !pathname.endsWith("/logoff")) {
    const current = db.query("SELECT password FROM users WHERE id = ?").get(meta.user_id) as {
      password: string;
    };
    if (current.password === meta.temp_password_hash) return "must_change";
    db.query("UPDATE gx_user_meta SET temp_password_hash = NULL WHERE user_id = ?").run(
      meta.user_id,
    );
  }
  return "ok";
}

export function mustChangePassword(userId: number | string): boolean {
  const meta = getMeta(userId);
  if (!meta?.temp_password_hash) return false;
  const current = db.query("SELECT password FROM users WHERE id = ?").get(meta.user_id) as {
    password: string;
  };
  return current.password === meta.temp_password_hash;
}

export function listUsers(): AdminUserRow[] {
  ensureAdmin();
  db.exec(
    `INSERT OR IGNORE INTO gx_user_meta (user_id) SELECT id FROM users
     WHERE id NOT IN (SELECT user_id FROM gx_user_meta)`,
  );
  return db
    .query(
      `SELECT u.id, u.email, m.role, m.disabled, m.created_at, m.last_seen_at,
         (m.temp_password_hash IS NOT NULL AND m.temp_password_hash = u.password) AS must_change,
         (SELECT COUNT(*) FROM jobs j WHERE j.user_id = u.id AND j.num_files > 0) AS job_count
       FROM users u JOIN gx_user_meta m ON m.user_id = u.id ORDER BY u.id`,
    )
    .all() as AdminUserRow[];
}

function activeAdminCount(): number {
  return (
    db
      .query(
        `SELECT COUNT(*) AS n FROM gx_user_meta m JOIN users u ON u.id = m.user_id
         WHERE m.role = 'admin' AND m.disabled = 0`,
      )
      .get() as { n: number }
  ).n;
}

export class AdminActionError extends Error {}

function guardLastAdmin(targetId: number, actorId: number, what: string) {
  if (targetId === actorId) throw new AdminActionError(`You can't ${what} your own account.`);
  const meta = getMeta(targetId);
  if (meta?.role === "admin" && meta.disabled === 0 && activeAdminCount() <= 1) {
    throw new AdminActionError(`That is the last admin; ${what} is not allowed.`);
  }
}

export function setDisabled(targetId: number, actorId: number, disabled: boolean) {
  if (!getMeta(targetId)) throw new AdminActionError("No such user.");
  if (disabled) guardLastAdmin(targetId, actorId, "disable");
  db.query("UPDATE gx_user_meta SET disabled = ? WHERE user_id = ?").run(
    disabled ? 1 : 0,
    targetId,
  );
}

export function setRole(targetId: number, actorId: number, role: Role) {
  if (!getMeta(targetId)) throw new AdminActionError("No such user.");
  if (role === "user") guardLastAdmin(targetId, actorId, "demote");
  db.query("UPDATE gx_user_meta SET role = ? WHERE user_id = ?").run(role, targetId);
}

export function generatePassword(): string {
  return randomBytes(12).toString("base64url");
}

/** Sets a temporary password the user must change at next sign-in. Returns it once. */
export async function setTemporaryPassword(targetId: number): Promise<string> {
  if (!getMeta(targetId)) throw new AdminActionError("No such user.");
  const password = generatePassword();
  const hash = await Bun.password.hash(password);
  db.transaction(() => {
    db.query("UPDATE users SET password = ? WHERE id = ?").run(hash, targetId);
    db.query("UPDATE gx_user_meta SET temp_password_hash = ? WHERE user_id = ?").run(
      hash,
      targetId,
    );
  })();
  return password;
}

export async function createUser(email: string, password: string, role: Role = "user") {
  const normalized = email.trim();
  if (!normalized.includes("@")) throw new AdminActionError("Enter a valid email address.");
  if (password.length < 8) throw new AdminActionError("Passwords need at least 8 characters.");
  const existing = db.query("SELECT 1 FROM users WHERE lower(email) = lower(?)").get(normalized);
  if (existing) throw new AdminActionError("An account with that email already exists.");
  const hash = await Bun.password.hash(password);
  const { id } = db
    .query("INSERT INTO users (email, password) VALUES (?, ?) RETURNING id")
    .get(normalized, hash) as { id: number };
  ensureMeta(id);
  db.query("UPDATE gx_user_meta SET role = ? WHERE user_id = ?").run(role, id);
  return id;
}

export function emailOf(userId: number | string): string | null {
  const row = db.query("SELECT email FROM users WHERE id = ?").get(Number(userId)) as {
    email: string;
  } | null;
  return row?.email ?? null;
}
