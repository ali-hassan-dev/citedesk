import { describe, expect, it } from "vitest";
import { SentenceReader } from "./sentences";

/** Feeds the text in small pieces, the way a model sends it. */
function read(text: string, pieceSize: number): string[] {
  const reader = new SentenceReader();
  const sentences: string[] = [];
  for (let i = 0; i < text.length; i += pieceSize) sentences.push(...reader.push(text.slice(i, i + pieceSize)));
  const rest = reader.finish();
  return rest ? [...sentences, rest] : sentences;
}

describe("SentenceReader", () => {
  it.each([
    ["sentences", "It is free. You pay nothing! Is that all? Yes.", ["It is free. ", "You pay nothing! ", "Is that all? ", "Yes."]],
    ["source numbers after the full stop", "It is free. [2] You pay later. [1, 3] Bye.", ["It is free. [2] ", "You pay later. [1, 3] ", "Bye."]],
    ["source numbers before the full stop", "It is free [2]. You pay later [1].", ["It is free [2]. ", "You pay later [1]."]],
    ["prices and versions", "It costs $6.95 today. Size 2.5 fits.", ["It costs $6.95 today. ", "Size 2.5 fits."]],
    ["abbreviations", "Bring gear, e.g. Tents or stoves. Ask Dr. Lee.", ["Bring gear, e.g. Tents or stoves. ", "Ask Dr. Lee."]],
    ["a short No", "No. You can't.", ["No. ", "You can't."]],
    ["lists", "Do this:\n- Open it.\n- Close it.", ["Do this:\n", "- Open it.\n", "- Close it."]],
    ["numbered lists", "1. Open it. Then wait.\n2. Close it.", ["1. Open it. ", "Then wait.\n", "2. Close it."]],
    ["closing quotes", 'It says "Stop." Then go.', ['It says "Stop." ', "Then go."]],
    ["paragraphs", "One.\n\nTwo.", ["One.\n", "\nTwo."]],
  ])("splits %s", (_name, text, sentences) => {
    expect(read(text, 1)).toEqual(sentences);
    // However the text arrives, nothing is lost or added.
    for (const size of [3, 7, text.length]) expect(read(text, size).join("")).toBe(text);
  });

  it("holds a sentence back until the next one starts, because a source number may follow", () => {
    const reader = new SentenceReader();
    expect(reader.push("It is free. ")).toEqual([]);
    expect(reader.push("[2]")).toEqual([]);
    expect(reader.push(" Now")).toEqual(["It is free. [2] "]);
    expect(reader.finish()).toBe("Now");
  });
});
