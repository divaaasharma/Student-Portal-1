import assert from "node:assert/strict";
import { saveLectureNoteRow } from "./communityDb.mjs";
import {
  assertLectureNoteIdentity,
  lectureStubFromNote,
  loadLectureNote,
  persistLectureNote,
} from "./lectureNotePersistence.mjs";

const noteId = "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee";
const store = { lecture_notes: {} };
const note = {
  id: noteId,
  user_id: "user-1",
  title: "Cardiology intro",
  source_kind: "audio",
  filename: "lecture.mp3",
  created_at: new Date().toISOString(),
  source_text: "The heart has four chambers. ".repeat(20),
  excerpt: "The heart has four chambers.",
  assistant_text: "Ready.",
  notes: { title: "Cardiology intro", topics: [] },
  short_summary: "Heart anatomy overview.",
};

assert.deepEqual(assertLectureNoteIdentity(note), { id: noteId, userId: "user-1" });

assert.throws(() => assertLectureNoteIdentity({ ...note, id: "" }), /id is missing/);
assert.throws(() => assertLectureNoteIdentity({ ...note, user_id: "" }), /user_id is missing/);
assert.throws(() => assertLectureNoteIdentity({ ...note, id: "not-a-uuid" }), /id is invalid/);

await assert.rejects(async () => saveLectureNoteRow({}), /missing id or user_id/);
await assert.rejects(async () => saveLectureNoteRow({ id: noteId, user_id: "user-1" }), (err) => {
  return err.statusCode === 503 || /Database/i.test(err.message);
});

await persistLectureNote(store, note);
assert.equal(store.lecture_notes[note.id].source_text, note.source_text, "file mode keeps full note inline");

const stub = lectureStubFromNote(note);
assert.equal(stub.storage, "inline");
assert.ok(stub.excerpt.length > 0);
assert.equal(stub.id, noteId);
assert.equal(stub.user_id, "user-1");

const loaded = await loadLectureNote(store, "user-1", note.id);
assert.equal(loaded?.title, note.title);
assert.equal(loaded?.source_text, note.source_text);

const missing = await loadLectureNote(store, "user-2", note.id);
assert.equal(missing, null);

await assert.rejects(async () => persistLectureNote(store, { ...note, id: "bad-id" }), /invalid/);

console.log("lectureNotePersistence.test.mjs ok");