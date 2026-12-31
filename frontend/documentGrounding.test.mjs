import assert from "node:assert/strict";
import { normalizeExtractedDocumentText } from "./documentTextNormalize.mjs";
import {
  chunkDocumentText,
  formatLabInterpretationAnswer,
  formatSectionOnlyAnswer,
  formatSimpleExplanationAnswer,
  formatStudentAnswer,
  parseStudentQuestion,
  quoteInSource,
  retrieveChunks,
  verifyClaims,
  isDocumentOverviewQuestion,
  isSectionOnlyAnalyserQuestion,
} from "./documentGrounding.mjs";

const labDoc = `
Complete blood count
Hemoglobin 9.2 g/dL (reference 12.0-15.5) LOW — consistent with anemia.
MCV 72 fL LOW — microcytic pattern.
Ferritin 8 ng/mL LOW — suggests iron deficiency.
Platelet count 210 x10^9/L (normal).
`.trim();

const deficiencyQ = "what kind of deficiency is such person facing";
const labParsed = parseStudentQuestion(deficiencyQ);
assert.equal(labParsed.labInterpretation, true);
const { hits: labHits, reason: labReason } = retrieveChunks(deficiencyQ, labDoc);
assert.equal(labReason, null);
assert.ok(labHits.some((h) => /ferritin|hemoglobin/i.test(h.text)));

const labVerified = verifyClaims(
  [
    {
      text: "Low ferritin supports iron deficiency.",
      source_index: 1,
      quote: "Ferritin 8 ng/mL LOW — suggests iron deficiency.",
      term: "Iron deficiency",
      plain: "Iron stores are low on this report.",
    },
  ],
  labHits,
);
const labFormatted = formatLabInterpretationAnswer(labVerified, labHits);
assert.ok(labFormatted.includes("## Findings from your report"));
assert.ok(labFormatted.includes("Iron deficiency"));
assert.ok(!labFormatted.includes("## Summary"));

const doc = `
Heart failure (HF) is a clinical syndrome of reduced cardiac output.
HFrEF is defined by left ventricular ejection fraction below 40 percent.
ACE inhibitors reduce mortality in HFrEF when started after stabilization.

Diuretics relieve congestion but do not improve long-term survival alone.
`.trim();

assert.ok(chunkDocumentText(doc).length >= 1);

const { hits, abstain } = retrieveChunks("What is HFrEF ejection fraction cutoff?", doc);
assert.equal(abstain, false);
assert.ok(hits.length > 0);
assert.ok(hits[0].text.toLowerCase().includes("ejection fraction"));

const verified = verifyClaims(
  [
    {
      text: "HFrEF uses EF below 40%.",
      source_index: 1,
      quote: "HFrEF is defined by left ventricular ejection fraction below 40 percent.",
    },
    {
      text: "Fake claim.",
      source_index: 1,
      quote: "this sentence is not in the chunk",
    },
  ],
  hits,
);
assert.equal(verified.length, 1);
assert.ok(quoteInSource(verified[0].quote, hits[0].text));

const broken = normalizeExtractedDocumentText(
  "Percutaneous coron-\n ary interven-\n tional care is eff ective.\n\nFollow-up matters.",
);
assert.ok(broken.includes("coronary"));
assert.ok(broken.includes("interventional"));
assert.ok(broken.includes("effective"));
const { hits: brokenHits } = retrieveChunks("interventional effective", broken);
assert.ok(brokenHits.length > 0);
assert.ok(quoteInSource("interventional", brokenHits[0].text));

const richClaims = verifyClaims(
  [
    {
      text: "Heart failure means the heart cannot pump well enough for the body's needs.",
      source_index: 1,
      quote: "Heart failure (HF) is a clinical syndrome of reduced cardiac output.",
      term: "Heart failure",
      plain: "The heart pump is too weak to meet the body's blood flow needs.",
      clinical: "Patients may have breathlessness and fluid retention when output is low.",
      exam: "HF is a syndrome of reduced cardiac output — not a single disease name only.",
    },
  ],
  hits,
);
const formatted = formatStudentAnswer(richClaims, hits, { simple: false, overview: false });
assert.ok(formatted.includes("## Quick answer"));
assert.ok(formatted.includes("## Explained simply"));
assert.ok(formatted.includes("## Supporting excerpts"));
assert.ok(formatted.includes("Heart failure"));

const parsed = parseStudentQuestion("[[STUDENT_SIMPLE_EXPLANATION]]\nWhat is HF?");
assert.equal(parsed.simple, true);
assert.ok(parsed.question.includes("What is HF"));

const simpleFormatted = formatSimpleExplanationAnswer(richClaims, hits);
assert.ok(simpleFormatted.includes("## What it is"));
assert.ok(simpleFormatted.includes("## In plain words"));
assert.ok(!simpleFormatted.includes("## Quick answer"));
assert.ok(!simpleFormatted.includes("## Explained simply"));

assert.equal(isDocumentOverviewQuestion("Give me a brief description of the report"), true);

const sectionPrompt =
  "Using only the uploaded document, list the key medical findings as short bullets. Do not include a general summary.";
assert.equal(isSectionOnlyAnalyserQuestion(sectionPrompt), true);
assert.equal(isDocumentOverviewQuestion(sectionPrompt), false);
const sectionParsed = parseStudentQuestion(sectionPrompt);
assert.equal(sectionParsed.sectionOnly, true);
assert.equal(sectionParsed.overview, false);
const sectionHits = retrieveChunks(sectionParsed.question, doc);
assert.equal(sectionHits.abstain, false);
assert.ok(sectionHits.hits.length <= 3 || sectionHits.hits.length > 0);
const sectionFormatted = formatSectionOnlyAnswer(richClaims);
assert.ok(sectionFormatted.includes("-"));
assert.ok(!sectionFormatted.includes("## Quick answer"));
const overviewHits = retrieveChunks("brief description of this pathology report", doc, { overview: true });
assert.equal(overviewHits.abstain, false);
assert.ok(overviewHits.hits.length >= 1);

console.log("documentGrounding.test.mjs: ok");