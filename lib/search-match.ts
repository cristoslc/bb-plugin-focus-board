/**
 * The toolbar search's text matcher.
 *
 * One module owns every "does this printed text match this query, and where"
 * answer, so the keep pass, the reveal, and the card's mark can never drift
 * apart: the ranges a card underlines come from the same call that decided the
 * thread was a hit. It is free of React and of the plugin SDK, so it tests
 * directly.
 *
 * Matching is fuzzy with a floor (@see FUZZY_GAP and WEAK_QUERY_MAX), and the
 * ranges are `[start, end)` code-unit offsets into the ORIGINAL text, so a
 * caller can slice the string it already holds without re-folding case.
 */

export type MatchRange = readonly [start: number, end: number];

export interface TextMatch {
  /** Non-overlapping, ascending ranges of the original text the query matched. */
  ranges: MatchRange[];
  /**
   * Rank of the match: higher is better. A literal hit always outranks a fuzzy
   * one, and among fuzzy hits the compact ones score higher, so a caller that
   * ever needs to order results has the promise in hand.
   */
  score: number;
}

/**
 * The longest run of characters a fuzzy token may skip between two of its own
 * letters. Without a cap, "Focus Board" starts matching "Fooooocus ... Board"
 * shaped noise and any five-letter query matches a third of the board; with it,
 * a token spans a typo-sized gap and stops there.
 */
export const FUZZY_GAP = 3;

/**
 * The longest query (in letters, spaces excluded) allowed to match from the
 * MIDDLE of a word. A token that does not begin at a word start is a weak
 * match, and weak matches are what turn a short query into a wall of hits;
 * a longer query has to land on a word boundary.
 */
export const WEAK_QUERY_MAX = 3;

const LITERAL_WORD_START = 1000;
const LITERAL_WEAK = 600;
const FUZZY_WORD_START = 400;
const FUZZY_WEAK = 100;
const FUZZY_GAP_PENALTY = 5;

const WORD_CHAR = /[a-z0-9]/;

/**
 * A folded copy of a text: its code points lowercased once each, with the
 * original code-unit offset of every code point and whether it begins a word.
 * Folding per code point keeps the ranges aligned with the original string even
 * where a whole-string `toLowerCase()` would change its length.
 */
interface FoldedText {
  chars: string[];
  /** `offsets[i]` is the code-unit start of code point `i`; the last entry is the text's length. */
  offsets: number[];
  /** `starts[i]` is true when code point `i` begins a word. */
  starts: boolean[];
}

function foldText(text: string): FoldedText {
  const chars: string[] = [];
  const offsets: number[] = [0];
  const starts: boolean[] = [];
  let previous: string | null = null;
  for (const char of text) {
    chars.push(char.toLowerCase());
    offsets.push(offsets[offsets.length - 1] + char.length);
    starts.push(startsWord(previous, char));
    previous = char;
  }
  return { chars, offsets, starts };
}

/** A word begins at the text's start, after a non-word character, or at a camelCase hump. */
function startsWord(previous: string | null, char: string): boolean {
  if (previous === null) return true;
  if (!WORD_CHAR.test(previous.toLowerCase())) return true;
  return /[a-z]/.test(previous) && /[A-Z]/.test(char);
}

/** The query's tokens: whitespace-split, case-folded, blanks dropped. */
export function tokenizeQuery(query: string): string[] {
  return query
    .toLowerCase()
    .split(/\s+/)
    .filter((token) => token !== "");
}

interface TokenMatch {
  /** Code-point indices, `[start, end)`. */
  start: number;
  end: number;
  score: number;
}

/** The best literal (substring) occurrence of a token, if the text contains it. */
function findLiteral(folded: FoldedText, chars: readonly string[]): TokenMatch | null {
  let best: TokenMatch | null = null;
  const last = folded.chars.length - chars.length;
  for (let start = 0; start <= last; start++) {
    let offset = 0;
    while (offset < chars.length && folded.chars[start + offset] === chars[offset]) offset++;
    if (offset !== chars.length) continue;
    const score =
      (folded.starts[start] ? LITERAL_WORD_START : LITERAL_WEAK) + Math.min(chars.length, 20);
    if (best === null || score > best.score) {
      best = { start, end: start + chars.length, score };
    }
  }
  return best;
}

/** Every non-overlapping literal occurrence of a token, ascending. */
function findLiteralRuns(folded: FoldedText, chars: readonly string[]): number[] {
  const runs: number[] = [];
  const last = folded.chars.length - chars.length;
  let start = 0;
  while (start <= last) {
    let offset = 0;
    while (offset < chars.length && folded.chars[start + offset] === chars[offset]) offset++;
    if (offset === chars.length) {
      runs.push(start);
      start += chars.length;
      continue;
    }
    start += 1;
  }
  return runs;
}

/**
 * The best in-order occurrence of a token's letters, gaps allowed up to
 * `FUZZY_GAP` between consecutive letters. Scans forward from every candidate
 * first letter, which makes the window it finds the most compact one for that
 * start.
 */
function findFuzzy(
  folded: FoldedText,
  chars: readonly string[],
  allowWeak: boolean,
): TokenMatch | null {
  let best: TokenMatch | null = null;
  for (let start = 0; start < folded.chars.length; start++) {
    if (folded.chars[start] !== chars[0]) continue;
    if (!allowWeak && !folded.starts[start]) continue;
    let cursor = start + 1;
    let gaps = 0;
    let matched = true;
    for (let index = 1; index < chars.length; index++) {
      let found = -1;
      for (
        let candidate = cursor;
        candidate < folded.chars.length && candidate - cursor <= FUZZY_GAP;
        candidate++
      ) {
        if (folded.chars[candidate] === chars[index]) {
          found = candidate;
          break;
        }
      }
      if (found < 0) {
        matched = false;
        break;
      }
      gaps += found - cursor;
      cursor = found + 1;
    }
    if (!matched) continue;
    const score =
      (folded.starts[start] ? FUZZY_WORD_START : FUZZY_WEAK) - gaps * FUZZY_GAP_PENALTY;
    if (best === null || score > best.score) {
      best = { start, end: cursor, score };
    }
  }
  return best;
}

/** One token against one folded text: literal first, fuzzy behind it, weak gated. */
function matchToken(
  folded: FoldedText,
  token: string,
  allowWeak: boolean,
): { runs: TokenMatch[]; score: number } | null {
  const chars = [...token];
  if (chars.length === 0) return null;
  const literal = findLiteral(folded, chars);
  if (literal !== null) {
    // A literal hit that starts mid-word is still a weak match: the token IS
    // there, so there is nothing better behind it to fall back to.
    if (!folded.starts[literal.start] && !allowWeak) return null;
    // Every occurrence marks, so a title that repeats the word marks it twice.
    const runs = findLiteralRuns(folded, chars).map((start) => ({
      start,
      end: start + chars.length,
      score: (folded.starts[start] ? LITERAL_WORD_START : LITERAL_WEAK) + Math.min(chars.length, 20),
    }));
    const score = runs.reduce((best, run) => Math.max(best, run.score), 0);
    return { runs, score };
  }
  const fuzzy = findFuzzy(folded, chars, allowWeak);
  return fuzzy === null ? null : { runs: [fuzzy], score: fuzzy.score };
}

/** Sort and fold touching or overlapping runs into one, so a mark never nests. */
function mergeRanges(ranges: MatchRange[]): MatchRange[] {
  const sorted = [...ranges].sort((a, b) => a[0] - b[0]);
  const merged: MatchRange[] = [];
  for (const range of sorted) {
    const last = merged[merged.length - 1];
    if (last !== undefined && range[0] <= last[1]) {
      merged[merged.length - 1] = [last[0], Math.max(last[1], range[1])];
      continue;
    }
    merged.push(range);
  }
  return merged;
}

/**
 * Every token of `query` found in `text`, with the runs they cover and the sum
 * of their scores. `null` when the query is blank, the text is empty, or any
 * token has no place in the text at all: a multi-word query is an AND.
 */
export function matchText(text: string, query: string): TextMatch | null {
  const tokens = tokenizeQuery(query);
  if (tokens.length === 0 || text === "") return null;
  const folded = foldText(text);
  const allowWeak = tokens.join("").length <= WEAK_QUERY_MAX;
  const ranges: MatchRange[] = [];
  let score = 0;
  for (const token of tokens) {
    const match = matchToken(folded, token, allowWeak);
    if (match === null) return null;
    for (const run of match.runs) {
      ranges.push([folded.offsets[run.start], folded.offsets[run.end]]);
    }
    score += match.score;
  }
  return { ranges: mergeRanges(ranges), score };
}
