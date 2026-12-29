/** Rebuild the Milvus index from stored embeddings. Reads the source of truth; never writes it. */
import { communityDbEnabled, portalDbQuery } from "../communityDb.mjs";
import { initStore, readStore } from "../studentStore.mjs";
import { closeVectorIndex, upsertVectors, vectorIndexEnabled } from "../ava/vectorIndex.mjs";

if (!vectorIndexEnabled()) throw new Error("Set MILVUS_ADDRESS first.");
await initStore();
const rows = communityDbEnabled()
  ? (await portalDbQuery("SELECT id,student_id,COALESCE(layer,'personal') AS layer,embedding FROM ava_memories WHERE status='active'")).rows
  : Object.values(readStore().ava_memories || {}).filter((row) => row.status === "active");
const usable = rows.filter((row) => Array.isArray(row.embedding) && row.embedding.length);
for (let i = 0; i < usable.length; i += 500) {
  if (!(await upsertVectors(usable.slice(i, i + 500)))) throw new Error("Milvus upsert failed.");
}
console.log(`indexed ${usable.length} of ${rows.length} active memories`);
await closeVectorIndex();
process.exit(0);