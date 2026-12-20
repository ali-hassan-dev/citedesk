import { afterEach, describe, expect, it, vi } from "vitest";
import { embedQuestion, toVectorText } from "./embed";

const SECRET = "whsec_Y2l0ZWRlc2sgdGVzdCB2ZWN0b3Igb25lLi4uLi4uLi4=";
const QUESTION = "How long does shipping take?";
const EMBEDDING = Array.from({ length: 384 }, (_, i) => (i === 0 ? 1 : 0));

function configure() {
  vi.stubEnv("INGEST_SERVICE_URL", "http://ingest.test");
  vi.stubEnv("INGEST_SIGNING_SECRET", SECRET);
}

function answer(body: unknown, status = 200) {
  const fetchMock = vi.fn(async () => new Response(JSON.stringify(body), { status }));
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

describe("embedding a search question", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("posts only the text, signed, and returns the embedding", async () => {
    configure();
    const fetchMock = answer({ embedding: EMBEDDING, model: "BAAI/bge-small-en-v1.5@abc:int8" });

    await expect(embedQuestion(QUESTION)).resolves.toEqual({
      embedding: EMBEDDING,
      model: "BAAI/bge-small-en-v1.5@abc:int8",
    });
    const [url, init] = fetchMock.mock.calls[0] as unknown as [URL, RequestInit];
    expect(String(url)).toBe("http://ingest.test/v1/embed");
    expect(init.body).toBe(JSON.stringify({ text: QUESTION }));
    const headers = init.headers as Record<string, string>;
    expect(headers["webhook-signature"]).toMatch(/^v1,/);
    expect(JSON.stringify(headers)).not.toContain(SECRET);
  });

  it.each([
    ["a wrong length", { embedding: [1, 0], model: "m" }],
    ["no model", { embedding: EMBEDDING }],
    ["a value that is not a number", { embedding: [...EMBEDDING.slice(1), "x"], model: "m" }],
  ])("refuses an answer with %s", async (_name, body) => {
    configure();
    answer(body);
    vi.spyOn(console, "error").mockImplementation(() => {});
    await expect(embedQuestion(QUESTION)).resolves.toBeNull();
  });

  it("falls back to keywords when the service answers with an error", async () => {
    configure();
    answer({ detail: "unavailable" }, 503);
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    await expect(embedQuestion(QUESTION)).resolves.toBeNull();
    expect(log).toHaveBeenCalledWith(expect.stringContaining("answered 503"));
  });

  it("falls back to keywords when the service can't be reached, without logging the question", async () => {
    configure();
    vi.stubGlobal("fetch", vi.fn(async () => Promise.reject(new TypeError("fetch failed"))));
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    await expect(embedQuestion(QUESTION)).resolves.toBeNull();
    expect(JSON.stringify(log.mock.calls)).not.toContain("shipping");
  });

  it("does nothing without settings", async () => {
    vi.stubEnv("INGEST_SERVICE_URL", "");
    vi.stubEnv("INGEST_SIGNING_SECRET", "");
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    vi.spyOn(console, "warn").mockImplementation(() => {});
    await expect(embedQuestion(QUESTION)).resolves.toBeNull();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("writes vectors in pgvector's text format", () => {
    expect(toVectorText([0.5, -1, 0])).toBe("[0.5,-1,0]");
  });
});
