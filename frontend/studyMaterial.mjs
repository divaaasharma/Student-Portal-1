/** Resolve lecture notes / analyser documents for a student (AVA + voice). */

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

export function activeStudyRefsFromTurns(recentTurns = [], activeFiles = []) {
  const refs = [...activeFiles];
  for (const turn of [...recentTurns].reverse()) {
    const meta = turn.metadata || {};
    if (meta.active_note_id) refs.push(`note:${meta.active_note_id}`);
    if (meta.active_document_id) refs.push(`doc:${meta.active_document_id}`);
    if (Array.isArray(meta.active_files)) refs.push(...meta.active_files);
    if (refs.length) break;
  }
  return [...new Set(refs.map((r) => String(r).trim()).filter(Boolean))];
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
      return {
        kind: "note",
        id: note.id,
        title: note.filename || note.title,
        extractedText: text,
        chunkCount: chunkEstimate(text),
      };
    }
  }

  for (const id of documentIds) {
    const doc = docs.find((row) => row.id === id);
    if (doc) {
      return {
        kind: doc.kind || "pdf",
        id: doc.id,
        title: doc.filename || doc.title,
        extractedText: doc.extracted_text,
        chunkCount: chunkEstimate(doc.extracted_text),
      };
    }
  }

  if (names.size) {
    const note = notes.find((row) => names.has(String(row.filename || "").toLowerCase()));
    const text = String(note?.excerpt || note?.assistant_text || "").trim();
    if (text) {
      return {
        kind: "note",
        id: note.id,
        title: note.filename,
        extractedText: text,
        chunkCount: chunkEstimate(text),
      };
    }
    const doc = docs.find((row) => names.has(String(row.filename || row.title || "").toLowerCase()));
    if (doc) {
      return {
        kind: doc.kind || "pdf",
        id: doc.id,
        title: doc.filename || doc.title,
        extractedText: doc.extracted_text,
        chunkCount: chunkEstimate(doc.extracted_text),
      };
    }
  }

  const latestDoc = docs.sort((a, b) => String(b.created_at || "").localeCompare(String(a.created_at || "")))[0];
  if (latestDoc) {
    return {
      kind: latestDoc.kind || "pdf",
      id: latestDoc.id,
      title: latestDoc.filename || latestDoc.title,
      extractedText: latestDoc.extracted_text,
      chunkCount: chunkEstimate(latestDoc.extracted_text),
    };
  }
  return null;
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