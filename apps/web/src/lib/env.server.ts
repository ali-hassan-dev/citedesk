import "server-only";
import { z } from "zod";

// Settings that must never reach the browser. "server-only" makes the build
// fail if a browser component imports this file by mistake.

const serverEnvSchema = z.object({
  SMTP_HOST: z.string().optional(),
  SMTP_PORT: z.coerce.number().int().positive().default(587),
  SMTP_USER: z.string().optional(),
  SMTP_PASS: z.string().optional(),
  SMTP_FROM: z.string().default("CiteDesk <no-reply@citedesk.test>"),
  // The ingest service's address and the shared signing secret. Without
  // them uploads still work: the database's once-a-minute sweep picks the
  // jobs up instead of the doorbell.
  INGEST_SERVICE_URL: z.url().optional(),
  INGEST_SIGNING_SECRET: z.string().startsWith("whsec_").optional(),
  // Chat. Without a model key and the signing secret nobody can ask anything.
  CLOUDFLARE_ACCOUNT_ID: z.string().optional(),
  CLOUDFLARE_API_TOKEN: z.string().optional(),
  // Signs every question and answer. The database's Vault holds the same value.
  CHAT_SIGNING_SECRET: z.string().startsWith("whsec_").optional(),
  // Another first choice from lib/chat/models.ts.
  CHAT_MODEL: z.string().optional(),
  // Only for Claude Haiku 5.5, which is off unless CHAT_MODEL names it.
  ANTHROPIC_API_KEY: z.string().optional(),
  // Only the end-to-end tests set this, to answer with a made-up model.
  CHAT_API_BASE_URL: z.url().optional(),
});

export type ServerEnv = z.infer<typeof serverEnvSchema>;

export function serverEnv(): ServerEnv {
  return serverEnvSchema.parse({
    SMTP_HOST: process.env.SMTP_HOST || undefined,
    SMTP_PORT: process.env.SMTP_PORT || undefined,
    SMTP_USER: process.env.SMTP_USER || undefined,
    SMTP_PASS: process.env.SMTP_PASS || undefined,
    SMTP_FROM: process.env.SMTP_FROM || undefined,
    INGEST_SERVICE_URL: process.env.INGEST_SERVICE_URL || undefined,
    INGEST_SIGNING_SECRET: process.env.INGEST_SIGNING_SECRET || undefined,
    CLOUDFLARE_ACCOUNT_ID: process.env.CLOUDFLARE_ACCOUNT_ID || undefined,
    CLOUDFLARE_API_TOKEN: process.env.CLOUDFLARE_API_TOKEN || undefined,
    CHAT_SIGNING_SECRET: process.env.CHAT_SIGNING_SECRET || undefined,
    CHAT_MODEL: process.env.CHAT_MODEL || undefined,
    ANTHROPIC_API_KEY: process.env.ANTHROPIC_API_KEY || undefined,
    CHAT_API_BASE_URL: process.env.CHAT_API_BASE_URL || undefined,
  });
}
