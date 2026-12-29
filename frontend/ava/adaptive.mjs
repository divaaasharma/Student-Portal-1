/** Turns open learning gaps into next actions using material the student already has. */
import { lexicalOverlap } from "./ranking.mjs";

export function buildRecommendations({ memories, learning, store, studentId, now = Date.now() }) {
  const gaps = memories.filter((row) => row.kind === "learning_gap" && row.feedback !== "incorrect");
  const seen = new Set(gaps.map((row) => row.topic.toLowerCase()));
  // Spaced repetition: topics whose review date has passed, even with no open gap.
  const due = Object.entries(learning?.topics || {})
    .filter(([topic, state]) => !seen.has(topic.toLowerCase()) && state?.next_review_at && Date.parse(state.next_review_at) <= now)
    .map(([topic]) => ({ topic, reason: "Due for spaced review" }));
  const owned = [
    ...Object.values(store.documents || {}).map((row) => ({ owner: row.user_id, type: "document", id: row.id, title: row.filename || row.title })),
    ...Object.values(store.lecture_notes || {}).map((row) => ({ owner: row.user_id, type: "lecture_note", id: row.id, title: row.title || row.filename })),
    ...Object.values(store.study_decks || {}).map((row) => ({ owner: row.user_id, type: "study_deck", id: row.id, title: row.title || row.topic })),
  ].filter((row) => row.owner === studentId && row.title);
  return [...gaps.map((row) => ({ topic: row.topic, reason: row.content.value })), ...due].slice(0, 5).map(({ topic, reason }) => ({
    topic,
    reason,
    materials: owned.filter((row) => lexicalOverlap(topic, row.title) >= 0.5).slice(0, 3).map(({ owner, ...row }) => row),
    references: memories.filter((row) => row.kind === "research_reference" && lexicalOverlap(topic, `${row.topic} ${row.content.value}`) >= 0.5)
      .slice(0, 3).map((row) => ({ title: row.content.value, url: row.metadata?.url || null })),
    revision_prompt: `Quiz me on ${topic}`,
  }));
}