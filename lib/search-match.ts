/**
 * The toolbar search's text matcher.
 *
 * One module owns every "does this printed text match this query, and where"
 * answer, so the keep pass, the reveal, and the card's mark can never drift
 * apart: the ranges a card underlines come from the same call that decided the
 * thread was a hit. It is free of React and of the plugin SDK, so it tests
 * directly.
 *
 * Ranges are `[start, end)` code-unit offsets into the ORIGINAL text, so a
 * caller can slice the string it already holds without re-folding case.
 */

export type MatchRange = readonly [start: number, end: number];

export interface TextMatch {
  /** Non-overlapping, ascending ranges of the original text the query matched. */
  ranges: MatchRange[];
}

/**
 * A folded copy of a text: its code points lowercased once each, with the
 * original code-unit offset of every code point. Folding per code point keeps
 * the ranges aligned with the original string even where a whole-string
 * `toLowerCase()` would change its length.
 */
interface FoldedText {
  chars: string[];
  /** `offsets[i]` is the code-unit start of code point `i`; the last entry is the text's length. */
  offsets: number[];
}

function foldText(text: string): FoldedText {
  const chars: string[] = [];
  const offsets: number[] = [0];
  for (const char of text) {
    chars.push(char.toLowerCase());
    offsets.push(offsets[offsets.length - 1] + char.length);
  }
  return { chars, offsets };
}

/** Case-insensitive literal search over folded code points; -1 when absent. */
function indexOfRun(hay: readonly string[], needle: readonly string[], from = 0): number {
  if (needle.length === 0) return -1;
  const last = hay.length - needle.length;
  for (let start = Math.max(0, from); start <= last; start++) {
    let offset = 0;
    while (offset < needle.length && hay[start + offset] === needle[offset]) offset++;
    if (offset === needle.length) return start;
  }
  return -1;
}

/**
 * Every non-overlapping occurrence of `query` in `text`, as original offsets.
 * `null` when the query is blank or nothing matches.
 */
export function matchText(text: string, query: string): TextMatch | null {
  const needle = [...query.trim().toLowerCase()];
  if (needle.length === 0 || text === "") return null;
  const folded = foldText(text);
  const ranges: MatchRange[] = [];
  let from = 0;
  for (;;) {
    const at = indexOfRun(folded.chars, needle, from);
    if (at < 0) break;
    const end = at + needle.length;
    ranges.push([folded.offsets[at], folded.offsets[end]]);
    from = end;
  }
  return ranges.length === 0 ? null : { ranges };
}
