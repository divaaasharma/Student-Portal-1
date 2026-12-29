/**
 * Cleans PDF / copy-pasted document text before chunking, retrieval, and citations.
 * Fixes end-of-line hyphenation and spurious spaces inside words without stripping
 * legitimate hyphens (e.g. HFrEF, follow-up) or normal paragraph breaks.
 */

/** Short tokens that must not be glued to the following word. */
const MERGE_BLOCKLIST = new Set(
  [
    "a",
    "an",
    "as",
    "at",
    "be",
    "by",
    "do",
    "go",
    "he",
    "if",
    "in",
    "is",
    "it",
    "me",
    "my",
    "no",
    "of",
    "on",
    "or",
    "so",
    "to",
    "up",
    "us",
    "we",
    "the",
    "and",
    "for",
    "are",
    "was",
    "but",
    "not",
    "you",
    "all",
    "can",
    "had",
    "her",
    "his",
    "how",
    "its",
    "may",
    "new",
    "now",
    "old",
    "our",
    "out",
    "see",
    "two",
    "way",
    "who",
    "car",
    "pre",
    "per",
    "pro",
    "sub",
    "non",
    "anti",
    "post",
    "re",
    "de",
    "co",
    "ex",
    "un",
    "via",
    "per",
    "cm",
    "mm",
    "mg",
    "ml",
    "iv",
    "po",
    "bp",
    "hr",
  ].map((w) => w.toLowerCase()),
);

/**
 * Join hyphenated line breaks from PDF layout (`interven-\n tional` → `interventional`).
 * Removes the hyphen only when it ends a line (soft break), not mid-word compounds.
 */
export function joinLineBreakHyphens(text) {
  return String(text || "").replace(
    /([A-Za-z]{2,})-(?:\u00AD)?\s*(?:\r?\n|\r)\s*([a-z][A-Za-z'-]*)/g,
    "$1$2",
  );
}

/** Inline hyphenation with stray space (`interven- tional`). */
export function joinInlineHyphenBreaks(text) {
  return String(text || "").replace(/([A-Za-z]{2,})-(?:\u00AD)?\s+([a-z][A-Za-z'-]*)/g, "$1$2");
}

/**
 * Merge spurious spaces inside words (`eff ective` → `effective`).
 * Conservative: only short left fragments that are not real short words.
 */
export function joinSpuriousWordSpaces(text) {
  const tokens = String(text || "").match(/[A-Za-z]+|[^A-Za-z]+/g);
  if (!tokens?.length) return String(text || "");
  let changed = true;
  for (let guard = 0; guard < 48 && changed; guard += 1) {
    changed = false;
    for (let index = 0; index < tokens.length - 2; index += 1) {
      const left = tokens[index];
      const gap = tokens[index + 1];
      const right = tokens[index + 2];
      if (!/^[a-z]{1,3}$/.test(left) || gap !== " " || !/^[a-z]{3,}$/.test(right)) continue;
      if (MERGE_BLOCKLIST.has(left.toLowerCase())) continue;
      tokens[index] = `${left}${right}`;
      tokens.splice(index + 1, 2);
      changed = true;
      break;
    }
  }
  return tokens.join("");
}

/** Letters broken across a newline without a hyphen (`eff\nective`). */
export function joinMidWordLineBreaks(text) {
  let out = String(text || "");
  for (let pass = 0; pass < 4; pass++) {
    let changed = false;
    const re = /([a-z]{2,4})\n([a-z]{3,})/gi;
    let cursor = 0;
    let rebuilt = "";
    let match;
    while ((match = re.exec(out))) {
      const [full, left, right] = match;
      rebuilt += out.slice(cursor, match.index);
      const key = left.toLowerCase();
      if (!MERGE_BLOCKLIST.has(key) && left.length <= 3) {
        rebuilt += `${left}${right}`;
        changed = true;
      } else {
        rebuilt += full;
      }
      cursor = match.index + full.length;
    }
    rebuilt += out.slice(cursor);
    if (!changed) break;
    out = rebuilt;
  }
  return out;
}

export function tidyParagraphWhitespace(text) {
  return String(text || "")
    .replace(/\r\n?/g, "\n")
    .replace(/\u00AD/g, "")
    .replace(/\t/g, " ")
    .replace(/[^\S\n]+/g, " ")
    .replace(/ *\n */g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

/** Full normalization for stored extract, chunking, and excerpt display. */
export function normalizeExtractedDocumentText(raw) {
  let text = String(raw || "");
  if (!text.trim()) return "";
  text = tidyParagraphWhitespace(text);
  text = joinMidWordLineBreaks(text);
  text = joinLineBreakHyphens(text);
  text = joinInlineHyphenBreaks(text);
  text = joinSpuriousWordSpaces(text);
  return tidyParagraphWhitespace(text);
}

/** Single-line form for keyword / quote substring matching (after layout fixes). */
export function normalizeForQuoteMatch(text) {
  return normalizeExtractedDocumentText(text).replace(/\s*\n\s*/g, " ").replace(/\s+/g, " ").trim();
}