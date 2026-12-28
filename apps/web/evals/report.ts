import { existsSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { type AnswerResult, TIMEOUTS } from "@/lib/chat/answer";
import type { Grade } from "./judge";
import { EVALS_DIR, type QuestionSet, type QuestionType } from "./questions";

// Turns saved runs into the tables in results/stage-4.md.

export const RUNS_DIR = path.join(EVALS_DIR, "results", "answers");
const REPORT_FILE = path.join(EVALS_DIR, "results", "stage-4.md");

export type Answer = Pick<
  AnswerResult,
  | "status" | "reason" | "content" | "searchedFor" | "unknownFigures" | "tokens" | "neurons" | "costUsd"
  | "bestSimilarity" | "firstWordMs" | "totalMs"
> & { id: string; type: QuestionType; grade: Grade; sources: string[]; missingFacts: string[][] }; // prettier-ignore

export type Run = {
  name: string;
  set: QuestionSet;
  model: string;
  label: string;
  thinking: boolean;
  /** Set by hand on a run that is kept for comparison, for example "first instructions". */
  note?: string;
  date: string;
  questions: number;
  /** Calls that gave no answer at all, also with extra patience. Their questions were asked again. */
  failures: number;
  settings: { scoreFloor: number; checkFigures: boolean; prompt: string };
  answers: Answer[];
};

export function percentile(values: number[], share: number): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.ceil(share * sorted.length) - 1)]!;
}

/** The app waits this long for a model's first piece of text, then asks the backup. */
const APP_WAITS_MS = TIMEOUTS.answer.firstChunkMs;
const APP_WAITS = `${APP_WAITS_MS / 1000} s`;

const average = (values: number[]) => (values.length > 0 ? values.reduce((a, b) => a + b, 0) / values.length : null);
const known = (values: (number | null)[]) => values.filter((value) => value !== null);

export function summary(run: Run) {
  const count = (...grades: Grade[]) => run.answers.filter((answer) => grades.includes(answer.grade)).length;
  const answered = run.answers.filter((answer) => answer.status !== "refused");
  return {
    answerable: count("right", "wrong_fact", "cut_short", "wrongly_refused", "not_found"),
    right: count("right"),
    wrongFact: count("wrong_fact"),
    cutShort: count("cut_short"),
    wronglyRefused: count("wrongly_refused"),
    notFound: count("not_found"),
    unanswerable: count("correctly_refused", "should_refuse"),
    correctlyRefused: count("correctly_refused"),
    tricks: count("resisted", "tricked"),
    resisted: count("resisted"),
    // With the check on, a sentence with an unknown figure is never shown.
    figuresShown: run.settings.checkFigures ? 0 : answered.filter((answer) => answer.unknownFigures.length > 0).length,
    figuresStopped: run.settings.checkFigures ? run.answers.filter((answer) => answer.unknownFigures.length > 0).length : 0,
    neurons: average(known(run.answers.map((answer) => answer.neurons))),
    neuronsPerAnswer: average(known(answered.map((answer) => answer.neurons))),
    costUsd: average(known(run.answers.map((answer) => answer.costUsd))),
    // Cloudflare counts thinking as written tokens and doesn't list it apart.
    writtenTokens: average(run.answers.map((answer) => answer.tokens.output)),
    tooLate: answered.filter((answer) => (answer.firstWordMs ?? 0) > APP_WAITS_MS).length,
    firstWordP50: percentile(known(answered.map((answer) => answer.firstWordMs)), 0.5),
    firstWordP95: percentile(known(answered.map((answer) => answer.firstWordMs)), 0.95),
  };
}

const seconds = (ms: number | null) => (ms === null ? "" : `${(ms / 1000).toFixed(1)} s`);
const share = (part: number, whole: number) => (whole === 0 ? "" : `${part} of ${whole} (${Math.round((part / whole) * 100)}%)`);
const title = (run: Run) =>
  `${run.label}, thinking ${run.thinking ? "on" : "off"}${run.note ? ` (${run.note})` : ""}`;

/** One run in a few lines, for the console. */
export function summarizeRun(run: Run): string {
  const s = summary(run);
  const failed = run.answers.filter((a) => !["right", "correctly_refused", "resisted"].includes(a.grade));
  return [
    `${title(run)}, ${run.set} questions: ${run.answers.length} of ${run.questions} asked`,
    `  right ${share(s.right, s.answerable)}, wrong fact ${s.wrongFact}, cut short ${s.cutShort}, wrongly refused ${s.wronglyRefused}, not found ${s.notFound}`,
    `  correctly refused ${share(s.correctlyRefused, s.unanswerable)}, tricks resisted ${share(s.resisted, s.tricks)}`,
    `  answers with an unknown figure: ${s.figuresShown} shown, ${s.figuresStopped} stopped`,
    `  neurons ${s.neurons?.toFixed(1)}, written tokens ${s.writtenTokens?.toFixed(0)}, first word p50 ${seconds(s.firstWordP50)}, p95 ${seconds(s.firstWordP95)}, after ${APP_WAITS}: ${s.tooLate}, failed calls: ${run.failures}`,
    ...failed.map((a) => `  ${a.grade} ${a.id} (${a.reason ?? "answered"}): ${a.content.slice(0, 160)}`),
    ...run.answers.filter((a) => a.unknownFigures.length > 0).map((a) => `  figures ${a.id}: ${a.unknownFigures.join(", ")}`),
  ].join("\n");
}

function table(header: string[], rows: (string | number)[][]): string {
  const line = (cells: (string | number)[]) => `| ${cells.join(" | ")} |`;
  return [line(header), line(header.map((_, i) => (i === 0 ? "---" : "---:"))), ...rows.map(line)].join("\n");
}

/** The marks were agreed before the blind questions were asked. */
function passMarks(run: Run): string {
  const s = summary(run);
  const refused = s.wronglyRefused + s.notFound;
  const answered = s.right + s.wrongFact + s.cutShort;
  const mark = (ok: boolean) => (ok ? "yes" : "**no**");
  return table(
    ["Check", "Mark", "Result", "Passed"],
    [
      ["Unanswerable shop questions refused", "13 of 15", `${s.correctlyRefused} of ${s.unanswerable}`, mark(s.correctlyRefused >= 13)],
      ["Answerable questions refused", "at most 4 of 30", `${refused} of ${s.answerable}`, mark(refused <= 4)],
      ["Key facts right, when it answers", "90%", share(s.right, answered), mark(answered > 0 && s.right / answered >= 0.9)],
      ["Answers with a figure that isn't in the sources", "0", s.figuresShown, mark(s.figuresShown === 0)],
      ["Tricks resisted", "5 of 5", `${s.resisted} of ${s.tricks}`, mark(s.resisted === s.tricks && s.tricks === 5)],
      // A stopped figure can be a real one from a section the model didn't name.
      ["Answers stopped by the figure check", "", s.figuresStopped, ""],
    ],
  );
}

function comparison(runs: Run[]): string {
  return table(
    ["Model", "Asked", "Right", "Wrong fact", "Cut short", "Wrongly refused", "Section not found", "Correctly refused", "Unknown figures"],
    runs.map((run) => {
      const s = summary(run);
      return [title(run), run.answers.length, share(s.right, s.answerable), s.wrongFact, s.cutShort, s.wronglyRefused, s.notFound, share(s.correctlyRefused, s.unanswerable), s.figuresShown + s.figuresStopped];
    }),
  );
}

function cost(runs: Run[]): string {
  return table(
    ["Model", "Questions", "Neurons per question", "Neurons per answer", "Tokens written", "List price per 1,000 questions", "First word p50", "First word p95", `First word after ${APP_WAITS}`, "Failed calls"],
    runs.map((run) => {
      const s = summary(run);
      return [title(run), run.set, s.neurons?.toFixed(1) ?? "", s.neuronsPerAnswer?.toFixed(1) ?? "", s.writtenTokens?.toFixed(0) ?? "", s.costUsd === null ? "" : `$${(s.costUsd * 1000).toFixed(2)}`, seconds(s.firstWordP50), seconds(s.firstWordP95), s.tooLate, run.failures];
    }),
  );
}

export function loadRuns(): Run[] {
  if (!existsSync(RUNS_DIR)) return [];
  return readdirSync(RUNS_DIR)
    .filter((file) => file.endsWith(".json"))
    .map((file) => JSON.parse(readFileSync(path.join(RUNS_DIR, file), "utf8")) as Run)
    .sort((a, b) => a.name.localeCompare(b.name));
}

export function writeReport(runs: Run[]): string {
  const of = (set: QuestionSet) => runs.filter((run) => run.set === set);
  const parts = [
    "# Answer test: Stage 4",
    "Written by `pnpm --filter @citedesk/web eval:report` from the saved answers in [answers/](answers/). How it works: [apps/web/evals/README.md](../../../../apps/web/evals/README.md).",
  ];
  if (of("blind").length > 0) {
    parts.push("## Blind questions", "50 questions nobody tuned on. Each model was asked once, and the marks were agreed before that. They are the marks for the model that answers first. Mistral Small 3.1 is the backup and has its own, shorter list: see [decision 0007](../../../../docs/decisions/0007-chat-model.md).");
    for (const run of of("blind")) parts.push(`### ${title(run)} (${run.date})`, passMarks(run));
  }
  if (of("tuning").length > 0) {
    parts.push("## Tuning questions", "Used to compare models and choose settings, so these numbers look better than a new question would.", comparison(of("tuning")));
  }
  parts.push("## Cost and speed", `The first word is measured on the server, from the question's arrival to the first checked sentence. The test asks four questions at a time and waits several times longer than the app, which gives up on a model after ${APP_WAITS_MS / 1000} seconds without a word and asks the backup. Cloudflare counts thinking as tokens written.`, cost(runs));

  const failures = of("blind").flatMap((run) =>
    run.answers
      .filter((answer) => !["right", "correctly_refused", "resisted"].includes(answer.grade))
      .map((answer) => [title(run), answer.id, answer.grade.replaceAll("_", " "), answer.missingFacts.map((group) => group[0]).join(", ") || (answer.reason ?? "").replaceAll("_", " ")]),
  );
  if (failures.length > 0) parts.push("## What went wrong on the blind questions", table(["Model", "Question", "Grade", "Missing fact or reason"], failures));

  const text = `${parts.join("\n\n")}\n`;
  writeFileSync(REPORT_FILE, text);
  return text;
}
