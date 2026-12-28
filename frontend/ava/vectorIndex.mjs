/**
 * Optional Milvus index. It is a derived copy of the embeddings already stored
 * in Postgres/JSON, so it can be dropped and rebuilt (scripts/ava-backfill-milvus.mjs).
 */
let clientPromise;
const ready = new Map();

export function vectorIndexEnabled() {
  return Boolean((process.env.MILVUS_ADDRESS || "").trim());
}

const collectionName = () => (process.env.MILVUS_COLLECTION || "ava_memory_vectors").trim();
const quote = (value) => JSON.stringify(String(value));

function check(response) {
  const status = response?.status || response;
  if (status?.error_code && status.error_code !== "Success") throw new Error(status.reason || status.error_code);
  return response;
}

async function client() {
  if (!clientPromise) {
    clientPromise = (async () => {
      const { MilvusClient } = await import("@zilliz/milvus2-sdk-node");
      const milvus = new MilvusClient({
        address: process.env.MILVUS_ADDRESS.trim(),
        token: process.env.MILVUS_TOKEN || undefined,
        timeout: Number(process.env.MILVUS_TIMEOUT_MS) || 1500,
      });
      await milvus.connectPromise;
      return milvus;
    })();
    clientPromise.catch(() => { clientPromise = undefined; });
  }
  return clientPromise;
}

async function ensureCollection(milvus, dim) {
  const name = collectionName();
  if (!ready.has(name)) {
    ready.set(name, (async () => {
      const exists = check(await milvus.hasCollection({ collection_name: name }));
      if (!exists.value) {
        check(await milvus.createCollection({
          collection_name: name,
          fields: [
            { name: "id", data_type: "VarChar", is_primary_key: true, max_length: 64 },
            { name: "student_id", data_type: "VarChar", max_length: 128 },
            { name: "layer", data_type: "VarChar", max_length: 32 },
            { name: "vector", data_type: "FloatVector", dim },
          ],
          index_params: [{ field_name: "vector", index_type: "AUTOINDEX", metric_type: "COSINE" }],
        }));
      }
      check(await milvus.loadCollection({ collection_name: name }));
    })());
    ready.get(name).catch(() => ready.delete(name));
  }
  await ready.get(name);
  return name;
}

async function safe(label, operation, fallback) {
  if (!vectorIndexEnabled()) return fallback;
  try {
    return await operation(await client());
  } catch (err) {
    console.error(`ava milvus ${label} failed`, err.message);
    return fallback;
  }
}

export async function upsertVectors(rows) {
  const data = rows.filter((row) => Array.isArray(row.embedding) && row.embedding.length)
    .map((row) => ({ id: row.id, student_id: String(row.student_id), layer: row.layer, vector: row.embedding }));
  if (!data.length) return false;
  return safe("upsert", async (milvus) => {
    const name = await ensureCollection(milvus, data[0].vector.length);
    check(await milvus.upsert({ collection_name: name, data }));
    return true;
  }, false);
}

export async function deleteVectors(ids) {
  if (!ids.length) return false;
  return safe("delete", async (milvus) => {
    const name = collectionName();
    if (!check(await milvus.hasCollection({ collection_name: name })).value) return false;
    check(await milvus.delete({ collection_name: name, filter: `id in [${ids.map(quote).join(",")}]` }));
    return true;
  }, false);
}

/** Returns Map(id -> cosine similarity), or null so the caller scores in-process. */
export async function searchVectors(studentId, vector, layers, limit = 30) {
  if (!vector?.length || !layers.length) return null;
  return safe("search", async (milvus) => {
    const name = await ensureCollection(milvus, vector.length);
    const result = check(await milvus.search({
      collection_name: name,
      data: [vector],
      limit,
      filter: `student_id == ${quote(studentId)} && layer in [${layers.map(quote).join(",")}]`,
      output_fields: ["id"],
      consistency_level: "Bounded",
    }));
    return new Map(result.results.map((hit) => [hit.id, hit.score]));
  }, null);
}

export async function closeVectorIndex() {
  if (!clientPromise) return;
  const milvus = await clientPromise.catch(() => null);
  clientPromise = undefined;
  ready.clear();
  await milvus?.closeConnection();
}