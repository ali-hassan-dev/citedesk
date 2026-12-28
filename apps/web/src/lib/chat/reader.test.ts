import { describe, expect, it } from "vitest";
import { AnswerReader, type Release, readSourcesLine, renumber } from "./reader";

const SECTIONS = [
  { documentName: "Shipping.md", heading: "Shipping", content: "Shipping is free on orders over $75." },
  { documentName: "Tents.md", heading: "Tents", content: "Tents are waterproof." },
  { documentName: "Returns.pdf", heading: "Returns", content: "Return unused items within 30 days." },
];

function read(answer: string, finishReason = "stop", checkFigures = true, pieceSize = 4) {
  const reader = new AnswerReader(SECTIONS, { checkFigures });
  const releases: Release[] = [];
  for (let i = 0; i < answer.length; i += pieceSize) releases.push(...reader.push(answer.slice(i, i + pieceSize)));
  releases.push(...reader.finish(finishReason));
  return { reader, releases };
}

describe("readSourcesLine", () => {
  it.each([
    ["SOURCES: 2, 3", [2, 3]],
    ["Sources: [3] and [1]", [3, 1]],
    ["**SOURCES:** 2", [2]],
    ["SOURCES: 2, 2, 9", [2]],
    ["SOURCES: none", []],
    ["Sources: None.", []],
    ["SOURCES: 7, 8", null],
    ["SOURCES:", null],
    ["SOURCES: 2 You have 3 days.", null],
    ["You can return it.", null],
  ])("reads %j", (line, numbers) => {
    expect(readSourcesLine(line, 3)).toEqual(numbers);
  });
});

describe("renumber", () => {
  it("numbers the sources in the order they were named", () => {
    expect(renumber("Free over $75 [3]. Dry [1, 3].", [3, 1])).toBe("Free over $75 [1]. Dry [2][1].");
  });
  it("drops numbers the first line didn't name", () => {
    expect(renumber("Free [2] over $75 [9].", [3])).toBe("Free over $75.");
  });
});

describe("AnswerReader", () => {
  it("shows the sources, then each sentence once it passed", () => {
    const { reader, releases } = read("SOURCES: 3, 1\nYou have 30 days. [3] Shipping is free over $75. [1]");
    expect(releases).toEqual([
      { type: "cited", sections: [3, 1] },
      { type: "text", text: "You have 30 days. [1] " },
      { type: "text", text: "Shipping is free over $75. [2]" },
    ]);
    expect(reader.verdict).toEqual({ status: "answered", reason: null });
  });

  it.each([
    ["the model says no section answers it", "SOURCES: none", "not_covered"],
    ["every source is made up", "SOURCES: 8\nYou have 30 days.", "failed_check"],
    ["the first line is missing", "You have 30 days.\nReally.", "failed_check"],
    ["there is no line break at all", "Well, ".repeat(60), "failed_check"],
    ["it names sources and says nothing", "SOURCES: 3\n", "failed_check"],
    ["the first sentence has a made-up figure", "SOURCES: 3\nYou have 90 days. Enjoy.", "failed_check"],
    ["a figure comes from a section it didn't name", "SOURCES: 2\nFree over $75.", "failed_check"],
  ])("refuses when %s, and shows nothing", (_name, answer, reason) => {
    const { reader, releases } = read(answer);
    expect(releases).toEqual([{ type: "refused", reason }]);
    expect(reader.verdict).toEqual({ status: "refused", reason });
    expect(reader.shownText).toBe("");
  });

  it("refuses at the first line, without waiting for the rest", () => {
    const reader = new AnswerReader(SECTIONS, { checkFigures: true });
    expect(reader.push("SOURCES: none\n")).toEqual([{ type: "refused", reason: "not_covered" }]);
    expect(reader.push("But I think it is 30 days.")).toEqual([]);
    expect(reader.finish("stop")).toEqual([]);
  });

  it("stops at a later made-up figure and keeps what passed", () => {
    const { reader, releases } = read("SOURCES: 3\nYou have 30 days. Then you pay $12. Sorry.");
    expect(releases.at(-1)).toEqual({ type: "stopped", reason: "failed_check" });
    expect(reader.shownText).toBe("You have 30 days. ");
    expect(reader.verdict).toEqual({ status: "incomplete", reason: "failed_check" });
    expect(reader.unknownFigures).toEqual(["12"]);
  });

  it("only takes notes when the figure check is off", () => {
    const { reader } = read("SOURCES: 3\nYou have 90 days.", "stop", false);
    expect(reader.verdict).toEqual({ status: "answered", reason: null });
    expect(reader.unknownFigures).toEqual(["90"]);
  });

  it("treats an answer cut off by the output limit as a failure", () => {
    const { reader, releases } = read("SOURCES: 3\nYou have 30 days. After that you", "length");
    expect(releases.at(-1)).toEqual({ type: "stopped", reason: "too_long" });
    expect(reader.shownText).toBe("You have 30 days. ");
    expect(read("SOURCES: 3\nYou have", "length").releases).toEqual([{ type: "refused", reason: "too_long" }]);
  });

  it("treats a missing finish as a broken answer", () => {
    expect(read("SOURCES: 3\nYou have 30 days", "other").reader.verdict).toEqual({ status: "refused", reason: "model_error" });
  });
});
