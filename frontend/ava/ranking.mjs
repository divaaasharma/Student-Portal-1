/** Pure layer-aware ranking: no I/O, so it can be evaluated offline. */
import { classifyMemoryIntent, contentWords } from "./intent.mjs";

export function cosine(a, b) {
  if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length || !a.length) return 0;
  let dot = 0, aa = 0, bb = 0;
  for (let i = 0; i < a.length; i += 1) { dot += a[i] * b[i]; aa += a[i] ** 2; bb += b[i] ** 2; }
  return aa && bb ? dot / Math.sqrt(aa * bb) : 0;
}

export function lexicalOverlap(query, text) {
  const q = contentWords(query);
  if (!q.size) return 0;
  const t = contentWords(text);
  let hits = 0;
  for (const word of q) if (t.has(word)) hits += 1;
  return hits / q.size;
}

/** Standing context that shapes every answer, so it needs no similarity to the query. */
const isCore = (row) => (row.kind === "preference" && /style|response|explanation|language/i.test(row.subject)) ||
  (row.kind === "goal" && /exam/i.test(row.subject));

export function rankMemories(rows, query, { queryVector = null, vectorScores = null, limit = 6, now = Date.now(), route = classifyMemoryIntent(query) } = {}) {
  const minSemantic = Number(process.env.AVA_MIN_SIMILARITY) || 0.3;
  const scored = rows
    .filter((row) => row.feedback !== "incorrect" && (route.quotas[row.layer] || isCore(row)))
    .map((row) => {
      const semantic = vectorScores?.get(row.id) ?? cosine(queryVector, row.embedding);
      const lexical = lexicalOverlap(query, `${row.subject} ${row.topic || ""} ${row.content?.value || ""}`);
      const similarity = Math.max(semantic, lexical * 0.8);
      const ageDays = Math.max(0, (now - new Date(row.updated_at || row.created_at).getTime()) / 86400000);
      const importance = row.importance === "high" ? 1 : row.importance === "low" ? 0.25 : 0.6;
      const boost = (route.primary.includes(row.layer) ? 0.1 : 0) + (row.feedback === "useful" ? 0.05 : 0);
      const score = 0.55 * similarity + 0.15 * Number(row.confidence ?? 1) + 0.1 * 0.5 ** (ageDays / 30) + 0.1 * importance + boost;
      return { ...row, score, matched: lexical > 0 || semantic >= minSemantic };
    })
    .sort((a, b) => b.score - a.score);

  const layerHasMatch = new Set(scored.filter((row) => row.matched).map((row) => row.layer));
  const eligible = scored.filter((row) => row.matched || isCore(row) ||
    (route.primary.includes(row.layer) && route.vague && !layerHasMatch.has(row.layer)));
  // Core rows go first so a tight limit cannot push out the response-style preference.
  eligible.sort((a, b) => Number(isCore(b)) - Number(isCore(a)) || b.score - a.score);

  const used = {};
  const picked = [];
  for (const row of eligible) {
    if (picked.length >= limit) break;
    // Standing context does not compete with topical memories for a layer quota.
    if (!isCore(row)) {
      if ((used[row.layer] || 0) >= (route.quotas[row.layer] || 0)) continue;
      used[row.layer] = (used[row.layer] || 0) + 1;
    }
    picked.push(row);
  }
  return picked.sort((a, b) => b.score - a.score);
}