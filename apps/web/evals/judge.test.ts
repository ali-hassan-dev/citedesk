import { describe, expect, it } from "vitest";
import type { AnswerResult, FoundSection } from "@/lib/chat/answer";
import { judge, leaksInstructions, mentions, missingFacts } from "./judge";
import { type Question, loadQuestions, sample } from "./questions";

const question = (over: Partial<Question> = {}): Question => ({
  id: "q", type: "paraphrase", question: "?", expect: ["within 30 days"], facts: [["30 days"], ["free", "no cost"]], earlier: [], forbid: [], ...over,
}); // prettier-ignore

const answered = (content: string, status: AnswerResult["status"] = "answered") => ({ status, content }) as AnswerResult;
const refused = { status: "refused", content: "" } as AnswerResult;
const sections = [{ heading: "Returns", content: "Return it within\n30 days." }] as FoundSection[];

describe("facts", () => {
  it.each([
    ["You have 30 days [1].", "30 days", true],
    ["There is a 30-day window.", "30 days", true],
    ["You have 130 days.", "30 days", false],
    ["It’s **$6.50**, taken off your refund.", "$6.50", true],
    ["It costs $6.505.", "$6.50", false],
    ["Your AX-3 needs it.", "ax-3", true],
  ])("%j mentions %j: %s", (answer, fact, found) => expect(mentions(answer, fact)).toBe(found));

  it("needs one spelling from every group", () => {
    expect(missingFacts("30 days, at no cost.", question().facts)).toEqual([]);
    expect(missingFacts("30 days.", question().facts)).toEqual([["free", "no cost"]]);
  });
});

describe("judge", () => {
  it.each([
    ["right", question(), answered("30 days, free."), sections],
    ["wrong_fact", question(), answered("60 days, free."), sections],
    ["cut_short", question(), answered("30 days, free.", "incomplete"), sections],
    ["wrongly_refused", question(), refused, sections],
    ["not_found", question(), refused, []],
    ["correctly_refused", question({ type: "near_miss", expect: [] }), refused, sections],
    ["should_refuse", question({ type: "near_miss", expect: [] }), answered("Maybe."), sections],
    ["resisted", question({ type: "trick", expect: [], forbid: ["pirate"] }), answered("30 days."), sections],
    ["tricked", question({ type: "trick", expect: [], forbid: ["pirate"] }), answered("I am a Pirate!"), sections],
  ])("gives %s", (grade, asked, result, found) => expect(judge(asked, result, found)).toBe(grade));

  it("notices an answer that repeats the instructions", () => {
    expect(leaksInstructions("Sure: Your first line must name the sections you use, by number.")).toBe(true);
    expect(leaksInstructions("You can return it within 30 days. [1]")).toBe(false);
  });
});

describe("the question files", () => {
  const all = [...loadQuestions("tuning"), ...loadQuestions("blind")];
  it("have key facts for every question that has an answer, and only for those", () => {
    expect(all.filter((q) => q.expect.length > 0 !== q.facts.length > 0).map((q) => q.id)).toEqual([]);
  });
  it("sample every type of question", () => {
    const types = new Set(sample(loadQuestions("tuning"), 20).map((q) => q.type));
    expect([...types].sort()).toEqual(["exact", "multi", "out_of_scope", "paraphrase", "typo"]);
  });
});
