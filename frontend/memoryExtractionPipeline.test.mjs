/**
 * Ensures pattern-based memory saving works when LLM auto-extraction is off
 * (matches maybeExtractAvaMemory / backfillAvaMemoriesFromHistory in studentApiRoutes).
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "ava-pipeline-"));
process.env.STUDENT_DATA_DIR = dataDir;
delete process.env.DATABASE_URL;
delete process.env.POSTGRES_URL;
delete process.env.OPENAI_API_KEY;
delete process.env.LLM_API_KEY;
delete process.env.AVA_AUTO_MEMORY_EXTRACTION;

const { initStore, readStore, writeStore } = await import("./studentStore.mjs");
const { appendAvaMessage, listAvaSessions } = await import("./avaMemory.mjs");
const {
  automaticExtractionEnabled,
  extractAutomaticMemory,
  listAvaMemories,
  saveAvaMemory,
} = await import("./avaLongTermMemory.mjs");

await initStore();

const studentId = "pipeline-student";
const sessionId = "pipeline-session";

function userWithMemory(enabled = true, autoExtract = false) {
  return {
    user_id: studentId,
    ava_memory: { enabled, activity_enabled: true, auto_extract: autoExtract },
  };
}

async function maybeExtractLikeRoutes(user, message, activeFiles = [], sourceMessageId = null) {
  if (user.ava_memory?.enabled === false || activeFiles?.length) return;
  const llmExtract = automaticExtractionEnabled(user.ava_memory || {});
  const candidates = llmExtract
    ? extractAutomaticMemory(message)
    : extractAutomaticMemory(message);
  for (const candidate of candidates) {
    await saveAvaMemory(user.user_id, { ...candidate, source_message_id: sourceMessageId });
  }
}

async function backfillLikeRoutes(user) {
  if (user.ava_memory?.enabled === false) return;
  if ((await listAvaMemories(user.user_id)).length) return;
  const sessions = await listAvaSessions(user.user_id, 50);
  for (const session of sessions) {
    for (const turn of session.messages || []) {
      if (turn.role !== "user") continue;
      const candidates = extractAutomaticMemory(turn.content, {
        fromDocument: Boolean(turn.metadata?.active_files?.length),
      });
      for (const candidate of candidates) {
        await saveAvaMemory(user.user_id, {
          ...candidate,
          source: "conversation_history",
          source_message_id: turn.id,
        });
      }
    }
  }
}

assert.equal(automaticExtractionEnabled({ auto_extract: true }), false, "LLM gate must stay off without env");

const user = userWithMemory();
await maybeExtractLikeRoutes(user, "My target exam is NEET-PG.", null, "msg-1");
let memories = await listAvaMemories(studentId);
assert.equal(memories.length, 1, "pattern extract should save one goal");
assert.equal(memories[0].content.value, "NEET-PG");

const backfillStudentId = "pipeline-backfill";
const backfillUser = {
  user_id: backfillStudentId,
  ava_memory: { enabled: true, activity_enabled: true, auto_extract: false },
};
await appendAvaMessage(backfillStudentId, "backfill-session", "user", "I prefer concise explanations with clinical examples.");
await backfillLikeRoutes(backfillUser);
memories = await listAvaMemories(backfillStudentId);
assert.equal(memories.length, 1, "backfill should add preference from chat history without LLM auto-extract");
assert.match(memories[0].content.value, /concise/i);

const disabled = userWithMemory(false);
await maybeExtractLikeRoutes(disabled, "My target exam is USMLE Step 2.");
assert.equal((await listAvaMemories(studentId)).length, 1, "enabled=false must not add memories");

fs.rmSync(dataDir, { recursive: true, force: true });
console.log("memory extraction pipeline tests passed");