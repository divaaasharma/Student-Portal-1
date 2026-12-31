/** Resolve lecture notes / analyser documents + session attachment context (AVA + voice). */
import { looksLikeBinaryLeakInText } from "./avaContentGuard.mjs";
import { loadLectureNote } from "./lectureNotePersistence.mjs";

const UPLOAD_LINE = /^\s*Uploaded\s+(.+?)\s*$/im;
const UPLOAD_PAREN = /\(Uploaded\s+([^)]+)\)/gi;

const DOCUMENT_SCOPE =
  /\b(summar(?:y|ize|ise)|overview|brief\s+description|describe\s+(?:this|the|my)\s+(?:report|document|pdf|file)|what\s+does\s+(?:this|the|my)\s+report|report\s+(?:say|tell|roadmap|outline|structure)|roadmap|key\s+findings?|explain\s+(?:the\s+)?findings?|important\s+concepts|each\s+section|section(?:s)?\s+(?:of|in)\s+(?:this|the|my)\s+(?:report|document)|from\s+(?:this|the|my)\s+(?:upload|uploaded|pdf|document|report)|this\s+(?:report|document|pdf|file|upload)|uploaded\s+(?:report|document|pdf|file)|pathology\s+report|lab\s+report)\b/i;

const DOCUMENT_SCOPE_LOOSE =
  /\b(the\s+report|my\s+report|that\s+report|this\s+upload|my\s+upload|the\s+upload|correct\s+(?:about|regarding)\s+(?:that|this|the)|what\s+you\s+said\s+about\s+(?:the|this|my)\s+(?:report|document|upload))\b/i;

const EXPLICIT_DOCUMENT_REF =
  /\b(this|that|the|my|uploaded|attached)\s+(document|pdf|file|paper|notes?|slides?|lecture|report)\b|\bfrom (?:my|the|this|that) (?:notes?|slides?|document|pdf|file|report|upload)\b/i;

const LECTURE_STUDY_TOOLS =
  /\b(quiz(?:\s+me)?|flashcards?|mcqs?|test\s+me|revise|revision(?:\s+notes?)?|study\s+notes?|exam\s+pearls?|key\s+terms?|tell\s+me\s+more|go\s+deeper|explain\s+(?:that|this|it|again)|what\s+about|follow[- ]up|diagram|table|figure|illustration)\b/i;

const GENERAL_CURRICULUM =
  /\bwhat\s+is\s+(?:the\s+)?[a-z][a-z\s-]{2,40}\??$|\bdefine\s+[a-z][a-z\s-]{2,40}\b|\bexplain\s+(?:cardiology|ecg|anatomy|physiology)\b/i;

/** Lab reports / blood work follow-ups (often asked after an initial summary). */
const LAB_REPORT_FOLLOWUP =
  /\b(deficien(?:cy|t)|anaemi|anemia|haemoglobin|hemoglobin|ferritin|vitamin|iron|platelet|mcv|mch|mchc|wbc|rbc|glucose|hba1c|cholesterol|triglyceride|creatinine|bilirubin|lab(?:oratory)?|blood\s+(?:test|work|report)|abnormal|below\s+normal|above\s+normal|reference\s+range|out\s+of\s+range|such\s+(?:a\s+)?person|this\s+patient|these\s+(?:results|values|tests|findings)|what\s+kind\s+of|which\s+(?:test|marker|value|parameter))\b/i;

export function isLabReportFollowUpQuestion(utterance) {
  return LAB_REPORT_FOLLOWUP.test(String(utterance || "").trim());
}

export function parseStudyRefs(rawList = []) {
  const names = new Set();
  const noteIds = new Set();
  const documentIds = new Set();
  for (const item of rawList) {
    const token = String(item || "").trim();
    if (!token) continue;
    const note = token.match(/^note:([a-f0-9-]{36})$/i);
    const doc = token.match(/^doc:([a-f0-9-]{36})$/i);
    if (note) noteIds.add(note[1]);
    else if (doc) documentIds.add(doc[1]);
    else names.add(token.toLowerCase());
  }
  return { names, noteIds, documentIds };
}

/** De-dupe refs; later entries win (most recent upload). */
export function orderedStudyRefs(rawList = []) {
  const map = new Map();
  for (const item of normalizeFileList(rawList)) {
    const key = item.toLowerCase();
    map.delete(key);
    map.set(key, item);
  }
  return [...map.values()].slice(-8);
}

/** Which upload should ground this turn — prefers filename in the message, else latest note/doc ref. */
export function primaryStudyRef(rawList = [], utterance = "") {
  const ordered = orderedStudyRefs(rawList);
  if (!ordered.length) return null;
  const text = String(utterance || "");
  for (const name of extractFilenamesFromUserContent(text)) {
    const lower = name.toLowerCase();
    const exact = ordered.find((token) => token.toLowerCase() === lower);
    if (exact) return exact;
    const byName = ordered.find(
      (token) => !/^note:/i.test(token) && !/^doc:/i.test(token) && token.toLowerCase() === lower,
    );
    if (byName) return byName;
  }
  const lectureHint = text.match(/\b(?:this|the|my)\s+[\w\s-]{0,48}\b(lecture|recording|audio|upload)\b/i);
  if (lectureHint) {
    for (let i = ordered.length - 1; i >= 0; i -= 1) {
      if (/^note:/i.test(ordered[i]) || /^doc:/i.test(ordered[i])) return ordered[i];
    }
  }
  for (let i = ordered.length - 1; i >= 0; i -= 1) {
    if (/^note:/i.test(ordered[i]) || /^doc:/i.test(ordered[i])) return ordered[i];
  }
  return ordered[ordered.length - 1];
}

export function extractFilenamesFromUserContent(content) {
  const names = new Set();
  const text = String(content || "");
  const line = UPLOAD_LINE.exec(text);
  if (line?.[1]) names.add(line[1].trim());
  let match;
  const re = new RegExp(UPLOAD_PAREN.source, UPLOAD_PAREN.flags);
  while ((match = re.exec(text))) {
    if (match[1]?.trim()) names.add(match[1].trim());
  }
  return [...names];
}

function normalizeFileList(raw) {
  if (!raw) return [];
  const list = Array.isArray(raw) ? raw : [raw];
  return list.map((item) => String(item || "").trim()).filter(Boolean);
}

/** Collect attachment refs from recent Ava turns (metadata, note:/doc: ids, filenames). */
export function activeStudyRefsFromTurns(recentTurns = [], activeFiles = []) {
  const collected = [];
  for (const turn of (recentTurns || []).slice(-12)) {
    const meta = turn?.metadata || {};
    if (meta.active_note_id) collected.push(`note:${meta.active_note_id}`);
    if (meta.active_document_id) collected.push(`doc:${meta.active_document_id}`);
    for (const name of normalizeFileList(meta.active_files)) collected.push(name);
    if (turn?.role === "user") {
      for (const name of extractFilenamesFromUserContent(turn.content)) collected.push(name);
    }
  }
  for (const name of normalizeFileList(activeFiles)) collected.push(name);
  return orderedStudyRefs(collected);
}

export function mergeActiveFiles(clientFiles, sessionFiles) {
  return orderedStudyRefs([...normalizeFileList(sessionFiles), ...normalizeFileList(clientFiles)]);
}

export function resolveSessionActiveFiles(clientFiles, conversationContext) {
  return mergeActiveFiles(clientFiles, activeStudyRefsFromTurns(conversationContext?.recentTurns || []));
}

export function isDocumentScopedQuestion(utterance) {
  const q = String(utterance || "").trim();
  if (!q) return false;
  if (DOCUMENT_SCOPE.test(q)) return true;
  if (DOCUMENT_SCOPE_LOOSE.test(q)) return true;
  return false;
}

export function hasActiveStudyUploads(activeFiles = []) {
  return normalizeFileList(activeFiles).length > 0;
}

/** True when answers must stay on uploaded file excerpts (not general tutor knowledge). */
const LECTURE_THIS_REF =
  /\b(?:this|the|my)\s+[\w\s-]{0,48}\b(?:lecture|recording|audio|upload)\b/i;

export function shouldBindToUploadedDocuments(utterance, activeFiles = []) {
  if (!hasActiveStudyUploads(activeFiles)) return false;
  if (isDocumentScopedQuestion(utterance)) return true;
  if (EXPLICIT_DOCUMENT_REF.test(String(utterance || ""))) return true;
  if (LECTURE_THIS_REF.test(String(utterance || ""))) return true;
  if (extractFilenamesFromUserContent(utterance).length) return true;
  const q = String(utterance || "").trim();
  if (LECTURE_STUDY_TOOLS.test(q)) return true;
  if (LAB_REPORT_FOLLOWUP.test(q)) return true;
  if (
    normalizeFileList(activeFiles).some((token) => /^note:/i.test(token) || /^doc:/i.test(token)) &&
    q.length <= 220 &&
    !GENERAL_CURRICULUM.test(q)
  ) {
    return true;
  }
  if (
    q.length <= 120 &&
    !GENERAL_CURRICULUM.test(q) &&
    (/[?]\s*$/.test(q) || /\b(why|how|when|where|which|more|again|continue|yes|ok|okay)\b/i.test(q))
  ) {
    return true;
  }
  return false;
}

/** Route voice/chat turns to the Document Agent while a lecture upload is active. */
export function shouldAutoRouteLectureToDocument(utterance, activeFiles = []) {
  if (!hasActiveStudyUploads(activeFiles)) return false;
  return shouldBindToUploadedDocuments(utterance, activeFiles);
}

function resolveMaterialForToken(store, userId, token) {
  const ref = String(token || "").trim();
  if (!ref) return null;
  const notes = Object.values(store.lecture_notes || {}).filter((row) => row.user_id === userId);
  const docs = Object.values(store.documents || {}).filter(
    (row) => row.user_id === userId && String(row.extracted_text || "").trim(),
  );
  const noteId = ref.match(/^note:([a-f0-9-]{36})$/i)?.[1];
  if (noteId) {
    const note = notes.find((row) => row.id === noteId);
    const text = lectureExtractedText(note);
    if (text) return materialRow("note", note, text);
    return null;
  }
  const docId = ref.match(/^doc:([a-f0-9-]{36})$/i)?.[1];
  if (docId) {
    const doc = docs.find((row) => row.id === docId);
    if (doc) return materialRow(doc.kind || "pdf", doc, doc.extracted_text);
    return null;
  }
  const lower = ref.toLowerCase();
  const note = notes.find((row) => String(row.filename || "").toLowerCase() === lower);
  const noteText = lectureExtractedText(note);
  if (noteText) return materialRow("note", note, noteText);
  const doc = docs.find((row) => {
    const fn = String(row.filename || row.title || "").toLowerCase();
    return fn === lower;
  });
  if (doc) return materialRow(doc.kind || "pdf", doc, doc.extracted_text);
  return null;
}

async function hydrateNoteMaterial(store, userId, token) {
  const noteId = String(token || "").match(/^note:([a-f0-9-]{36})$/i)?.[1];
  if (!noteId) return resolveMaterialForToken(store, userId, token);
  const full = await loadLectureNote(store, userId, noteId);
  const text = lectureExtractedText(full);
  if (full && text) return materialRow("note", full, text);
  return resolveMaterialForToken(store, userId, token);
}

/** Prefer full Postgres note text; always the primary (latest) ref for this turn. */
export async function resolveStudyMaterialAsync(store, userId, rawList = [], utterance = "") {
  const ordered = orderedStudyRefs(rawList);
  const primary = primaryStudyRef(ordered, utterance);
  if (primary) {
    const hit = await hydrateNoteMaterial(store, userId, primary);
    if (hit) return hit;
  }
  for (let i = ordered.length - 1; i >= 0; i -= 1) {
    const hit = await hydrateNoteMaterial(store, userId, ordered[i]);
    if (hit) return hit;
  }
  return null;
}

export function resolveStudyMaterial(store, userId, rawList = [], utterance = "") {
  const ordered = orderedStudyRefs(rawList);
  const primary = primaryStudyRef(ordered, utterance);
  if (primary) {
    const hit = resolveMaterialForToken(store, userId, primary);
    if (hit) return hit;
  }
  for (let i = ordered.length - 1; i >= 0; i -= 1) {
    const hit = resolveMaterialForToken(store, userId, ordered[i]);
    if (hit) return hit;
  }
  return null;
}

function lectureExtractedText(note) {
  if (!note) return "";
  let best = "";
  for (const raw of [note.processed_text, note.source_text, note.transcription, note.excerpt]) {
    const text = String(raw || "").trim();
    if (!text || looksLikeBinaryLeakInText(text)) continue;
    if (text.length > best.length) best = text;
  }
  return best.slice(0, 48_000);
}

function materialRow(kind, row, extractedText) {
  return {
    kind,
    id: row.id,
    title: row.filename || row.title,
    extractedText: String(extractedText || "").trim(),
    page_count: row.page_count ?? null,
    chunkCount: chunkEstimate(extractedText),
    summary: row.summary || null,
    study_notes_markdown: row.study_notes_markdown || null,
  };
}

function chunkEstimate(text) {
  const len = String(text || "").length;
  return len ? Math.max(1, Math.ceil(len / 900)) : 0;
}

export function expandDocumentFollowUp(utterance, material) {
  const text = String(utterance || "").trim();
  if (!material?.title) return utterance;
  if (LAB_REPORT_FOLLOWUP.test(text)) {
    return (
      `${text}\n\n` +
      `(Answer only from "${material.title}". Address this specific question with test names and values from the file — do not repeat a general summary.)`
    );
  }
  if (!/\b(point|paragraph|section|slide|page)\s*\d+|explain\s+(?:the\s+)?(?:second|third|2nd|3rd)|^#\d+\b/i.test(text)) {
    return utterance;
  }
  return `${text}\n\n(Answer only from the attached lecture/file: "${material.title}".)`;
}