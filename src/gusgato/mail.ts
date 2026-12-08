// Outbound email over SMTP (Resend: smtp.resend.com, user "resend", password = API key).
// Resend's free plan allows 100 mails a day for the whole account, shared with every other
// sender, so this app caps itself (MAIL_DAILY_LIMIT, default 20) and logs every attempt.
import nodemailer from "nodemailer";

import { db } from "./db";

type Kind = "reset" | "invite" | "done" | "test";

export const mailConfig = {
  host: process.env.SMTP_HOST ?? "",
  port: Number(process.env.SMTP_PORT ?? 465),
  secure: (process.env.SMTP_SECURE ?? "true").toLowerCase() !== "false",
  user: process.env.SMTP_USER ?? "",
  from: process.env.MAIL_FROM ?? "",
  dailyLimit: Number(process.env.MAIL_DAILY_LIMIT ?? 20),
};

export function mailEnabled(): boolean {
  return (
    testTransport !== null || !!(mailConfig.host && mailConfig.from && process.env.SMTP_PASSWORD)
  );
}

export function publicUrl(): string {
  return (process.env.PUBLIC_URL ?? "").replace(/\/$/, "");
}

export function sentToday(): number {
  const since = new Date(Date.now() - 24 * 3600_000).toISOString();
  return (
    db.query("SELECT COUNT(*) AS n FROM gx_email_log WHERE ok = 1 AND at > ?").get(since) as {
      n: number;
    }
  ).n;
}

/** Mails to one address in the last hour, for the "forgot password" throttle. */
export function recentTo(address: string, kind: Kind, hours = 1): number {
  const since = new Date(Date.now() - hours * 3600_000).toISOString();
  return (
    db
      .query(
        "SELECT COUNT(*) AS n FROM gx_email_log WHERE lower(to_addr) = lower(?) AND kind = ? AND at > ?",
      )
      .get(address, kind, since) as { n: number }
  ).n;
}

type Transport = { sendMail: (m: Record<string, unknown>) => Promise<unknown> };
let transport: Transport | null = null;
let testTransport: Transport | null = null;

/** Tests swap the transport out; production builds it from the environment on first use. */
export function setTransport(t: Transport | null) {
  testTransport = t;
}

function getTransport(): Transport {
  if (testTransport) return testTransport;
  transport ??= nodemailer.createTransport({
    host: mailConfig.host,
    port: mailConfig.port,
    secure: mailConfig.secure,
    auth: { user: mailConfig.user, pass: process.env.SMTP_PASSWORD ?? "" },
  });
  return transport;
}

export type SendResult = { ok: true } | { ok: false; reason: string };

export async function sendMail(
  kind: Kind,
  to: string,
  subject: string,
  text: string,
): Promise<SendResult> {
  if (!mailEnabled()) return { ok: false, reason: "Email is not configured." };
  if (sentToday() >= mailConfig.dailyLimit) {
    log(kind, to, false, "daily limit reached");
    return { ok: false, reason: `Daily email limit (${mailConfig.dailyLimit}) reached.` };
  }
  try {
    await getTransport().sendMail({ from: mailConfig.from, to, subject, text });
    log(kind, to, true);
    return { ok: true };
  } catch (e) {
    const msg = e instanceof Error ? e.message.slice(0, 300) : "send failed";
    console.error(`[gusgato mail] ${kind} to ${to} failed: ${msg}`);
    log(kind, to, false, msg);
    return { ok: false, reason: "The email could not be sent." };
  }
}

function log(kind: Kind, to: string, ok: boolean, error: string | null = null) {
  db.query("INSERT INTO gx_email_log (at, kind, to_addr, ok, error) VALUES (?, ?, ?, ?, ?)").run(
    new Date().toISOString(),
    kind,
    to,
    ok ? 1 : 0,
    error,
  );
}

export type MailLogRow = {
  at: string;
  kind: string;
  to_addr: string;
  ok: number;
  error: string | null;
};

export function recentMail(limit = 50): MailLogRow[] {
  return db
    .query("SELECT at, kind, to_addr, ok, error FROM gx_email_log ORDER BY id DESC LIMIT ?")
    .all(limit) as MailLogRow[];
}
