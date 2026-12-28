import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { afterAll, beforeAll, expect, it } from "vitest";
import { type FoundSection, CHECK_FIGURES, SCORE_FLOOR, answerQuestion } from "@/lib/chat/answer";
import { ANSWER_INSTRUCTIONS, REWRITE_INSTRUCTIONS } from "@/lib/chat/prompt";
import { CHAT_MODELS } from "@/lib/chat/models";
import { readyModel } from "@/lib/chat/provider";
import { DAILY_NEURONS, book, reserve, usedToday } from "./allowance";
import { judge, missingFacts } from "./judge";
import { type Question, type QuestionSet, loadQuestions, sample } from "./questions";
import { RUNS_DIR, type Answer, type Run, summarizeRun } from "./report";
import { openHelpCentre } from "./search";

// The answer test: asks a real model the test questions, through the app's own
// code, and grades the answers. Run by hand, never in CI, because it needs a
// key and uses the day's free allowance. See README.md in this folder.
//
//   EVAL_SET       tuning (default) or blind
//   EVAL_MODEL     a model id from lib/chat/models.ts, or part of one
//   EVAL_THINKING  1 to let the model think first
//   EVAL_SAMPLE    ask only this many of the questions
//   EVAL_PATIENCE  multiplies the app's time limits (default 4), so that a slow
//                  model is graded too. The report counts what came too late.
//   EVAL_FIGURES   1 or 0 to switch the figure check on or off for this run
//
// Every answer is saved as it comes in. When today's share of the allowance
// is used up, the run stops, and the same command goes on where it stopped.

const AT_ONCE = 4;

const set = (process.env.EVAL_SET || "tuning") as QuestionSet;
const thinking = process.env.EVAL_THINKING === "1";
const checkFigures = process.env.EVAL_FIGURES ? process.env.EVAL_FIGURES === "1" : CHECK_FIGURES;
const patience = Number(process.env.EVAL_PATIENCE || 4);
const size = Number(process.env.EVAL_SAMPLE || Infinity);
const info = CHAT_MODELS.find((model) => model.id.includes(process.env.EVAL_MODEL || "gemma"))!;

const settings = {
  scoreFloor: SCORE_FLOOR,
  checkFigures,
  // Answers to another prompt must not end up in the same file.
  prompt: createHash("sha256").update(ANSWER_INSTRUCTIONS).update(REWRITE_INSTRUCTIONS).digest("hex").slice(0, 12),
};
const name = [set, info.id.split("/").at(-1), thinking ? "thinking" : null, Number.isFinite(size) ? `sample-${size}` : null]
  .filter(Boolean)
  .join("-");
const file = path.join(RUNS_DIR, `${name}.json`);

const questions = sample(loadQuestions(set), size);
let run: Run;
let helpCentre: Awaited<ReturnType<typeof openHelpCentre>>;

const save = () => {
  const order = new Map(questions.map((question, index) => [question.id, index]));
  run.answers.sort((a, b) => order.get(a.id)! - order.get(b.id)!);
  writeFileSync(file, `${JSON.stringify(run, null, 1)}\n`);
};

beforeAll(async () => {
  mkdirSync(RUNS_DIR, { recursive: true });
  const fresh: Run = { name, set, model: info.id, label: info.label, thinking, date: new Date().toISOString().slice(0, 10), questions: questions.length, settings, failures: 0, answers: [] };
  run = existsSync(file) ? (JSON.parse(readFileSync(file, "utf8")) as Run) : fresh;
  if (JSON.stringify(run.settings) !== JSON.stringify(settings)) {
    // Blind questions are asked once. Changing something and asking again
    // would turn them into tuning questions.
    if (set === "blind") throw new Error(`${name} already ran with other settings. The blind questions are used up for it.`);
    run = fresh;
  }
  helpCentre = await openHelpCentre();
});
afterAll(() => helpCentre?.close());

async function answer(question: Question): Promise<Answer> {
  const model = readyModel(
    info,
    {
      cloudflareAccountId: process.env.CLOUDFLARE_ACCOUNT_ID,
      cloudflareToken: process.env.CLOUDFLARE_API_TOKEN,
      anthropicKey: process.env.ANTHROPIC_API_KEY,
      baseUrl: process.env.CHAT_API_BASE_URL,
    },
    thinking,
  );
  if (!model) throw new Error(`No key for ${info.label} in .env.local`);

  let sections: FoundSection[] = [];
  const events = answerQuestion({
    question: question.question,
    earlier: question.earlier,
    models: [model], // no backup: this measures one model
    thinking,
    checkFigures,
    patience,
    search: async (text) => {
      const found = await helpCentre.search(text);
      sections = found.sections;
      return found;
    },
  });
  let step = await events.next();
  while (!step.done) step = await events.next();
  const result = step.value;
  return {
    id: question.id,
    type: question.type,
    grade: judge(question, result, sections),
    status: result.status,
    reason: result.reason,
    content: result.content,
    searchedFor: result.searchedFor,
    sources: result.sources.map((source) => `${source.documentName} > ${source.heading}`),
    missingFacts: result.status === "answered" ? missingFacts(result.content, question.facts) : [],
    unknownFigures: result.unknownFigures,
    tokens: result.tokens,
    neurons: result.neurons,
    costUsd: result.costUsd,
    bestSimilarity: result.bestSimilarity,
    firstWordMs: result.firstWordMs,
    totalMs: result.totalMs,
  };
}

it(`asks ${info.label} the ${set} questions`, async () => {
  const done = new Set(run.answers.map((given) => given.id));
  const left = questions.filter((question) => !done.has(question.id));
  let failures = 0;

  await Promise.all(
    Array.from({ length: AT_ONCE }, async () => {
      while (left.length > 0 && failures < 5 && reserve(info)) {
        const question = left.shift()!;
        const given = await answer(question);
        book(info, info.provider === "cloudflare" ? given.neurons : 0);
        // A broken connection says nothing about the model's answers. Not
        // saved, so the next run asks again.
        if (given.reason === "model_error" || given.reason === "budget") {
          failures++;
          run.failures++;
          save();
          left.push(question);
          continue;
        }
        run.answers.push(given);
        save();
      }
    }),
  );

  console.log(summarizeRun(run));
  console.log(`Used today by the answer test: ${usedToday().toFixed(0)} of ${DAILY_NEURONS} neurons.`);
  expect(failures, "calls to the model that failed").toBeLessThan(5);
  if (left.length > 0) console.log(`${left.length} questions are left. Run the same command again tomorrow (after 00:00 UTC).`);
});
