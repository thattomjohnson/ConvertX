import { existsSync, readdirSync, rmSync, statSync } from "node:fs";
import { join } from "node:path";

import { db } from "./db";
import { AdminActionError } from "./users";

// Same relative paths as upstream's src/index.tsx (not imported, to avoid a cycle).
// Tests point them at a temp dir through CONVERTX_TEST_ROOT.
const root = process.env.CONVERTX_TEST_ROOT;
const UPLOADS_DIR = root ? join(root, "uploads") : "./data/uploads";
const OUTPUT_DIR = root ? join(root, "output") : "./data/output";

function dirSize(path: string): number {
  if (!existsSync(path)) return 0;
  const st = statSync(path);
  if (!st.isDirectory()) return st.size;
  let total = 0;
  for (const entry of readdirSync(path)) total += dirSize(join(path, entry));
  return total;
}

export function userDiskUsage(userId: number | string): number {
  return dirSize(join(UPLOADS_DIR, String(userId))) + dirSize(join(OUTPUT_DIR, String(userId)));
}

export function totalDiskUsage(): number {
  return dirSize(UPLOADS_DIR) + dirSize(OUTPUT_DIR);
}

export function formatBytes(n: number): string {
  const units = ["B", "KB", "MB", "GB", "TB"];
  let i = 0;
  while (n >= 1024 && i < units.length - 1) {
    n /= 1024;
    i++;
  }
  return `${n.toFixed(i === 0 ? 0 : 1)} ${units[i]}`;
}

export type AdminJobRow = {
  id: number;
  user_id: number;
  email: string | null;
  date_created: string;
  status: string;
  num_files: number;
  files_done: number;
};

export function listJobs(limit = 200): AdminJobRow[] {
  return db
    .query(
      `SELECT j.id, j.user_id, u.email, j.date_created, j.status, j.num_files,
         (SELECT COUNT(*) FROM file_names f WHERE f.job_id = j.id) AS files_done
       FROM jobs j LEFT JOIN users u ON u.id = j.user_id
       WHERE j.num_files > 0 ORDER BY j.id DESC LIMIT ?`,
    )
    .all(limit) as AdminJobRow[];
}

function deleteJobFiles(userId: number | string, jobId: number | string) {
  rmSync(join(OUTPUT_DIR, String(userId), String(jobId)), { recursive: true, force: true });
  rmSync(join(UPLOADS_DIR, String(userId), String(jobId)), { recursive: true, force: true });
}

export function deleteJob(jobId: number) {
  const job = db.query("SELECT id, user_id FROM jobs WHERE id = ?").get(jobId) as {
    id: number;
    user_id: number;
  } | null;
  if (!job) throw new AdminActionError("No such job.");
  deleteJobFiles(job.user_id, job.id);
  db.transaction(() => {
    db.query("DELETE FROM file_names WHERE job_id = ?").run(job.id);
    db.query("DELETE FROM jobs WHERE id = ?").run(job.id);
  })();
}

/** Deletes every job (and its files) older than the given number of hours. */
export function purgeOlderThan(hours: number): number {
  if (!Number.isFinite(hours) || hours < 0) throw new AdminActionError("Enter a number of hours.");
  const cutoff = new Date(Date.now() - hours * 60 * 60 * 1000).toISOString();
  const jobs = db.query("SELECT id FROM jobs WHERE date_created < ?").all(cutoff) as {
    id: number;
  }[];
  for (const job of jobs) deleteJob(job.id);
  return jobs.length;
}

export function deleteUserEverywhere(userId: number) {
  const jobs = db.query("SELECT id FROM jobs WHERE user_id = ?").all(userId) as { id: number }[];
  for (const job of jobs) deleteJob(job.id);
  rmSync(join(OUTPUT_DIR, String(userId)), { recursive: true, force: true });
  rmSync(join(UPLOADS_DIR, String(userId)), { recursive: true, force: true });
  db.transaction(() => {
    db.query("DELETE FROM gx_tokens WHERE user_id = ?").run(userId);
    db.query("DELETE FROM gx_user_meta WHERE user_id = ?").run(userId);
    db.query("DELETE FROM users WHERE id = ?").run(userId);
  })();
}
