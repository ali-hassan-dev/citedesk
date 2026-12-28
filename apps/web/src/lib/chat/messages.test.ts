import { describe, expect, it } from "vitest";
import { askAgainText, splitCitations, stepText } from "./messages";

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

describe("askAgainText", () => {
  const MIDNIGHT_UTC = new Date("2026-12-27T00:00:00Z");
  // Intl puts a narrow space before AM and PM.
  const text = (now: string, timeZone: string) => askAgainText(MIDNIGHT_UTC, new Date(now), timeZone).replace(/\s/g, " ");

  it("gives the time where the person is", () => {
    expect(text("2026-12-26T13:00:00Z", "Asia/Karachi")).toBe("You can ask again tomorrow at 5:00 AM, your time.");
    expect(text("2026-12-26T13:00:00Z", "America/New_York")).toBe("You can ask again today at 7:00 PM, your time.");
    expect(text("2026-12-26T13:00:00Z", "Asia/Kolkata")).toBe("You can ask again tomorrow at 5:30 AM, your time.");
  });
  it("says today once it is past midnight there", () => {
    expect(text("2026-12-26T20:00:00Z", "Asia/Karachi")).toBe("You can ask again today at 5:00 AM, your time.");
  });
});

describe("stepText", () => {
  it("says what is happening", () => {
    expect(stepText(null)).toBe("Searching");
    expect(stepText({ step: "reading", sections: 8 })).toBe("Reading 8 sections");
    expect(stepText({ step: "reading", sections: 1 })).toBe("Reading 1 section");
  });
});
