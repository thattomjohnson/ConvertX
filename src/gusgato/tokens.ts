import { createHash, randomBytes } from "node:crypto";

import { db } from "./db";

export type TokenKind = "invite" | "reset";

export type TokenRow = {
  id: number;
  kind: TokenKind;
  email: string | null;
  user_id: number | null;
  created_by: number | null;
  created_at: string;
  expires_at: string;
  used_at: string | null;
};

const hash = (token: string) => createHash("sha256").update(token).digest("hex");

/** Creates a single-use token. Only its SHA-256 is stored; the token is returned once. */
export function createToken(
  kind: TokenKind,
  {
    email = null,
    userId = null,
    createdBy = null,
    ttlHours,
  }: {
    email?: string | null;
    userId?: number | null;
    createdBy?: number | null;
    ttlHours: number;
  },
): string {
  const token = randomBytes(32).toString("base64url");
  const now = Date.now();
  db.query(
    `INSERT INTO gx_tokens (kind, token_hash, email, user_id, created_by, created_at, expires_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    kind,
    hash(token),
    email,
    userId,
    createdBy,
    new Date(now).toISOString(),
    new Date(now + ttlHours * 3600_000).toISOString(),
  );
  return token;
}

/** Returns the token's row if it exists, is of this kind, unused and unexpired. */
export function findValidToken(kind: TokenKind, token: string): TokenRow | null {
  if (!token || token.length > 100) return null;
  const row = db
    .query("SELECT * FROM gx_tokens WHERE token_hash = ? AND kind = ?")
    .get(hash(token), kind) as TokenRow | null;
  if (!row || row.used_at || Date.parse(row.expires_at) < Date.now()) return null;
  return row;
}

/** Atomically claims a token. False if someone else claimed it first. */
export function claimToken(id: number): boolean {
  const res = db
    .query("UPDATE gx_tokens SET used_at = ? WHERE id = ? AND used_at IS NULL")
    .run(new Date().toISOString(), id);
  return res.changes === 1;
}

/** Releases a claim when the action it guarded failed (e.g. a bad password). */
export function unclaimToken(id: number) {
  db.query("UPDATE gx_tokens SET used_at = NULL WHERE id = ?").run(id);
}

export function revokeToken(id: number) {
  db.query("DELETE FROM gx_tokens WHERE id = ? AND used_at IS NULL").run(id);
}

export function openInvites(): TokenRow[] {
  return db
    .query(
      `SELECT * FROM gx_tokens WHERE kind = 'invite' AND used_at IS NULL AND expires_at > ?
       ORDER BY id DESC`,
    )
    .all(new Date().toISOString()) as TokenRow[];
}
