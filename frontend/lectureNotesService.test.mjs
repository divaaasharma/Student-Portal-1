import assert from "node:assert/strict";
import {
  buildLectureNoteFromUpload,
  enrichNotes,
  lectureStudyBrief,
  lectureUploadKind,
  serializeLectureNote,
  structureTopics,
} from "./lectureNotesService.mjs";

const longSource =
  "Today we cover type 2 diabetes mellitus, insulin resistance, and first-line lifestyle management for medical students. ".repeat(
    4,
  );

assert.equal(lectureUploadKind("lecture.mp3"), "audio");
assert.equal(lectureUploadKind("clip.m4a", "audio/mp4"), "audio");
assert.equal(lectureUploadKind("class.mp4", "video/mp4"), "video");
assert.equal(lectureUploadKind("notes.pdf", "application/pdf"), "pdf");
assert.equal(lectureUploadKind("notes.txt", "text/plain"), "txt");
assert.equal(lectureUploadKind("notes.docx", "application/vnd.openxmlformats-officedocument.wordprocessingml.document"), "docx");
assert.equal(lectureUploadKind("image.png"), null);

const structured = await structureTopics(longSource, "Diabetes lecture");
assert.ok(Array.isArray(structured.topics) && structured.topics.length > 0);
assert.ok(structured.title.length > 0);

const enriched = await enrichNotes(longSource, structured);
assert.ok(enriched.short_summary.length >= 80, "summary from LLM or transcript fallback");
assert.ok(Array.isArray(enriched.key_takeaways));
assert.ok(Array.isArray(enriched.practice_questions) && enriched.practice_questions.length > 0);
assert.equal(typeof enriched.detailed_notes, "object");

const built = await buildLectureNoteFromUpload({
  data: Buffer.from(longSource, "utf8"),
  filename: "diabetes-lecture.txt",
  contentType: "text/plain",
});
assert.equal(built.source_kind, "txt");
assert.ok(built.source_text.length >= 80);
assert.ok(built.notes?.topics?.length);
assert.ok(built.short_summary);
assert.ok(built.assistant_text === lectureStudyBrief(built));

const serialized = serializeLectureNote(
  {
    id: "11111111-2222-4333-8444-555555555555",
    title: built.title,
    source_kind: built.source_kind,
    filename: built.filename,
    created_at: new Date().toISOString(),
    source_text: built.source_text,
    ...built,
  },
  { includeText: true },
);
assert.equal(serialized.transcription, built.source_text);
assert.equal(serialized.source_text, built.source_text);

await assert.rejects(
  () => buildLectureNoteFromUpload({ data: Buffer.from("short"), filename: "tiny.txt", contentType: "text/plain" }),
  (err) => err.statusCode === 422,
);

await assert.rejects(
  () => buildLectureNoteFromUpload({ data: Buffer.from(""), filename: "empty.txt", contentType: "text/plain" }),
  (err) => err.statusCode === 400,
);

await assert.rejects(
  () =>
    buildLectureNoteFromUpload({
      data: Buffer.from("x".repeat(200)),
      filename: "slide.docx",
      contentType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    }),
  (err) => err.statusCode === 400 && /docx/i.test(err.message),
);

console.log("lectureNotesService.test.mjs ok");