import { extractAutomaticMemory } from "../avaLongTermMemory.mjs";
import { extractionMetrics, retrievalMetrics } from "../ava/evaluation.mjs";
import { EXTRACTION_CASES, RETRIEVAL_CASES } from "../ava/fixtures.mjs";

console.log("retrieval", retrievalMetrics(RETRIEVAL_CASES));
console.log("regex extraction", extractionMetrics(EXTRACTION_CASES, extractAutomaticMemory));