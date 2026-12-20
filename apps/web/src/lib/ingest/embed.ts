import "server-only";
import { randomUUID } from "node:crypto";
import { serverEnv } from "@/lib/env.server";
import { signRequest } from "./doorbell";

// Turns a search question into an embedding with the ingest service's own
// model, so questions and sections are compared in the same space. The
// request is signed like the doorbell. The question itself is never logged.

const EMBED_TIMEOUT_MS = 10_000;
const DIMENSIONS = 384;

export type QueryEmbedding = { embedding: number[]; model: string };

function isQueryEmbedding(value: unknown): value is QueryEmbedding {
  if (typeof value !== "object" || value === null) return false;
  const record = value as Record<string, unknown>;
  return (
    typeof record.model === "string" &&
    Array.isArray(record.embedding) &&
    record.embedding.length === DIMENSIONS &&
    record.embedding.every((x) => typeof x === "number" && Number.isFinite(x))
  );
}

/** The embedding, or null when the service can't be reached (search then uses keywords only). */
export async function embedQuestion(text: string): Promise<QueryEmbedding | null> {
  const { INGEST_SERVICE_URL: serviceUrl, INGEST_SIGNING_SECRET: secret } = serverEnv();
  if (!serviceUrl || !secret) {
    console.warn("[embed] INGEST_SERVICE_URL or INGEST_SIGNING_SECRET is not set. Searching by keywords only.");
    return null;
  }

  const body = JSON.stringify({ text });
  const headers = signRequest(secret, `msg_${randomUUID().replaceAll("-", "")}`, new Date(), body);
  try {
    const response = await fetch(new URL("/v1/embed", serviceUrl), {
      method: "POST",
      headers: { ...headers, "content-type": "application/json" },
      body,
      cache: "no-store",
      signal: AbortSignal.timeout(EMBED_TIMEOUT_MS),
    });
    if (!response.ok) {
      console.error(`[embed] The ingest service answered ${response.status}. Searching by keywords only.`);
      return null;
    }
    const result: unknown = await response.json();
    if (!isQueryEmbedding(result)) {
      console.error("[embed] The ingest service sent an unexpected answer. Searching by keywords only.");
      return null;
    }
    return result;
  } catch (error) {
    const reason = error instanceof Error ? error.name : "unknown error";
    console.error(`[embed] Could not reach the ingest service (${reason}). Searching by keywords only.`);
    return null;
  }
}

/** pgvector's text format, which PostgREST passes straight to the halfvec(384) argument. */
export function toVectorText(embedding: number[]): string {
  return `[${embedding.join(",")}]`;
}
