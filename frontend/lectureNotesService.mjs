/**
 * Build Ava lecture notes from uploaded audio, video, or study documents.
 */

import { excerptFromUpload } from "./analyserService.mjs";
import { transcriptionConfigured, transcribeLectureAudio } from "./voiceTranscribe.mjs";

const MAX_SOURCE_CHARS = 24_000;

const AUDIO_RE = /\.(mp3|wav|m4a|aac|ogg|webm)$/i;
const VIDEO_RE = /\.(mp4|mov|webm)$/i;

const TOPIC_SYSTEM =
  "You write descriptive study notes for a medical student from the lecture transcript only. " +
  "Return one JSON object with keys: title, topics. " +
  "topics is an array of 3 to 8 objects with keys name, definition, explanation, examples, questions. " +
  "examples is an array of 1 to 4 short strings. " +
  "questions is an array of 2 to 4 objects with keys prompt and answer. " +
  "Do not invent facts that are not in the source. Do not diagnose patients.";

const ENRICH_SYSTEM =
  "You write lecture study material for a medical student using ONLY the transcript below. " +
  "Return one JSON object with keys: short_summary, important_topics, key_takeaways, detailed_notes, practice_questions. " +
  "short_summary: 4-8 sentences on what the teacher covered. " +
  "important_topics: array of 3-10 topic name strings. " +
  "key_takeaways: array of 5-12 bullet strings for revision. " +
  "detailed_notes: object with keys introduction, main_topics, definitions, examples, key_concepts, important_facts, " +
  "teacher_instructions, conclusion, revision_points (each a string). " +
  "practice_questions: array of 4-8 objects with prompt and answer grounded in the lecture. " +
  "Do not invent content outside the transcript.";

function cleanText(text) {
  return String(text || "")
    .replace(/\s+/g, " ")
    .trim();
}

function parseJsonObject(raw) {
  const text = String(raw || "").trim();
  const start = text.indexOf("{");
  const end = text.lastIndexOf("}");
  if (start < 0 || end <= start) return null;
  try {
    return JSON.parse(text.slice(start, end + 1));
  } catch {
    return null;
  }
}

async function openaiChat(system, userContent, max_tokens = 3500) {
  const key = (process.env.OPENAI_API_KEY || process.env.LLM_API_KEY || "").trim();
  const base = (process.env.OPENAI_BASE_URL || process.env.LLM_BASE_URL || "https://api.openai.com/v1").replace(/\/$/, "");
  const model = process.env.OPENAI_MODEL || process.env.LLM_MODEL || "gpt-4o-mini";
  if (!key) return null;
  const response = await fetch(`${base}/chat/completions`, {
    method: "POST",
    headers: { authorization: `Bearer ${key}`, "content-type": "application/json" },
    body: JSON.stringify({
      model,
      temperature: 0,
      max_tokens,
      messages: [
        { role: "system", content: system },
        { role: "user", content: userContent.slice(0, MAX_SOURCE_CHARS) },
      ],
    }),
  });
  if (!response.ok) return null;
  const data = await response.json();
  return data?.choices?.[0]?.message?.content?.trim() || null;
}

export function lectureUploadKind(filename, contentType = "") {
  const lower = String(filename || "").toLowerCase();
  const media = String(contentType || "").split(";")[0].trim().toLowerCase();
  if (AUDIO_RE.test(lower) || media.startsWith("audio/")) return "audio";
  if (VIDEO_RE.test(lower) || media.startsWith("video/")) return "video";
  if (lower.endsWith(".pdf") || media === "application/pdf") return "pdf";
  if (lower.endsWith(".docx") || media.includes("wordprocessingml")) return "docx";
  if (lower.endsWith(".txt") || lower.endsWith(".md") || media.startsWith("text/")) return "txt";
  return null;
}

async function extractSourceText(data, filename, contentType) {
  const kind = lectureUploadKind(filename, contentType);
  if (!kind) {
    const err = new Error("Upload a lecture audio, video, PDF, Word (.docx), or text file.");
    err.statusCode = 400;
    throw err;
  }
  if (kind === "audio" || kind === "video") {
    if (!transcriptionConfigured()) {
      const err = new Error("Voice transcription is not available right now. Configure OPENAI_API_KEY on the server.");
      err.statusCode = 503;
      throw err;
    }
    const transcript = await transcribeLectureAudio(data, { filename, contentType, language: "auto" });
    return {
      kind: kind === "video" ? "video" : "audio",
      source: cleanText(transcript),
      pageCount: null,
    };
  }
  if (kind === "docx") {
    const err = new Error(
      "Word (.docx) lectures are not supported on this server yet. Upload MP3/M4A, PDF, or plain text.",
    );
    err.statusCode = 400;
    throw err;
  }
  const analyserKind = kind === "pdf" ? "pdf" : "note";
  const { text, pageCount } = await excerptFromUpload(analyserKind, data);
  const source = cleanText(text);
  return { kind, source, pageCount };
}

function normalizeTopics(data) {
  const topics = [];
  for (const item of data?.topics || []) {
    if (!item || typeof item !== "object") continue;
    const name = cleanText(item.name).slice(0, 160);
    const definition = cleanText(item.definition).slice(0, 800);
    const explanation = cleanText(item.explanation).slice(0, 2000);
    const examples = (item.examples || []).map((row) => cleanText(row).slice(0, 400)).filter(Boolean).slice(0, 4);
    const questions = [];
    for (const question of item.questions || []) {
      if (!question || typeof question !== "object") continue;
      const prompt = cleanText(question.prompt).slice(0, 400);
      const answer = cleanText(question.answer).slice(0, 800);
      if (prompt && answer) questions.push({ prompt, answer });
    }
    if (name && definition && explanation) {
      topics.push({
        name,
        definition,
        explanation,
        examples: examples.length ? examples : ["See the lecture source."],
        questions: questions.length ? questions : [{ prompt: `What is ${name}?`, answer: definition }],
      });
    }
  }
  return topics;
}

function fallbackStructured(source, title) {
  const preview = source.slice(0, 1200);
  return {
    title,
    topics: [
      {
        name: title,
        definition: preview.slice(0, 240) || "Lecture overview",
        explanation: preview,
        examples: [],
        questions: [{ prompt: `Summarise ${title}`, answer: preview.slice(0, 400) }],
      },
    ],
  };
}

export async function structureTopics(source, title) {
  const raw = await openaiChat(TOPIC_SYSTEM, source, 3500);
  const data = parseJsonObject(raw);
  const topics = normalizeTopics(data);
  if (!topics.length) return fallbackStructured(source, title);
  return { title: cleanText(data?.title || title).slice(0, 200) || title, topics };
}

export async function enrichNotes(source, structured) {
  const raw = await openaiChat(ENRICH_SYSTEM, source, 4500);
  const data = parseJsonObject(raw) || {};
  const practice = [];
  for (const item of data.practice_questions || []) {
    if (!item || typeof item !== "object") continue;
    const prompt = cleanText(item.prompt).slice(0, 400);
    const answer = cleanText(item.answer).slice(0, 800);
    if (prompt && answer) practice.push({ prompt, answer });
  }
  const detailed = data.detailed_notes && typeof data.detailed_notes === "object" ? data.detailed_notes : {};
  const topicNames = (structured?.topics || []).map((row) => row.name).filter(Boolean);
  const fallbackSummary = cleanText(source).slice(0, 1200);
  return {
    short_summary: cleanText(data.short_summary).slice(0, 2500) || fallbackSummary,
    important_topics: (data.important_topics || []).map((row) => cleanText(row).slice(0, 160)).filter(Boolean).slice(0, 12)
      .concat(topicNames)
      .filter((value, idx, arr) => arr.indexOf(value) === idx)
      .slice(0, 12),
    key_takeaways: (data.key_takeaways || []).map((row) => cleanText(row).slice(0, 400)).filter(Boolean).slice(0, 14),
    detailed_notes: {
      introduction: cleanText(detailed.introduction).slice(0, 3000),
      main_topics: cleanText(detailed.main_topics).slice(0, 3000),
      definitions: cleanText(detailed.definitions).slice(0, 3000),
      examples: cleanText(detailed.examples).slice(0, 3000),
      key_concepts: cleanText(detailed.key_concepts).slice(0, 3000),
      important_facts: cleanText(detailed.important_facts).slice(0, 3000),
      teacher_instructions: cleanText(detailed.teacher_instructions).slice(0, 3000),
      conclusion: cleanText(detailed.conclusion).slice(0, 3000),
      revision_points: cleanText(detailed.revision_points).slice(0, 3000),
    },
    practice_questions: practice.length
      ? practice.slice(0, 10)
      : (structured?.topics || [])
          .flatMap((topic) => (topic.questions || []).map((q) => ({ prompt: q.prompt, answer: q.answer })))
          .slice(0, 8),
  };
}

export function lectureStudyBrief(note) {
  const summary = note.short_summary || "";
  const takeaways = (note.key_takeaways || []).slice(0, 6).map((row) => `- ${row}`).join("\n");
  return (
    `Lecture ready: ${note.title}\n\n` +
    `Short summary\n${summary || note.notes?.topics?.[0]?.explanation?.slice(0, 600) || "Open the notes tabs for the full breakdown."}\n\n` +
    `Key takeaways\n${takeaways || "- Open Detailed Notes for more."}\n\n` +
    "Ask me to explain any topic, create MCQs, or prepare exam questions from this lecture."
  ).slice(0, 4000);
}

export function serializeLectureNote(note, { includeText = false } = {}) {
  const payload = {
    id: note.id,
    title: note.title,
    source_kind: note.source_kind,
    filename: note.filename,
    created_at: note.created_at,
    notes: note.notes,
    short_summary: note.short_summary || note.notes?.short_summary || "",
    important_topics: note.important_topics || note.notes?.important_topics || [],
    key_takeaways: note.key_takeaways || note.notes?.key_takeaways || [],
    detailed_notes: note.detailed_notes || note.notes?.detailed_notes || {},
    practice_questions: note.practice_questions || note.notes?.practice_questions || [],
    assistant_text: note.assistant_text || "",
  };
  if (includeText) {
    payload.source_text = note.source_text || "";
    payload.transcription = note.source_text || "";
  }
  return payload;
}

export async function buildLectureNoteFromUpload({ data, filename, contentType }) {
  const safeName = String(filename || "lecture").slice(0, 200);
  const buffer = Buffer.isBuffer(data) ? data : Buffer.from(data || []);
  if (!buffer.length) {
    const err = new Error("Choose a lecture file to upload.");
    err.statusCode = 400;
    throw err;
  }
  const extracted = await extractSourceText(buffer, safeName, contentType);
  const { kind, source, pageCount } = extracted;
  if (!source || source.length < 80) {
    const err = new Error("Not enough lecture speech or text was found in that file.");
    err.statusCode = 422;
    throw err;
  }
  const title = safeName.replace(/\.[^.]+$/, "") || "Lecture";
  const structured = await structureTopics(source.slice(0, MAX_SOURCE_CHARS), title);
  const enriched = await enrichNotes(source.slice(0, MAX_SOURCE_CHARS), structured);
  const notes = {
    title: structured.title,
    topics: structured.topics,
    ...enriched,
  };
  const note = {
    title: structured.title,
    source_kind: kind,
    filename: safeName,
    page_count: pageCount ?? null,
    source_text: source.slice(0, MAX_SOURCE_CHARS),
    excerpt: source.slice(0, 20000),
    notes,
    short_summary: enriched.short_summary,
    important_topics: enriched.important_topics,
    key_takeaways: enriched.key_takeaways,
    detailed_notes: enriched.detailed_notes,
    practice_questions: enriched.practice_questions,
  };
  note.assistant_text = lectureStudyBrief(note);
  return note;
}