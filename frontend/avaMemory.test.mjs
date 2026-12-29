import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "ava-memory-"));
process.env.STUDENT_DATA_DIR = dataDir;
delete process.env.DATABASE_URL;
delete process.env.POSTGRES_URL;

const { initStore, readStore } = await import("./studentStore.mjs");
const {
  appendAvaMessage,
  avaHistoryMessages,
  buildAvaContext,
  deleteAvaSession,
  getAvaSession,
  listAvaSessions,
} = await import("./avaMemory.mjs");

await initStore();
const studentId = "student-one";
const sessionId = "session-one";

for (let index = 1; index <= 16; index += 1) {
  await appendAvaMessage(studentId, sessionId, index % 2 ? "user" : "assistant", `turn ${index}`);
}

const context = await buildAvaContext(studentId, sessionId);
assert.equal(context.sessionId, sessionId);
assert.equal(context.recentTurns.length, 12);
assert.equal(context.recentTurns[0].content, "turn 5");
assert.match(context.summary, /turn 1/);
assert.match(context.summary, /turn 4/);

const promptHistory = avaHistoryMessages(context, { excludeLatestUser: false });
assert.equal(promptHistory[0].role, "system");
assert.match(promptHistory[0].content, /Earlier conversation summary/);

await appendAvaMessage(studentId, sessionId, "user", "latest question before assistant reply");
const withPendingUser = await buildAvaContext(studentId, sessionId);
const lastTurn = withPendingUser.recentTurns.at(-1);
assert.equal(lastTurn?.role, "user");
const forLlm = avaHistoryMessages(withPendingUser);
assert.ok(
  !forLlm.some((row) => row.role === "user" && row.content === lastTurn.content),
  "latest user turn must not duplicate in LLM history",
);

const disabled = await buildAvaContext(studentId, sessionId, { preserveMemory: false });
assert.equal(disabled.recentTurns.length, 0);
const messageCount = (readStore().ava_messages[sessionId] || []).length;
assert.equal(messageCount, 17, "disabling recall must not delete messages");

const sessions = await listAvaSessions(studentId);
assert.equal(sessions.length, 1);
assert.equal(sessions[0].messages.length, 17);

const loaded = await getAvaSession(studentId, sessionId);
assert.equal(loaded.messages.length, 17);
assert.equal(await getAvaSession("student-two", sessionId), null);

await assert.rejects(
  () => buildAvaContext("student-two", sessionId),
  /belongs to another account/,
);

assert.equal(await deleteAvaSession(studentId, sessionId), true);
assert.equal((await listAvaSessions(studentId)).length, 0);

fs.rmSync(dataDir, { recursive: true, force: true });
console.log("ava memory tests passed");
