// The toolbar search's text matcher, tested directly: it is a pure module so
// these cases need no DOM and no board. What it returns is the whole contract
// the rest of the search relies on — a hit, the runs of the ORIGINAL text the
// card underlines, and a rank that orders a literal hit above a fuzzy one.
import { describe, expect, it } from "vitest";
import { matchText, tokenizeQuery } from "../lib/search-match";

/** The marked runs of a text, or null when the query did not match. */
function ranges(text: string, query: string) {
  return matchText(text, query)?.ranges ?? null;
}

describe("matchText: literal matching", () => {
  it("matches case-insensitively and reports the run in the original text", () => {
    expect(ranges("Fix the login bug", "LOGIN")).toEqual([[8, 13]]);
    expect(ranges("Fix the login bug", "Login")).toEqual([[8, 13]]);
  });

  it("misses a query the text does not contain", () => {
    expect(matchText("Fix the login bug", "walnut")).toBeNull();
  });

  it("treats a blank query as no match, so an empty box never marks anything", () => {
    expect(matchText("Fix the login bug", "")).toBeNull();
    expect(matchText("Fix the login bug", "   ")).toBeNull();
  });

  it("reports every non-overlapping occurrence", () => {
    expect(ranges("INC-15 crash and INC-15 fix", "INC-15")).toEqual([
      [0, 6],
      [17, 23],
    ]);
  });

  it("merges touching runs, so a mark never nests inside another", () => {
    // "aa" in "aaaa" is two non-overlapping occurrences that touch; they read
    // as one marked run rather than two adjacent marks.
    expect(ranges("aaaa", "aa")).toEqual([[0, 4]]);
  });

  it("keeps ranges aligned to the original text across case folding", () => {
    // Every offset below is a code-unit offset into the string as written.
    const text = "Über the LANTERN";
    expect(ranges(text, "lantern")).toEqual([[9, 16]]);
    expect(text.slice(9, 16)).toBe("LANTERN");
  });
});

describe("matchText: tokens", () => {
  it("matches every word of a multi-word query in any order across the text", () => {
    // The operator's example: the words are there, the exact phrase is not.
    expect(ranges("Focus x Board", "Focus Board")).toEqual([
      [0, 5],
      [8, 13],
    ]);
    expect(ranges("Board of Focus", "focus board")).toEqual([
      [0, 5],
      [9, 14],
    ]);
  });

  it("is an AND: one missing token fails the whole query", () => {
    expect(matchText("Focus x Board", "Focus Lane")).toBeNull();
  });

  it("splits a query on any run of whitespace and drops blanks", () => {
    expect(tokenizeQuery("  focus   board ")).toEqual(["focus", "board"]);
  });
});

describe("matchText: fuzzy, with a floor", () => {
  it("matches a token whose letters appear in order with a short gap", () => {
    // "focus" against "Fococus": one letter inserted inside the word.
    expect(ranges("Fococus Board", "focus")).toEqual([[0, 7]]);
  });

  it("refuses a gap larger than the limit", () => {
    // Nine characters between the F and the o: noise, not a typo.
    expect(matchText("F---------ocus Board", "focus")).toBeNull();
  });

  it("refuses letters out of order", () => {
    expect(matchText("Focus x Board", "boadr")).toBeNull();
    expect(matchText("Focus x Board", "odru")).toBeNull();
  });

  it("ranks a literal hit above a fuzzy one", () => {
    const literal = matchText("Focus Board", "board");
    const fuzzy = matchText("B-o-a-r-d", "board");
    expect(literal).not.toBeNull();
    expect(fuzzy).not.toBeNull();
    expect(literal?.score).toBeGreaterThan(fuzzy?.score ?? 0);
  });

  it("prefers the compact fuzzy hit over a loose one in the same text", () => {
    const compact = matchText("Focus Board", "fcus");
    const loose = matchText("F-o-c-u-s Board", "fcus");
    expect(compact).not.toBeNull();
    expect(loose).not.toBeNull();
    expect(compact?.score).toBeGreaterThan(loose?.score ?? 0);
  });

  it("lets a short query match mid-word, and holds a longer one to a word start", () => {
    // "gin" is three letters, so a hit inside "login" counts.
    expect(matchText("Fix the login bug", "gin")).not.toBeNull();
    // "ogin" is four: it has to begin a word, and it does not.
    expect(matchText("Fix the login bug", "ogin")).toBeNull();
    // The same letters at a word start match again.
    expect(matchText("Fix the ogin bug", "ogin")).not.toBeNull();
  });

  it("treats a case hump as a word start", () => {
    expect(ranges("FocusBoard", "board")).toEqual([[5, 10]]);
  });
});
