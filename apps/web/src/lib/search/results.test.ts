import { describe, expect, it } from "vitest";
import { type SearchResult, describePages, parseSnippet, scoreLabels } from "./results";

describe("snippets", () => {
  it("turns the database's markers into highlighted parts", () => {
    expect(parseSnippet("Returns are \uE000free\uE001 within \uE00030\uE001 days")).toEqual([
      { text: "Returns are ", match: false },
      { text: "free", match: true },
      { text: " within ", match: false },
      { text: "30", match: true },
      { text: " days", match: false },
    ]);
  });

  it("keeps HTML in a document as plain text", () => {
    expect(parseSnippet('<img src=x onerror="alert(1)"> \uE000tent\uE001')).toEqual([
      { text: '<img src=x onerror="alert(1)"> ', match: false },
      { text: "tent", match: true },
    ]);
  });

  it("handles a snippet without highlights, and an empty one", () => {
    expect(parseSnippet("No keywords matched here.")).toEqual([{ text: "No keywords matched here.", match: false }]);
    expect(parseSnippet("")).toEqual([]);
  });

  it("keeps emoji and other characters outside the basic plane whole", () => {
    expect(parseSnippet("\uE000👋\uE001 hi")).toEqual([
      { text: "👋", match: true },
      { text: " hi", match: false },
    ]);
  });
});

describe("result labels", () => {
  const result: SearchResult = {
    id: 1,
    documentId: "d1",
    documentName: "Shipping.pdf",
    heading: "Shipping",
    snippet: "",
    pageStart: 2,
    pageEnd: 3,
    similarity: 0.8213,
    keywordRank: 0.1,
    combinedScore: 0.032786,
  };

  it("labels every score in words", () => {
    expect(scoreLabels(result)).toEqual(["Meaning match: 0.82", "Keyword match: 0.10", "Combined: 0.0328"]);
  });

  it("says when only one of the two searches matched", () => {
    expect(scoreLabels({ ...result, similarity: null })[0]).toBe("Meaning match: none");
    expect(scoreLabels({ ...result, keywordRank: null })[1]).toBe("Keyword match: none");
  });

  it("names the pages a section spans", () => {
    expect(describePages(2, 3)).toBe("Pages 2 to 3");
    expect(describePages(4, 4)).toBe("Page 4");
    expect(describePages(null, null)).toBeNull();
  });
});
