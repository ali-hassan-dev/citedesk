import "server-only";
import nodemailer from "nodemailer";
import { serverEnv } from "@/lib/env.server";

type Email = {
  to: string;
  subject: string;
  text: string;
  html: string;
};

/**
 * Sends an email through the SMTP server in the settings. Locally that is
 * Mailpit (a test inbox), in production any provider such as Resend.
 * Returns false instead of throwing when email isn't set up or the send
 * fails, so the caller can fall back to showing the invite link.
 */
export async function sendEmail(email: Email): Promise<boolean> {
  const env = serverEnv();
  if (!env.SMTP_HOST) return false;

  const transport = nodemailer.createTransport({
    host: env.SMTP_HOST,
    port: env.SMTP_PORT,
    secure: env.SMTP_PORT === 465,
    auth: env.SMTP_USER ? { user: env.SMTP_USER, pass: env.SMTP_PASS ?? "" } : undefined,
  });

  try {
    await transport.sendMail({ from: env.SMTP_FROM, ...email });
    return true;
  } catch (error) {
    console.error("[sendEmail] failed", error);
    return false;
  }
}
