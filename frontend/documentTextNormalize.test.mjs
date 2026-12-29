import assert from "node:assert/strict";
import {
  joinInlineHyphenBreaks,
  joinLineBreakHyphens,
  joinSpuriousWordSpaces,
  normalizeExtractedDocumentText,
  normalizeForQuoteMatch,
} from "./documentTextNormalize.mjs";

assert.equal(joinLineBreakHyphens("interven-\n tional cardiology"), "interventional cardiology");
assert.equal(joinInlineHyphenBreaks("car- diovascular"), "cardiovascular");
assert.equal(joinSpuriousWordSpaces("eff ective treatment"), "effective treatment");
assert.equal(normalizeExtractedDocumentText("non-\n invasive\n\nfollow-up dose"), "noninvasive\n\nfollow-up dose");
assert.equal(normalizeExtractedDocumentText("intervention is eff ective."), "intervention is effective.");

const preserved = normalizeExtractedDocumentText("HFrEF and ACE-inhibitor therapy");
assert.ok(preserved.includes("HFrEF"));
assert.ok(preserved.includes("ACE-inhibitor"));

assert.equal(normalizeForQuoteMatch("eff\nective\n\ncare"), "effective care");

console.log("documentTextNormalize.test.mjs: ok");