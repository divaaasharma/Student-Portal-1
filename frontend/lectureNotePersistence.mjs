/**
 * Lecture notes: full payloads in Postgres; the JSON account store keeps stubs only.
 */

import {
  communityDbEnabled,
  deleteLectureNoteRow,
  getLectureNoteRow,
  listLectureNoteRows,
  saveLectureNoteRow,
} from "./communityDb.mjs";

const STUB_TEXT_CHARS = 20_000;

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

/** @throws {Error & { statusCode?: number }} */
export function assertLectureNoteIdentity(note) {
  const id = String(note?.id || "").trim();
  const userId = String(note?.user_id || "").trim();
  if (!id) {
    throw Object.assign(new Error("Lecture note id is missing."), { statusCode: 500 });
  }
  if (!UUID_RE.test(id)) {
    throw Object.assign(new Error("Lecture note id is invalid."), { statusCode: 500 });
  }
  if (!userId) {
    throw Object.assign(new Error("Lecture note user_id is missing."), { statusCode: 500 });
  }
  return { id, userId };
}

export function lectureUsesExternalStore(note) {
  return note?.storage === "db" || (communityDbEnabled() && !note?.source_text && Boolean(note?.excerpt));
}

export function lectureStubFromNote(note) {
  const excerpt = String(note.excerpt || note.source_text || "").slice(0, STUB_TEXT_CHARS);
  return {
    id: note.id,
    user_id: note.user_id,
    title: note.title,
    source_kind: note.source_kind,
    filename: note.filename,
    created_at: note.created_at,
    library_document_id: note.library_document_id ?? null,
    page_count: note.page_count ?? null,
    excerpt,
    assistant_text: note.assistant_text || "",
    short_summary: note.short_summary || note.notes?.short_summary || "",
    storage: communityDbEnabled() ? "db" : "inline",
  };
}

export async function persistLectureNote(store, note) {
  assertLectureNoteIdentity(note);
  const full = { ...note };
  if (communityDbEnabled()) {
    try {
      await saveLectureNoteRow(full);
    } catch (err) {
      const detail = String(err?.message || "Database error").trim();
      throw Object.assign(
        new Error(
          detail.startsWith("Database")
            ? detail
            : `Lecture notes could not be saved: ${detail}`.slice(0, 280),
        ),
        { statusCode: err?.statusCode || 503, cause: err },
      );
    }
    store.lecture_notes[note.id] = lectureStubFromNote(full);
    return full;
  }
  store.lecture_notes[note.id] = full;
  return full;
}

export async function loadLectureNote(store, userId, noteId) {
  const id = String(noteId || "").trim();
  const uid = String(userId || "").trim();
  if (!id || !uid) return null;

  if (communityDbEnabled()) {
    const row = await getLectureNoteRow(id, uid);
    if (row) {
      store.lecture_notes[id] = lectureStubFromNote(row);
      return row;
    }
  }

  const stub = store.lecture_notes?.[id];
  if (!stub || stub.user_id !== uid) return null;
  if (stub.notes || stub.source_text) return stub;
  if (stub.excerpt) {
    return {
      ...stub,
      source_text: stub.excerpt,
      notes: stub.notes || { title: stub.title, topics: [] },
    };
  }
  return null;
}

export async function listUserLectureNotes(store, userId) {
  const uid = String(userId || "").trim();
  if (!uid) return [];

  if (communityDbEnabled()) {
    const rows = await listLectureNoteRows(uid);
    for (const row of rows) {
      store.lecture_notes[row.id] = lectureStubFromNote(row);
    }
    const inline = Object.values(store.lecture_notes || {}).filter(
      (row) => row.user_id === uid && row.storage !== "db" && (row.notes || row.source_text),
    );
    const byId = new Map(rows.map((row) => [row.id, row]));
    for (const row of inline) {
      if (!byId.has(row.id)) byId.set(row.id, row);
    }
    return [...byId.values()].sort(
      (a, b) => String(b.created_at || "").localeCompare(String(a.created_at || "")),
    );
  }

  return Object.values(store.lecture_notes || {}).filter((row) => row.user_id === uid);
}

export async function removeLectureNote(store, userId, noteId) {
  const id = String(noteId || "").trim();
  if (communityDbEnabled()) {
    await deleteLectureNoteRow(id, userId);
  }
  delete store.lecture_notes?.[id];
}