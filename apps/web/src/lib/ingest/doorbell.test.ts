import { readFileSync } from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ringDoorbell, signRequest } from "./doorbell";

type Vector = { name: string; secret: string; msg_id: string; timestamp: number; body: string; signature: string };

const repoRoot = path.resolve(import.meta.dirname, "../../../../..");
const fixture = readFileSync(path.join(repoRoot, "tests/fixtures/signing-vectors.json"), "utf8");
const vectors = (JSON.parse(fixture) as { vectors: Vector[] }).vectors;

describe("doorbell signing", () => {
  it.each(vectors.map((vector) => [vector.name, vector] as const))("matches the shared vector: %s", (_name, vector) => {
    const headers = signRequest(vector.secret, vector.msg_id, new Date(vector.timestamp * 1000), vector.body);
    expect(headers).toEqual({
      "webhook-id": vector.msg_id,
      "webhook-timestamp": String(vector.timestamp),
      "webhook-signature": vector.signature,
    });
  });

  it("the pgTAP copy of the vectors matches the shared file", () => {
    const pgtap = readFileSync(path.join(repoRoot, "supabase/tests/database/070-ingestion.test.sql"), "utf8");
    const copy = pgtap.match(/\$vectors\$\n([\s\S]*?)\n\$vectors\$/)?.[1];
    expect(copy).toBeDefined();
    expect(JSON.parse(copy!)).toEqual(JSON.parse(fixture));
  });
});

describe("ringing the doorbell", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  function configure() {
    vi.stubEnv("INGEST_SERVICE_URL", "http://ingest.test");
    vi.stubEnv("INGEST_SIGNING_SECRET", vectors[0]!.secret);
  }

  it("posts only the job id, signed", async () => {
    configure();
    const fetchMock = vi.fn(async () => new Response("{}", { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);

    await ringDoorbell("3f1c1a52-6a0e-4c56-9c62-2c9d0d6b1a01");

    expect(fetchMock).toHaveBeenCalledOnce();
    const [url, init] = fetchMock.mock.calls[0] as unknown as [URL, RequestInit];
    expect(String(url)).toBe("http://ingest.test/v1/jobs");
    expect(init.body).toBe('{"job_id":"3f1c1a52-6a0e-4c56-9c62-2c9d0d6b1a01"}');
    const headers = init.headers as Record<string, string>;
    expect(headers["webhook-signature"]).toMatch(/^v1,/);
    expect(JSON.stringify(headers)).not.toContain(vectors[0]!.secret);
  });

  it("logs and carries on when the service is unreachable", async () => {
    configure();
    vi.stubGlobal("fetch", vi.fn(async () => Promise.reject(new TypeError("fetch failed"))));
    const log = vi.spyOn(console, "error").mockImplementation(() => {});

    await expect(ringDoorbell("job-1")).resolves.toBeUndefined();
    expect(log).toHaveBeenCalledWith(expect.stringContaining("The sweep will retry"));
  });

  it("logs a non-200 answer", async () => {
    configure();
    vi.stubGlobal("fetch", vi.fn(async () => new Response("", { status: 503 })));
    const log = vi.spyOn(console, "error").mockImplementation(() => {});

    await ringDoorbell("job-1");
    expect(log).toHaveBeenCalledWith(expect.stringContaining("answered 503"));
  });

  it("does nothing without settings, leaving the job to the sweep", async () => {
    vi.stubEnv("INGEST_SERVICE_URL", "");
    vi.stubEnv("INGEST_SIGNING_SECRET", "");
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    vi.spyOn(console, "warn").mockImplementation(() => {});

    await ringDoorbell("job-1");
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
