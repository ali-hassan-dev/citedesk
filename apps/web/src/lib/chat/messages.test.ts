import { describe, expect, it } from "vitest";
import { splitCitations, stepText } from "./messages";

describe("splitCitations", () => {
  it("separates text and source numbers", () => {
    expect(splitCitations("Free over $75 [1][2]. Yes.", 2)).toEqual([
      { type: "text", text: "Free over $75 " },
      { type: "citation", number: 1 },
      { type: "citation", number: 2 },
      { type: "text", text: ". Yes." },
    ]);
  });
  it("leaves numbers without a source as text", () => {
    expect(splitCitations("See [3].", 2)).toEqual([
      { type: "text", text: "See " },
      { type: "text", text: "[3]" },
      { type: "text", text: "." },
    ]);
  });
  it("keeps links and images as plain characters, and drops bold marks", () => {
    expect(splitCitations("**Go** to [us](https://x.test) ![i](https://x.test/i.png)", 1)).toEqual([
      { type: "text", text: "Go to [us](https://x.test) ![i](https://x.test/i.png)" },
    ]);
  });
});

describe("stepText", () => {
  it("says what is happening", () => {
    expect(stepText(null)).toBe("Searching");
    expect(stepText({ step: "reading", sections: 8 })).toBe("Reading 8 sections");
    expect(stepText({ step: "reading", sections: 1 })).toBe("Reading 1 section");
  });
});
