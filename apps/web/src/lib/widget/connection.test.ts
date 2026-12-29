import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ClosedError, Connection, RefusedError } from "./connection";

const SECRET = "s".repeat(43);
const CHAT = "0b0e4a52-6d0e-4d3e-9d55-0d1c9a6f1c11";
const SOURCE = { number: 1, sectionId: 7, documentId: "d", documentName: "Guide", heading: "", pageStart: null, pageEnd: null };
const replies: Response[] = [];
const sent = vi.fn<(path: string, init: RequestInit) => Promise<Response>>(async () => replies.shift() ?? new Response("{}"));

function connect(conversationId: string | null = null, opened: number[] = []) {
  const renewPass = vi.fn(async () => "pass 2");
  const onClosed = vi.fn();
  const stored = { conversationId, secret: SECRET, opened };
  return { renewPass, onClosed, connection: new Connection({ session: { pass: "pass 1" }, stored, renewPass, onClosed }) };
}
const send = (connection: Connection, text: string) =>
  connection.transport.sendMessages({
    trigger: "submit-message",
    chatId: "x",
    messageId: undefined,
    messages: [{ id: "1", role: "user", parts: [{ type: "text", text }] }],
    abortSignal: undefined,
  });
const bodyOf = (call: number) => JSON.parse(String(sent.mock.calls[call]![1].body)) as Record<string, unknown>;

beforeEach(() => vi.stubGlobal("fetch", sent));
afterEach(() => {
  vi.unstubAllGlobals();
  sent.mockClear();
  replies.length = 0;
});

describe("the chat window's connection", () => {
  it("sends the question with the pass, and never a cookie", async () => {
    const { connection } = connect();
    connection.openedStarter(2);
    connection.openedStarter(1);
    await send(connection, "Can I return it?");
    const [path, init] = sent.mock.calls[0]!;
    expect(path).toBe("/api/widget/chat");
    expect(init.credentials).toBe("omit");
    expect(init.headers).toMatchObject({ authorization: "Bearer pass 1" });
    expect(bodyOf(0)).toEqual({ conversationId: null, secret: SECRET, starters: [2, 1], question: "Can I return it?" });
  });

  it("goes on with the same chat after the first answer", async () => {
    const { connection } = connect();
    connection.openedStarter(1);
    connection.started(CHAT);
    connection.openedStarter(2);
    await send(connection, "And stoves?");
    expect(bodyOf(0)).toMatchObject({ conversationId: CHAT, starters: [] });
    expect(connection.toStore()).toEqual({ conversationId: CHAT, secret: SECRET, opened: [1] });
  });

  it("renews a pass that ran out, once, without the visitor noticing", async () => {
    const { connection, renewPass } = connect(CHAT);
    replies.push(new Response("", { status: 401 }), Response.json({ status: "gone" }));
    expect(await connection.loadSource(SOURCE)).toEqual({ status: "gone" });
    expect(renewPass).toHaveBeenCalledOnce();
    expect(sent.mock.calls[1]![1].headers).toMatchObject({ authorization: "Bearer pass 2" });
    replies.push(new Response("no", { status: 401 }), new Response("Still no.", { status: 401 }));
    expect(await connection.loadSource(SOURCE)).toEqual({ status: "error", message: "Still no." });
  });

  it("closes the chat for today when a daily limit is reached", async () => {
    const { connection, onClosed } = connect();
    replies.push(new Response("You can ask 20 questions a day.", { status: 429, headers: { "retry-after": "Thu, 31 Dec 2026 00:00:00 GMT" } }));
    await expect(send(connection, "One more?")).rejects.toBeInstanceOf(ClosedError);
    expect(onClosed).toHaveBeenCalledWith(expect.stringMatching(/^You can ask 20 questions a day\. You can ask again .+, your time\.$/));
  });

  it("only shows the hourly limit, because it is over soon", async () => {
    const { connection, onClosed } = connect();
    replies.push(new Response("You can ask 10 questions an hour. Try again later.", { status: 429 }));
    await expect(send(connection, "One more?")).rejects.toThrow("You can ask 10 questions an hour. Try again later.");
    expect(onClosed).not.toHaveBeenCalled();
  });

  it("starts a new chat, with a new secret, when the old one was deleted", async () => {
    const { connection } = connect(CHAT);
    replies.push(new Response("This chat no longer exists. Start a new one.", { status: 404 }));
    await expect(send(connection, "Hello?")).rejects.toThrow("no longer exists");
    const { conversationId, secret } = connection.toStore();
    expect(conversationId).toBeNull();
    expect(secret).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(secret).not.toBe(SECRET);
  });

  it("tells a refusal from a broken connection", async () => {
    const { connection, renewPass } = connect(CHAT);
    replies.push(new Response("This chat is switched off.", { status: 403 }));
    await expect(connection.history()).rejects.toEqual(new RefusedError("This chat is switched off."));

    sent.mockRejectedValueOnce(new TypeError("Load failed"));
    await expect(send(connection, "Hello?")).rejects.toBeInstanceOf(TypeError);
    sent.mockRejectedValueOnce(new TypeError("Load failed"));
    expect(await connection.loadSource(SOURCE)).toMatchObject({ status: "error" });

    // The shop's page says why there is no new pass.
    replies.push(new Response("", { status: 401 }));
    renewPass.mockRejectedValueOnce(new Error("This chat isn't set up for this website."));
    await expect(connection.history()).rejects.toEqual(new RefusedError("This chat isn't set up for this website."));
  });

  it("has no history before the first question", async () => {
    expect(await connect().connection.history()).toBeNull();
    expect(sent).not.toHaveBeenCalled();
  });
});
