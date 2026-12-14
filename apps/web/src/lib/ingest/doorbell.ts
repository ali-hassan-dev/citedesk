import "server-only";
import { randomUUID } from "node:crypto";
import { Webhook } from "standardwebhooks";
import { serverEnv } from "@/lib/env.server";

// The doorbell: after a document is queued, tell the ingest service to
// process that job now instead of waiting up to a minute for the sweep.
//
// It runs inside after(), once the response has gone to the browser, so
// people never wait for it. If it fails, nothing is lost: the job is already
// saved in the database and the Cron sweep picks it up. Failures are logged,
// never shown.

const DOORBELL_TIMEOUT_MS = 60_000;

/** Standard Webhooks headers for a body. Split out so tests can check it against the shared vectors. */
export function signRequest(secret: string, msgId: string, timestamp: Date, body: string): Record<string, string> {
  return {
    "webhook-id": msgId,
    "webhook-timestamp": String(Math.floor(timestamp.getTime() / 1000)),
    "webhook-signature": new Webhook(secret).sign(msgId, timestamp, body),
  };
}

export async function ringDoorbell(jobId: string): Promise<void> {
  const { INGEST_SERVICE_URL: serviceUrl, INGEST_SIGNING_SECRET: secret } = serverEnv();
  if (!serviceUrl || !secret) {
    console.warn("[doorbell] INGEST_SERVICE_URL or INGEST_SIGNING_SECRET is not set. The sweep will process job", jobId);
    return;
  }

  // The body is only the job id. The service never accepts paths or URLs.
  const body = JSON.stringify({ job_id: jobId });
  const headers = signRequest(secret, `msg_${randomUUID().replaceAll("-", "")}`, new Date(), body);

  try {
    const response = await fetch(new URL("/v1/jobs", serviceUrl), {
      method: "POST",
      headers: { ...headers, "content-type": "application/json" },
      body,
      cache: "no-store",
      signal: AbortSignal.timeout(DOORBELL_TIMEOUT_MS),
    });
    if (!response.ok) {
      console.error(`[doorbell] The ingest service answered ${response.status} for job ${jobId}. The sweep will retry.`);
    }
  } catch (error) {
    const reason = error instanceof Error ? error.name : "unknown error";
    console.error(`[doorbell] Could not reach the ingest service for job ${jobId} (${reason}). The sweep will retry.`);
  }
}
