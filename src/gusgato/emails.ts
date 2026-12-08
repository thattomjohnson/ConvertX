// The three kinds of email the fork sends. Plain text only: nothing to render, nothing to
// get flagged, and links are the only thing anyone needs from them.
import { WEBROOT } from "../helpers/env";
import { publicUrl, sendMail, type SendResult } from "./mail";
import { createToken } from "./tokens";

const RESET_TTL_HOURS = 0.5;
export const INVITE_TTL_HOURS = 7 * 24;

const link = (path: string) => `${publicUrl()}${WEBROOT}${path}`;

export async function sendResetEmail(userId: number, email: string): Promise<SendResult> {
  const token = createToken("reset", { userId, email, ttlHours: RESET_TTL_HOURS });
  return sendMail(
    "reset",
    email,
    "Reset your ConvertX password",
    `Someone asked to reset the ConvertX password for ${email}.\n\n` +
      `Choose a new password here (the link works once, for 30 minutes):\n${link(`/reset/${token}`)}\n\n` +
      "If this wasn't you, ignore this email. Your password stays the same.\n",
  );
}

export async function sendInviteEmail(email: string, token: string): Promise<SendResult> {
  return sendMail(
    "invite",
    email,
    "You're invited to ConvertX",
    "You've been invited to ConvertX, a file converter.\n\n" +
      `Create your account here (the link works once, for 7 days):\n${link(`/invite/${token}`)}\n`,
  );
}

export async function sendDoneEmail(
  email: string,
  jobId: number,
  files: number,
): Promise<SendResult> {
  return sendMail(
    "done",
    email,
    "Your ConvertX conversion is ready",
    `Your conversion of ${files} file${files === 1 ? "" : "s"} is finished.\n\n` +
      `Download the results:\n${link(`/results/${jobId}`)}\n\n` +
      "Turn these emails off on your Account page.\n",
  );
}
