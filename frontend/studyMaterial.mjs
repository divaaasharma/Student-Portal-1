/** Resolve lecture notes / analyser documents + session attachment context (AVA + voice). */

const UPLOAD_LINE = /^\s*Uploaded\s+(.+?)\s*$/im;
const UPLOAD_PAREN = /\(Uploaded\s+([^)]+)\)/gi;

const DOCUMENT_SCOPE =
  /\b(summar(?:y|ize|ise)|overview|brief\s+description|describe\s+(?:this|the|my)\s+(?:report|document|pdf|file)|what\s+does\s+(?:this|the|my)\s+report|report\s+(?:say|tell|roadmap|outline|structure)|roadmap|key\s+findings?|explain\s+(?:the\s+)?findings?|important\s+concepts|each\s+section|section(?:s)?\s+(?:of|in)\s+(?:this|the|my)\s+(?:report|document)|from\s+(?:this|the|my)\s+(?:upload|uploaded|pdf|document|report)|this\s+(?:report|document|pdf|file|upload)|uploaded\s+(?:report|document|pdf|file)|pathology\s+report|lab\s+report)\b/i;

const DOCUMENT_SCOPE_LOOSE =
  /\b(the\s+report|my\s+report|that\s+report|this\s+upload|my\s+upload|the\s+upload|correct\s+(?:about|regarding)\s+(?:that|this|the)|what\s+you\s+said\s+about\s+(?:the|this|my)\s+(?:report|document|upload))\b/i;

const EXPLICIT_DOCUMENT_REF =
  /\b(this|that|the|my|uploaded|attached)\s+(document|pdf|file|paper|notes?|slides?|lecture|report)\b|\bfrom (?:my|the|this|that) (?:notes?|slides?|document|pdf|file|report|upload)\b/i;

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
  const seen = new Set();
  const ordered = [];
  const push = (raw) => {
    const token = String(raw || "").trim();
    if (!token) return;
    const key = token.toLowerCase();
    if (seen.has(key)) return;
    seen.add(key);
    ordered.unshift(token);
  };
  for (const name of normalizeFileList(activeFiles)) push(name);
  for (const turn of [...recentTurns].reverse().slice(0, 12)) {
    const meta = turn?.metadata || {};
    if (meta.active_note_id) push(`note:${meta.active_note_id}`);
    if (meta.active_document_id) push(`doc:${meta.active_document_id}`);
    for (const name of normalizeFileList(meta.active_files)) push(name);
    if (turn?.role === "user") {
      for (const name of extractFilenamesFromUserContent(turn.content)) push(name);
    }
  }
  return ordered.slice(-8);
}

export function mergeActiveFiles(clientFiles, sessionFiles) {
  const out = [];
  const seen = new Set();
  for (const name of [...normalizeFileList(clientFiles), ...normalizeFileList(sessionFiles)]) {
    const key = name.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(name);
  }
  return out.slice(-8);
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

/** True when answers must stay on uploaded file excerpts (not general tutor knowledge). */
export function shouldBindToUploadedDocuments(utterance, activeFiles = []) {
  if (!normalizeFileList(activeFiles).length) return false;
  if (isDocumentScopedQuestion(utterance)) return true;
  return EXPLICIT_DOCUMENT_REF.test(String(utterance || ""));
}

export function resolveStudyMaterial(store, userId, rawList = []) {
  const { names, noteIds, documentIds } = parseStudyRefs(rawList);
  const notes = Object.values(store.lecture_notes || {}).filter((row) => row.user_id === userId);
  const docs = Object.values(store.documents || {}).filter(
    (row) => row.user_id === userId && String(row.extracted_text || "").trim(),
  );

  for (const id of noteIds) {
    const note = notes.find((row) => row.id === id);
    const text = String(note?.excerpt || note?.assistant_text || "").trim();
    if (text) {
      return materialRow("note", note, text);
    }
  }

  for (const id of documentIds) {
    const doc = docs.find((row) => row.id === id);
    if (doc) {
      return materialRow(doc.kind || "pdf", doc, doc.extracted_text);
    }
  }

  if (names.size) {
    const note = notes.find((row) => names.has(String(row.filename || "").toLowerCase()));
    const text = String(note?.excerpt || note?.assistant_text || "").trim();
    if (text) return materialRow("note", note, text);
    const doc = docs.find((row) => names.has(String(row.filename || row.title || "").toLowerCase()));
    if (doc) return materialRow(doc.kind || "pdf", doc, doc.extracted_text);
  }

  return null;
}

function materialRow(kind, row, extractedText) {
  return {
    kind,
    id: row.id,
    title: row.filename || row.title,
    extractedText: String(extractedText || "").trim(),
    page_count: row.page_count ?? null,
    chunkCount: chunkEstimate(extractedText),
  };
}

function chunkEstimate(text) {
  const len = String(text || "").length;
  return len ? Math.max(1, Math.ceil(len / 900)) : 0;
}

export function expandDocumentFollowUp(utterance, material) {
  const text = String(utterance || "").trim();
  if (!material?.title || !/\b(point|paragraph|section|slide|page)\s*\d+|explain\s+(?:the\s+)?(?:second|third|2nd|3rd)|^#\d+\b/i.test(text)) {
    return utterance;
  }
  return `${text}\n\n(Answer only from the attached lecture/file: "${material.title}".)`;
}