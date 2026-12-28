/** Automatic research and clinical memories from structured portal events. */
import { saveAvaMemory } from "../avaLongTermMemory.mjs";
import { unsafeAcademicText } from "./safety.mjs";

const DAY = 86400000;
const clean = (value, max = 300) => String(value || "").replace(/\s+/g, " ").trim().slice(0, max);

async function trySave(studentId, input) {
  try {
    return await saveAvaMemory(studentId, input, { academic: true });
  } catch (err) {
    if (err.statusCode !== 400) console.error("ava capture failed", err.message);
    return null;
  }
}

export async function captureResearch(studentId, { query, sources = [] }) {
  const topic = clean(query, 120);
  if (!topic || unsafeAcademicText(topic)) return [];
  const expires_at = new Date(Date.now() + 180 * DAY).toISOString();
  const saved = [await trySave(studentId, { kind: "research_interest", subject: topic, topic, value: `Searched: ${topic}`, source: "medical_research", confidence: 0.7, importance: "low", expires_at })];
  for (const source of sources.filter((row) => /pubmed\.ncbi\.nlm\.nih\.gov\/\d+/.test(row?.url || "")).slice(0, 3)) {
    const pmid = source.url.match(/\.gov\/(\d+)/)[1];
    saved.push(await trySave(studentId, { kind: "research_reference", subject: `PMID ${pmid}`, topic, value: clean(source.title), source: "pubmed", expires_at, metadata: { pmid, url: source.url } }));
  }
  return saved.filter(Boolean);
}

/** Cases are simulations, but the student types free text, so every field is screened. */
export async function captureClinicalCase(studentId, item) {
  const submission = item?.submission || {};
  const topic = clean(item?.specialty || "general medicine", 120);
  const safe = (value) => { const text = clean(value); return text && !unsafeAcademicText(text) ? text : ""; };
  const diagnosis = safe(submission.primary_diagnosis);
  const list = Array.isArray(submission.differentials) ? submission.differentials : [submission.differentials];
  const differentials = list.map((row) => safe(typeof row === "string" ? row : row?.diagnosis || row?.name)).filter(Boolean).slice(0, 5);
  const plan = safe(submission.management_plan);
  const subject = `case ${item.id}`;
  const saved = [await trySave(studentId, { kind: "clinical_case", subject, topic, value: `${topic} practice case${diagnosis ? `; answered ${diagnosis}` : ""}`, source: "clinical_cases", metadata: { case_id: item.id } })];
  if (differentials.length || plan) {
    saved.push(await trySave(studentId, { kind: "clinical_reasoning", subject, topic, value: [differentials.length && `Differentials: ${differentials.join(", ")}`, plan && `Plan: ${plan}`].filter(Boolean).join(". "), source: "clinical_cases", metadata: { case_id: item.id } }));
  }
  return saved.filter(Boolean);
}