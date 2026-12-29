/** Offline retrieval and extraction metrics over labelled cases. */
import { rankMemories } from "./ranking.mjs";

export function retrievalMetrics(cases, rank = (memories, query) => rankMemories(memories, query)) {
  let precision = 0, recall = 0, reciprocal = 0, returned = 0, irrelevant = 0;
  for (const { query, memories, relevant } of cases) {
    const ids = rank(memories, query).map((row) => row.id);
    const hits = ids.filter((id) => relevant.includes(id)).length;
    precision += ids.length ? hits / ids.length : relevant.length ? 0 : 1;
    recall += relevant.length ? hits / relevant.length : 1;
    const first = ids.findIndex((id) => relevant.includes(id));
    reciprocal += relevant.length ? (first < 0 ? 0 : 1 / (first + 1)) : 1;
    returned += ids.length;
    irrelevant += ids.length - hits;
  }
  const n = cases.length || 1;
  return { cases: cases.length, precision: precision / n, recall: recall / n, mrr: reciprocal / n, irrelevant_rate: returned ? irrelevant / returned : 0 };
}

export function extractionMetrics(cases, extract) {
  let truePositive = 0, predicted = 0, expected = 0;
  for (const { text, kinds } of cases) {
    const found = extract(text).map((row) => row.kind);
    predicted += found.length;
    expected += kinds.length;
    truePositive += found.filter((kind) => kinds.includes(kind)).length;
  }
  return { precision: predicted ? truePositive / predicted : 1, recall: expected ? truePositive / expected : 1 };
}