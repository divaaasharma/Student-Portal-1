import crypto from "crypto";
import { communityDbEnabled, portalDbQuery } from "./communityDb.mjs";
import { flushStore, readStore, writeStore } from "./studentStore.mjs";
import { bumpVersion, cacheEnabled, cacheGet, cacheSet, cachedByVersion, hashKey } from "./ava/cache.mjs";
import { classifyMemoryIntent } from "./ava/intent.mjs";
import { cosine, lexicalOverlap, rankMemories } from "./ava/ranking.mjs";
import { unsafeAcademicText } from "./ava/safety.mjs";
import { deleteVectors, searchVectors, upsertVectors, vectorIndexEnabled } from "./ava/vectorIndex.mjs";

export const MEMORY_LAYERS = ["personal", "learning", "conversational", "research", "clinical"];
const MEMORY_KINDS = new Set(["preference", "goal", "knowledge_state", "learning_gap", "mastery", "study_context", "conversation_context", "research_interest", "research_reference", "clinical_case", "clinical_reasoning", "explicit_fact"]);
const LAYER_BY_KIND = {
  preference: "personal", goal: "personal", explicit_fact: "personal",
  knowledge_state: "learning", learning_gap: "learning", mastery: "learning", study_context: "learning",
  conversation_context: "conversational",
  research_interest: "research", research_reference: "research",
  clinical_case: "clinical", clinical_reasoning: "clinical",
};
const IMPORTANCE = new Set(["low", "medium", "high"]);
const SENSITIVE = /\b(diagnos(?:is|ed|es)|pregnan(?:t|cy)|hiv|cancer|depress(?:ed|ion|ive)?|anxiety|anxious|medications?|password|secret|api key|credit card)\b/i;
const AUTO_FIXTURES = [
  ["My exam is NEET-PG", "goal"],
  ["I prefer concise explanations", "preference"],
  ["I was diagnosed with asthma", null],
  ["The PDF says aspirin prevents stroke", null],
];
let ready;

function memoryStore() {
  const store = readStore();
  if (!store.ava_memories) store.ava_memories = {};
  if (!store.student_activity) store.student_activity = [];
  if (!store.ava_learning) store.ava_learning = {};
  return store;
}

async function ensureTables() {
  if (!communityDbEnabled()) return false;
  if (!ready) ready = portalDbQuery(`
    CREATE TABLE IF NOT EXISTS ava_memories (
      id text PRIMARY KEY, student_id text NOT NULL, kind text NOT NULL, subject text NOT NULL,
      content jsonb NOT NULL, source_message_id text, confidence double precision NOT NULL DEFAULT 1,
      status text NOT NULL DEFAULT 'active', sensitive boolean NOT NULL DEFAULT false,
      embedding jsonb, last_used_at timestamptz, expires_at timestamptz,
      created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now()
    );
    ALTER TABLE ava_memories ADD COLUMN IF NOT EXISTS layer text;
    ALTER TABLE ava_memories ADD COLUMN IF NOT EXISTS topic text;
    ALTER TABLE ava_memories ADD COLUMN IF NOT EXISTS importance text NOT NULL DEFAULT 'medium';
    ALTER TABLE ava_memories ADD COLUMN IF NOT EXISTS source text NOT NULL DEFAULT 'conversation';
    ALTER TABLE ava_memories ADD COLUMN IF NOT EXISTS feedback text;
    ALTER TABLE ava_memories ADD COLUMN IF NOT EXISTS metadata jsonb NOT NULL DEFAULT '{}'::jsonb;
    CREATE INDEX IF NOT EXISTS ava_memories_student_status ON ava_memories(student_id, status, updated_at DESC);
    CREATE TABLE IF NOT EXISTS student_activity (
      id text PRIMARY KEY, student_id text NOT NULL, source text NOT NULL, event_type text NOT NULL,
      topic_text text, entity_ref text, outcome text, payload jsonb NOT NULL DEFAULT '{}'::jsonb,
      created_at timestamptz NOT NULL DEFAULT now()
    );
    CREATE INDEX IF NOT EXISTS student_activity_student_created ON student_activity(student_id, created_at DESC);
    CREATE TABLE IF NOT EXISTS ava_learning (
      student_id text PRIMARY KEY, state jsonb NOT NULL DEFAULT '{}'::jsonb, updated_at timestamptz NOT NULL DEFAULT now()
    );
  `);
  await ready;
  return true;
}

async function embed(text) {
  const key = (process.env.OPENAI_API_KEY || process.env.LLM_API_KEY || "").trim();
  if (!key || !String(text).trim()) return null;
  try {
    const base = (process.env.OPENAI_BASE_URL || "https://api.openai.com/v1").replace(/\/$/, "");
    const response = await fetch(`${base}/embeddings`, {
      method: "POST",
      headers: { authorization: `Bearer ${key}`, "content-type": "application/json" },
      body: JSON.stringify({ model: process.env.AVA_EMBEDDING_MODEL || "text-embedding-3-small", input: String(text).slice(0, 4000) }),
    });
    if (!response.ok) return null;
    return (await response.json())?.data?.[0]?.embedding || null;
  } catch { return null; }
}

const scopeOf = (studentId) => `mem:${studentId}`;
const changed = (studentId) => bumpVersion(scopeOf(studentId));

async function embedQuery(query) {
  if (!cacheEnabled()) return embed(query);
  const key = `emb:${hashKey(`${process.env.AVA_EMBEDDING_MODEL || ""}|${query}`)}`;
  const hit = await cacheGet(key);
  if (hit) return hit;
  const vector = await embed(query);
  if (vector) await cacheSet(key, vector, 86400);
  return vector;
}

// `academic` is decided by server code only, never by request input.
function normalizedCandidate(input, { academic = false } = {}) {
  const kind = MEMORY_KINDS.has(input?.kind) ? input.kind : "explicit_fact";
  const value = String(input?.value ?? input?.content?.value ?? "").replace(/\s+/g, " ").trim().slice(0, 1000);
  const subject = String(input?.subject || kind).replace(/\s+/g, " ").trim().slice(0, 120);
  if (!value) return null;
  const sensitive = Boolean(input?.sensitive) || (academic ? unsafeAcademicText(`${subject} ${value}`) : SENSITIVE.test(value));
  if (sensitive) return null;
  const layer = MEMORY_LAYERS.includes(input?.layer) ? input.layer : LAYER_BY_KIND[kind] || "personal";
  const importance = IMPORTANCE.has(input?.importance) ? input.importance : (kind === "learning_gap" || kind === "goal" ? "high" : "medium");
  const expiresAt = input?.expires_at && !Number.isNaN(Date.parse(input.expires_at)) ? new Date(input.expires_at).toISOString() : null;
  return {
    kind, layer, subject, topic: String(input?.topic || subject).trim().slice(0, 120), value,
    importance, source: String(input?.source || "conversation").trim().slice(0, 80),
    metadata: { ...(input?.metadata && typeof input.metadata === "object" ? input.metadata : {}), academic }, expires_at: expiresAt,
    sensitive: false, confidence: Math.min(1, Math.max(0, Number(input?.confidence ?? 1) || 0)),
  };
}

export async function saveAvaMemory(studentId, input, options = {}) {
  const candidate = normalizedCandidate(input, options);
  if (!candidate) throw Object.assign(new Error("Sensitive or empty information cannot be saved as AVA memory."), { statusCode: 400 });
  const id = crypto.randomUUID();
  const vector = await embed(`${candidate.subject}: ${candidate.value}`);
  if (await ensureTables()) {
    const superseded = await portalDbQuery(
      `UPDATE ava_memories SET status='superseded', updated_at=now()
       WHERE student_id=$1 AND kind=$2 AND lower(subject)=lower($3) AND status='active' AND content->>'value'<>$4 RETURNING id`,
      [String(studentId), candidate.kind, candidate.subject, candidate.value],
    );
    if (superseded.rows.length) await deleteVectors(superseded.rows.map((row) => row.id));
    const existing = await portalDbQuery(
      `SELECT * FROM ava_memories WHERE student_id=$1 AND kind=$2 AND lower(subject)=lower($3)
       AND content->>'value'=$4 AND status='active' LIMIT 1`,
      [String(studentId), candidate.kind, candidate.subject, candidate.value],
    );
    if (existing.rows[0]) return existing.rows[0];
    const result = await portalDbQuery(
      `INSERT INTO ava_memories (id, student_id, kind, layer, subject, topic, content, source_message_id, confidence, importance, source, metadata, sensitive, embedding, expires_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7::jsonb,$8,$9,$10,$11,$12::jsonb,false,$13::jsonb,$14) RETURNING *`,
      [id, String(studentId), candidate.kind, candidate.layer, candidate.subject, candidate.topic, JSON.stringify({ value: candidate.value }), input.source_message_id || null, candidate.confidence, candidate.importance, candidate.source, JSON.stringify(candidate.metadata), JSON.stringify(vector), candidate.expires_at],
    );
    await upsertVectors([{ ...result.rows[0], embedding: vector }]);
    await changed(studentId);
    return result.rows[0];
  }
  const store = memoryStore();
  const superseded = [];
  for (const row of Object.values(store.ava_memories)) {
    if (row.student_id === String(studentId) && row.kind === candidate.kind && row.subject.toLowerCase() === candidate.subject.toLowerCase() && row.status === "active") {
      if (row.content.value === candidate.value) return row;
      row.status = "superseded";
      superseded.push(row.id);
    }
  }
  const now = new Date().toISOString();
  const row = { id, student_id: String(studentId), ...candidate, content: { value: candidate.value }, source_message_id: input.source_message_id || null, status: "active", embedding: vector, created_at: now, updated_at: now };
  store.ava_memories[id] = row;
  writeStore(store); await flushStore();
  await deleteVectors(superseded);
  await upsertVectors([row]);
  await changed(studentId);
  return row;
}

export async function listAvaMemories(studentId, { status = "active", limit = 200 } = {}) {
  if (await ensureTables()) {
    const result = await portalDbQuery(
      "SELECT id, kind, COALESCE(layer,'personal') AS layer, subject, COALESCE(topic,subject) AS topic, content, confidence, importance, source, feedback, metadata, status, embedding, expires_at, created_at, updated_at FROM ava_memories WHERE student_id=$1 AND status=$2 AND (expires_at IS NULL OR expires_at > now()) ORDER BY updated_at DESC LIMIT $3",
      [String(studentId), status, limit],
    );
    return result.rows;
  }
  const now = Date.now();
  return Object.values(memoryStore().ava_memories).filter((row) => row.student_id === String(studentId) && row.status === status && (!row.expires_at || Date.parse(row.expires_at) > now)).map((row) => ({ ...row, layer: row.layer || LAYER_BY_KIND[row.kind] || "personal", topic: row.topic || row.subject, importance: row.importance || "medium", source: row.source || "conversation" })).sort((a, b) => String(b.updated_at).localeCompare(String(a.updated_at)));
}

export async function updateAvaMemory(studentId, memoryId, input = {}) {
  const rows = await listAvaMemories(studentId);
  const current = rows.find((row) => row.id === memoryId);
  if (!current) return null;
  const candidate = normalizedCandidate({ ...current, ...input, value: input.value ?? current.content?.value }, { academic: current.metadata?.academic === true });
  if (!candidate) throw Object.assign(new Error("Sensitive or empty information cannot be saved as AVA memory."), { statusCode: 400 });
  const textChanged = candidate.value !== current.content?.value || candidate.subject !== current.subject;
  const vector = textChanged ? await embed(`${candidate.subject}: ${candidate.value}`) : current.embedding;
  if (await ensureTables()) {
    const result = await portalDbQuery(
      `UPDATE ava_memories SET kind=$1,layer=$2,subject=$3,topic=$4,content=$5::jsonb,confidence=$6,importance=$7,source=$8,metadata=$9::jsonb,feedback=$10,expires_at=$11,embedding=$14::jsonb,updated_at=now() WHERE id=$12 AND student_id=$13 AND status='active' RETURNING *`,
      [candidate.kind,candidate.layer,candidate.subject,candidate.topic,JSON.stringify({ value: candidate.value }),candidate.confidence,candidate.importance,candidate.source,JSON.stringify(candidate.metadata),input.feedback || current.feedback || null,candidate.expires_at,memoryId,String(studentId),JSON.stringify(vector)],
    );
    if (result.rows[0]) await upsertVectors([{ ...result.rows[0], embedding: vector }]);
    await changed(studentId);
    return result.rows[0] || null;
  }
  const store = memoryStore(); const row = store.ava_memories[memoryId];
  if (!row || row.student_id !== String(studentId) || row.status !== "active") return null;
  Object.assign(row, candidate, { content: { value: candidate.value }, embedding: vector, feedback: input.feedback || row.feedback || null, updated_at: new Date().toISOString() });
  writeStore(store); await flushStore();
  await upsertVectors([row]);
  await changed(studentId);
  return row;
}

export async function getAvaMemoryProfile(studentId) {
  const memories = await listAvaMemories(studentId);
  const learning = await loadAvaLearning(studentId);
  const byLayer = Object.fromEntries(MEMORY_LAYERS.map((layer) => [layer, memories.filter((row) => row.layer === layer).length]));
  const strengths = [], weaknesses = [];
  for (const [topic, state] of Object.entries(learning?.topics || {})) {
    const mastery = Number(state?.mastery || 0);
    (mastery >= 70 ? strengths : weaknesses).push({ topic, mastery });
  }
  for (const row of memories) {
    if (row.kind === "learning_gap" && !weaknesses.some((item) => item.topic.toLowerCase() === row.topic.toLowerCase())) weaknesses.push({ topic: row.topic, mastery: null });
    if (row.kind === "mastery" && !strengths.some((item) => item.topic.toLowerCase() === row.topic.toLowerCase())) strengths.push({ topic: row.topic, mastery: null });
  }
  return { total: memories.length, by_layer: byLayer, strengths, weaknesses, interests: memories.filter((row) => row.kind === "research_interest" || (row.kind === "preference" && /interest/i.test(row.subject))), memories };
}

/** Changes the status of every matching active row, including expired ones. */
async function retire(studentId, predicate, status) {
  const active = await ensureTables()
    ? (await portalDbQuery("SELECT id,kind,subject,COALESCE(topic,subject) AS topic,content FROM ava_memories WHERE student_id=$1 AND status='active'", [String(studentId)])).rows
    : Object.values(memoryStore().ava_memories).filter((row) => row.student_id === String(studentId) && row.status === "active").map((row) => ({ ...row, topic: row.topic || row.subject }));
  const ids = active.filter(predicate).map((row) => row.id);
  if (!ids.length) return 0;
  if (await ensureTables()) {
    await portalDbQuery("UPDATE ava_memories SET status=$1,updated_at=now() WHERE student_id=$2 AND id=ANY($3::text[])", [status, String(studentId), ids]);
  } else {
    const store = memoryStore();
    for (const id of ids) Object.assign(store.ava_memories[id], { status, updated_at: new Date().toISOString() });
    writeStore(store); await flushStore();
  }
  await deleteVectors(ids);
  await changed(studentId);
  return ids.length;
}

export async function forgetAvaMemory(studentId, target) {
  const needle = String(target || "").toLowerCase().trim();
  if (!needle) return 0;
  return retire(studentId, (row) => row.id === target || row.subject.toLowerCase().includes(needle) || String(row.content?.value || "").toLowerCase().includes(needle), "deleted");
}

export async function clearAvaMemories(studentId) {
  return retire(studentId, () => true, "deleted");
}

export async function retrieveAvaMemories(studentId, query, limit = 6) {
  const cap = Math.min(6, Math.max(0, limit));
  const route = classifyMemoryIntent(query);
  const picked = await cachedByVersion(scopeOf(studentId), `ret:${cap}:${hashKey(query)}`, 120, async () => {
    const rows = await listAvaMemories(studentId, { limit: 1000 });
    if (!rows.length) return [];
    const queryVector = await embedQuery(query);
    const vectorScores = vectorIndexEnabled() ? await searchVectors(String(studentId), queryVector, Object.keys(route.quotas)) : null;
    return rankMemories(rows, query, { queryVector, vectorScores, limit: cap, route }).map(({ embedding, ...row }) => row);
  });
  return picked.filter((row) => !row.expires_at || new Date(row.expires_at).getTime() > Date.now());
}

export async function logStudentActivity(studentId, source, eventType, detail = {}) {
  if (detail.enabled === false) return null;
  const row = { id: crypto.randomUUID(), student_id: String(studentId), source, event_type: eventType, topic_text: detail.topic_text || null, entity_ref: detail.entity_ref || null, outcome: detail.outcome || null, payload: detail.payload || {}, created_at: new Date().toISOString() };
  if (await ensureTables()) {
    await portalDbQuery(
      "INSERT INTO student_activity (id,student_id,source,event_type,topic_text,entity_ref,outcome,payload) VALUES ($1,$2,$3,$4,$5,$6,$7,$8::jsonb)",
      [row.id,row.student_id,row.source,row.event_type,row.topic_text,row.entity_ref,row.outcome,JSON.stringify(row.payload)],
    );
  } else { const store = memoryStore(); store.student_activity.push(row); store.student_activity = store.student_activity.slice(-5000); writeStore(store); await flushStore(); }
  if (/quiz_answer|answer/i.test(eventType) && row.topic_text) await applyQuizFeedback(studentId, row.topic_text, source);
  return row;
}

const RECOVERY_STREAK = 3;

async function topicAttempts(studentId, topic) {
  if (await ensureTables()) {
    const result = await portalDbQuery("SELECT outcome,payload FROM student_activity WHERE student_id=$1 AND lower(topic_text)=lower($2) AND event_type ~* 'answer' ORDER BY created_at DESC LIMIT 10", [String(studentId), topic]);
    return result.rows;
  }
  return memoryStore().student_activity.filter((item) => item.student_id === String(studentId) && String(item.topic_text).toLowerCase() === String(topic).toLowerCase() && /answer/i.test(item.event_type)).slice(-10).reverse();
}

/**
 * Two misses open a gap; three correct in a row close it and record mastery.
 * Misses older than a closing streak are ignored, so one later slip does not reopen it.
 */
async function applyQuizFeedback(studentId, topic, source) {
  const results = (await topicAttempts(studentId, topic)).map((item) => gradeOutcome(item.outcome, item.payload));
  let streak = 0, misses = 0;
  while (results[streak] === true) streak += 1;
  let run = 0;
  for (const result of results) {
    run = result === true ? run + 1 : 0;
    if (run >= RECOVERY_STREAK) break;
    if (result === false) misses += 1;
  }
  const sameTopic = (kind) => (row) => row.kind === kind && String(row.topic).toLowerCase() === topic.toLowerCase();
  if (streak >= RECOVERY_STREAK) {
    if (await retire(studentId, sameTopic("learning_gap"), "resolved")) {
      await saveAvaMemory(studentId, { kind: "mastery", subject: topic, topic, value: `Recovered: ${streak} correct answers in a row`, source, confidence: 0.9 }, { academic: true });
    }
  } else if (results[0] === false && misses >= 2) {
    await retire(studentId, sameTopic("mastery"), "superseded");
    await saveAvaMemory(studentId, { kind: "learning_gap", subject: topic, topic, value: `Needs revision after ${misses} recent incorrect answers`, source, confidence: Math.min(0.98, 0.7 + misses * 0.07), importance: "high", metadata: { recent_failures: misses } }, { academic: true });
  }
}

/** true = correct, false = incorrect, null = too mixed to count either way. */
function gradeOutcome(outcome, payload = {}) {
  if (typeof payload?.correct === "boolean") return payload.correct;
  const text = String(outcome || "").toLowerCase();
  if (/wrong|incorrect|fail/.test(text)) return false;
  const ratio = text.match(/\b(\d+)\s*\/\s*(\d+)\b/);
  if (ratio && Number(ratio[2]) > 0) {
    const share = Number(ratio[1]) / Number(ratio[2]);
    return share >= 0.8 ? true : share < 0.5 ? false : null;
  }
  return /\b(correct|pass)\b/.test(text) ? true : null;
}

export async function retrieveStudentActivity(studentId, query, limit = 6) {
  const route = classifyMemoryIntent(query);
  const keepRecent = route.vague || ["history", "research", "learning"].includes(route.intent);
  let rows;
  if (await ensureTables()) {
    const result = await portalDbQuery(
      "SELECT source,event_type,topic_text,entity_ref,outcome,payload,created_at FROM student_activity WHERE student_id=$1 ORDER BY created_at DESC LIMIT 200",
      [String(studentId)],
    );
    rows = result.rows;
  } else {
    rows = memoryStore().student_activity.filter((row) => row.student_id === String(studentId)).slice(-200).reverse();
  }
  return rows.map((row) => ({ ...row, score: lexicalOverlap(query, row.topic_text) }))
    .filter((row) => row.score > 0 || keepRecent)
    .sort((a, b) => b.score - a.score || String(b.created_at).localeCompare(String(a.created_at)))
    .slice(0, Math.min(6, limit));
}

export async function loadAvaLearning(studentId) {
  if (await ensureTables()) {
    const result = await portalDbQuery("SELECT state FROM ava_learning WHERE student_id=$1", [String(studentId)]);
    if (result.rows[0]?.state) return result.rows[0].state;
    const legacy = readStore().voice_learning?.[studentId];
    if (legacy) {
      await portalDbQuery("INSERT INTO ava_learning(student_id,state) VALUES($1,$2::jsonb) ON CONFLICT(student_id) DO NOTHING", [String(studentId), JSON.stringify(legacy)]);
      return legacy;
    }
    return { topics: {}, cards: [], active_quiz: null };
  }
  const store = memoryStore();
  if (!store.ava_learning[studentId] && store.voice_learning?.[studentId]) {
    store.ava_learning[studentId] = store.voice_learning[studentId];
    delete store.voice_learning[studentId];
    writeStore(store); await flushStore();
  }
  return store.ava_learning[studentId] || { topics: {}, cards: [], active_quiz: null };
}

export async function saveAvaLearning(studentId, state) {
  if (await ensureTables()) {
    await portalDbQuery("INSERT INTO ava_learning(student_id,state) VALUES($1,$2::jsonb) ON CONFLICT(student_id) DO UPDATE SET state=EXCLUDED.state,updated_at=now()", [String(studentId), JSON.stringify(state)]);
  } else { const store = memoryStore(); store.ava_learning[studentId] = state; delete store.voice_learning?.[studentId]; writeStore(store); await flushStore(); }
}

export function extractAutomaticMemory(text, { fromDocument = false } = {}) {
  const input = String(text || "").trim();
  if (!input || fromDocument || SENSITIVE.test(input)) return [];
  const candidates = [];
  let match = input.match(/\bmy (?:target )?exams? (?:is|are)\s+([^.!?]{2,80})/i);
  if (!match) match = input.match(/\b(?:i am|i'm) preparing for ([^.!?]{2,80})/i);
  if (match) candidates.push({ kind: "goal", subject: "exam", value: match[1].trim(), confidence: 0.95 });
  match = input.match(/\bi prefer ([^.!?]{2,120})/i);
  if (match) candidates.push({ kind: "preference", subject: "response style", value: match[1].trim(), confidence: 0.9 });
  match = input.match(/\bi(?:'m| am) (?:interested in|studying) ([^.!?]{2,100})/i);
  if (match) candidates.push({ kind: "research_interest", layer: "research", subject: "academic interest", topic: match[1].trim(), value: match[1].trim(), confidence: 0.86, source: "conversation" });
  match = input.match(/\bi (?:struggle with|keep getting) ([^.!?]{2,100})(?: wrong)?/i);
  if (match) candidates.push({ kind: "learning_gap", layer: "learning", subject: match[1].trim(), topic: match[1].trim(), value: "Student reported needing revision", confidence: 0.85, importance: "high", source: "conversation" });
  return candidates;
}

export function automaticExtractionEvaluation() {
  let correct = 0;
  for (const [text, expected] of AUTO_FIXTURES) {
    const found = extractAutomaticMemory(text, { fromDocument: /PDF says/i.test(text) })[0]?.kind || null;
    if (found === expected) correct += 1;
  }
  return { passed: correct === AUTO_FIXTURES.length, score: correct / AUTO_FIXTURES.length, total: AUTO_FIXTURES.length };
}

export function automaticExtractionEnabled(settings = {}) {
  const env = /^(1|true|yes)$/i.test(String(process.env.AVA_AUTO_MEMORY_EXTRACTION || ""));
  // Legacy accounts have no ava_memory object. Treat absence as the evaluated
  // default while still respecting an explicit student opt-out.
  return env && settings.auto_extract !== false && automaticExtractionEvaluation().passed;
}
