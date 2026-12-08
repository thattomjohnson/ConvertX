import { db } from "./db";

export type AuditRow = {
  id: number;
  at: string;
  actor_id: number | null;
  actor_email: string | null;
  action: string;
  target: string | null;
  detail: string | null;
};

export function audit(actorId: number | string | null, action: string, target = "", detail = "") {
  db.query(
    "INSERT INTO gx_audit (at, actor_id, action, target, detail) VALUES (?, ?, ?, ?, ?)",
  ).run(
    new Date().toISOString(),
    actorId === null ? null : Number(actorId),
    action,
    target,
    detail,
  );
}

export function recentAudit(limit = 200): AuditRow[] {
  return db
    .query(
      `SELECT a.*, u.email AS actor_email FROM gx_audit a
       LEFT JOIN users u ON u.id = a.actor_id ORDER BY a.id DESC LIMIT ?`,
    )
    .all(limit) as AuditRow[];
}
