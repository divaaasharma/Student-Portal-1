/**
 * Safe upstream auth bridge diagnostics (server logs only).
 * Never log passwords, tokens, cookies, or raw email addresses.
 */

function prefix(stage) {
  return `[student-auth-bridge] ${stage}`;
}

export function logBridgeStage(stage, details = {}) {
  const safe = {};
  for (const [key, value] of Object.entries(details)) {
    if (value === undefined || value === null) continue;
    if (typeof value === "number" || typeof value === "boolean") {
      safe[key] = value;
    } else if (typeof value === "string") {
      const text = value.trim();
      if (!text || text.includes("@")) continue;
      safe[key] = text.length > 120 ? `${text.slice(0, 120)}…` : text;
    }
  }
  const payload = Object.keys(safe).length ? ` ${JSON.stringify(safe)}` : "";
  console.info(`${prefix(stage)}${payload}`);
}

export function logBridgeReject(reason, details = {}) {
  logBridgeStage("reject", { reason, ...details });
}