// "Your conversion is ready" emails, without touching upstream's convert page: a poller
// watches the jobs table. A job seen as 'pending' gets its start time recorded; when it
// turns 'completed', users who opted in get an email if it ran at least NOTIFY_MIN_SECONDS.
// Jobs that finish between two polls were quick, so they never send.
import { db } from "./db";
import { sendDoneEmail } from "./emails";
import { mailEnabled } from "./mail";

const POLL_MS = 15_000;
const minSeconds = () => Number(process.env.NOTIFY_MIN_SECONDS ?? 60);

export async function pollJobs(now = Date.now()): Promise<number> {
  const iso = new Date(now).toISOString();
  db.query(
    `INSERT OR IGNORE INTO gx_job_watch (job_id, pending_seen_at)
     SELECT id, ? FROM jobs WHERE status = 'pending'`,
  ).run(iso);

  const done = db
    .query(
      `SELECT w.job_id, w.pending_seen_at, j.num_files, u.email, COALESCE(m.notify_on_done, 0) AS notify
       FROM gx_job_watch w
       JOIN jobs j ON j.id = w.job_id
       JOIN users u ON u.id = j.user_id
       LEFT JOIN gx_user_meta m ON m.user_id = j.user_id
       WHERE w.done_at IS NULL AND j.status = 'completed'`,
    )
    .all() as {
    job_id: number;
    pending_seen_at: string;
    num_files: number;
    email: string;
    notify: number;
  }[];

  let sent = 0;
  for (const job of done) {
    db.query("UPDATE gx_job_watch SET done_at = ? WHERE job_id = ?").run(iso, job.job_id);
    const seconds = (now - Date.parse(job.pending_seen_at)) / 1000;
    if (job.notify && seconds >= minSeconds() && mailEnabled()) {
      const r = await sendDoneEmail(job.email, job.job_id, job.num_files);
      if (r.ok) sent++;
    }
  }
  // forget jobs that are gone (deleted or cleaned up)
  db.exec("DELETE FROM gx_job_watch WHERE job_id NOT IN (SELECT id FROM jobs)");
  return sent;
}

export function startNotifier() {
  setInterval(() => {
    pollJobs().catch((e) => console.error("[gusgato notify]", e));
  }, POLL_MS);
}

export function setNotify(userId: number, on: boolean) {
  db.query("UPDATE gx_user_meta SET notify_on_done = ? WHERE user_id = ?").run(on ? 1 : 0, userId);
}

export function getNotify(userId: number): boolean {
  const row = db.query("SELECT notify_on_done FROM gx_user_meta WHERE user_id = ?").get(userId) as {
    notify_on_done: number;
  } | null;
  return !!row?.notify_on_done;
}
