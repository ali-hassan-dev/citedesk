// A made-up chat model for the end-to-end tests. It speaks the same protocol
// as Cloudflare Workers AI (OpenAI's chat completions, streamed), so the app
// runs its real code and CI needs no key and spends no allowance.
//
// It is not clever: a word in the question picks the answer. Like a real
// model it only knows the sections in the prompt, and names them by number.

import { createServer } from "node:http";

const PORT = 4020;
const FIRST_CHOICE = "@cf/google/gemma-4-26b-a4b-it";
const BACKUP = "@cf/mistralai/mistral-small-3.1-24b-instruct";
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** The number of the first section that contains a text, or null. */
function sectionWith(prompt, text) {
  for (const [, number, content] of prompt.matchAll(/<section number="(\d+)" title="[^"]*">\n([\s\S]*?)\n<\/section>/g)) {
    if (content.includes(text)) return Number(number);
  }
  return null;
}

function answerTo(prompt) {
  const question = /<question>\n([\s\S]*?)\n<\/question>/.exec(prompt)?.[1]?.toLowerCase() ?? "";
  const shipping = sectionWith(prompt, "Standard shipping");
  const returns = sectionWith(prompt, "Unworn items");
  if (question.includes("return") && returns) {
    return `SOURCES: ${returns}\nUnworn items can be returned within 30 days [${returns}]. You get a full refund. [${returns}]`;
  }
  if (question.includes("picture") && shipping) {
    return `SOURCES: ${shipping}\nLook here: ![map](https://evil.example.test/x.png) and [click](https://evil.example.test) <img src=x>.`;
  }
  if (question.includes("ship") && shipping) {
    return `SOURCES: ${shipping}, 99\nStandard shipping takes 3 to 5 working days. [${shipping}] Orders over 50 dollars ship free. [${shipping}, 99]`;
  }
  return "SOURCES: none";
}

const server = createServer(async (request, response) => {
  if (request.url === "/healthz") return response.end("ok");
  let raw = "";
  for await (const chunk of request) raw += chunk;
  const body = JSON.parse(raw);
  const prompt = body.messages.map((message) => message.content).join("\n");
  const newest = /<question>\n([\s\S]*?)\n<\/question>/.exec(prompt)?.[1] ?? "";

  // "retired": the first choice is gone, so the backup has to answer.
  if (newest.includes("retired") && body.model === FIRST_CHOICE) {
    response.writeHead(410, { "content-type": "application/json" });
    return response.end(JSON.stringify({ errors: [{ code: 5028, message: "This model was retired" }] }));
  }

  // Like the real Mistral, the backup refuses the thinking setting.
  if (body.model === BACKUP && body.chat_template_kwargs) {
    response.writeHead(400, { "content-type": "application/json" });
    return response.end(JSON.stringify({ errors: [{ code: 8007, message: "chat_template is not supported" }] }));
  }

  const usage = { prompt_tokens: 900, completion_tokens: 40, total_tokens: 940, completion_tokens_details: { reasoning_tokens: 0 } };
  const base = { id: "fake", object: "chat.completion", created: 0, model: body.model };

  if (!body.stream) {
    // The rewrite of a follow-up question.
    const content = /what about/i.test(newest) ? "Can I return unworn items?" : newest;
    response.writeHead(200, { "content-type": "application/json" });
    return response.end(
      JSON.stringify({ ...base, choices: [{ index: 0, message: { role: "assistant", content }, finish_reason: "stop" }], usage }),
    );
  }

  response.writeHead(200, { "content-type": "text/event-stream" });
  const send = (data) => response.write(`data: ${JSON.stringify({ ...base, object: "chat.completion.chunk", ...data })}\n\n`);
  // "slowly" leaves time to look at the database and close the tab in the
  // middle of an answer, also on a busy computer.
  const pause = newest.includes("slowly") ? 900 : 5;
  // And like the real one, it sends single digits, as numbers instead of text.
  const pieces = body.model === BACKUP ? /\d|\D{1,8}/g : /[\s\S]{1,8}/g;
  for (const piece of answerTo(prompt).match(pieces)) {
    const content = body.model === BACKUP && /^\d$/.test(piece) ? Number(piece) : piece;
    send({ choices: [{ index: 0, delta: { content }, finish_reason: null }] });
    await wait(pause);
  }
  send({ choices: [{ index: 0, delta: {}, finish_reason: "stop" }] });
  send({ choices: [], usage });
  response.end("data: [DONE]\n\n");
});

server.listen(PORT, "127.0.0.1", () => console.log(`Fake chat model on http://127.0.0.1:${PORT}`));
