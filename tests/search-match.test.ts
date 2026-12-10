// The toolbar search's text matcher, tested directly: it is a pure module so
// these cases need no DOM and no board. What it returns is the whole contract
// the rest of the search relies on — a hit, and the runs of the ORIGINAL text
// the card underlines.
import { describe, expect, it } from "vitest";
import { matchText } from "../lib/search-match";

describe("matchText", () => {
  it("matches case-insensitively and reports the run in the original text", () => {
    expect(matchText("Fix the login bug", "LOGIN")).toEqual({ ranges: [[8, 13]] });
    expect(matchText("Fix the login bug", "Login")).toEqual({ ranges: [[8, 13]] });
  });

  it("misses a query the text does not contain", () => {
    expect(matchText("Fix the login bug", "walnut")).toBeNull();
  });

  it("treats a blank query as no match, so an empty box never marks anything", () => {
    expect(matchText("Fix the login bug", "")).toBeNull();
    expect(matchText("Fix the login bug", "   ")).toBeNull();
  });

  it("reports every non-overlapping occurrence", () => {
    expect(matchText("INC-15 crash and INC-15 fix", "INC-15")).toEqual({
      ranges: [
        [0, 6],
        [17, 23],
      ],
    });
  });

  it("never overlaps two ranges, even for a self-overlapping query", () => {
    expect(matchText("aaaa", "aa")).toEqual({
      ranges: [
        [0, 2],
        [2, 4],
      ],
    });
  });

  it("keeps ranges aligned to the original text across case folding", () => {
    // Every offset below is a code-unit offset into the string as written.
    const text = "Über the LANTERN";
    expect(matchText(text, "lantern")).toEqual({ ranges: [[9, 16]] });
    expect(text.slice(9, 16)).toBe("LANTERN");
  });
});
