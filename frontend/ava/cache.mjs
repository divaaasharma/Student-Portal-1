/**
 * Optional Redis cache. Redis is never a source of truth: every call fails open,
 * so an unset REDIS_URL or an outage only costs latency.
 */
import crypto from "crypto";

const PREFIX = "ava:";
let clientPromise;

export function cacheEnabled() {
  return Boolean((process.env.REDIS_URL || "").trim());
}

export const hashKey = (value) => crypto.createHash("sha256").update(String(value)).digest("hex").slice(0, 32);

async function client() {
  if (!cacheEnabled()) return null;
  if (!clientPromise) {
    clientPromise = (async () => {
      const { createClient } = await import("redis");
      const redis = createClient({
        url: process.env.REDIS_URL.trim(),
        disableOfflineQueue: true,
        socket: { connectTimeout: 500, reconnectStrategy: (retries) => Math.min(5000, 200 * (retries + 1)) },
      });
      redis.on("error", () => {});
      // connect() keeps retrying forever when the server is down, so never await it unbounded.
      await Promise.race([redis.connect(), new Promise((resolve) => setTimeout(resolve, 600).unref())]).catch(() => {});
      return redis;
    })().catch(() => null);
  }
  const redis = await clientPromise;
  return redis?.isReady ? redis : null;
}

async function safe(operation, fallback = null) {
  try {
    const redis = await client();
    return redis ? await operation(redis) : fallback;
  } catch {
    return fallback;
  }
}

export async function cacheGet(key) {
  const raw = await safe((redis) => redis.get(PREFIX + key));
  if (!raw) return null;
  try { return JSON.parse(raw); } catch { return null; }
}

export async function cacheSet(key, value, ttlSeconds) {
  await safe((redis) => redis.set(PREFIX + key, JSON.stringify(value), { EX: ttlSeconds }));
}

/** Bumping a scope's version orphans every entry cached under the old one. */
export async function bumpVersion(scope) {
  await safe((redis) => redis.multi().incr(`${PREFIX}ver:${scope}`).expire(`${PREFIX}ver:${scope}`, 86400).exec());
}

export async function cachedByVersion(scope, key, ttlSeconds, loader) {
  const version = await safe(async (redis) => (await redis.get(`${PREFIX}ver:${scope}`)) || "0");
  if (version === null) return loader();
  const fullKey = `${scope}:${version}:${key}`;
  const hit = await cacheGet(fullKey);
  if (hit !== null) return hit;
  const value = await loader();
  await cacheSet(fullKey, value, ttlSeconds);
  return value;
}

export async function closeCache() {
  const redis = await clientPromise;
  clientPromise = undefined;
  if (redis?.isOpen) await redis.disconnect();
}