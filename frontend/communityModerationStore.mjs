import crypto from "crypto";

/** Mirrors frontend/src/api/communityModeration.ts reportReasons keys. */
export const REPORT_REASONS = new Set([
  "abusive_language",
  "bullying_harassment",
  "hate_discrimination",
  "sexual_harassment",
  "threatening_behavior",
  "spam_scams",
  "inappropriate_media",
  "patient_privacy",
  "uncomfortable",
  "other",
]);

export function ensureModeration(store) {
  if (!Array.isArray(store.moderation_reports)) store.moderation_reports = [];
  return store;
}

/**
 * @returns {{ ok: true, report: object } | { conflict: true }}
 */
export function recordCommunityReport(store, payload) {
  ensureModeration(store);
  const reporterId = String(payload.reporterId || "").trim();
  const channelSlug = String(payload.channelSlug || "").trim();
  const messageId = String(payload.messageId || "").trim();
  const reason = String(payload.reason || "").trim();
  const description = payload.description ? String(payload.description).trim() : "";

  if (!reporterId || !channelSlug || !messageId || !REPORT_REASONS.has(reason)) {
    return { invalid: true };
  }

  const duplicate = store.moderation_reports.find(
    (row) => row.reporter_id === reporterId && row.message_id === messageId,
  );
  if (duplicate) return { conflict: true };

  const caseId = crypto.randomUUID();
  const report = {
    id: crypto.randomUUID(),
    case_id: caseId,
    reporter_id: reporterId,
    channel_slug: channelSlug,
    message_id: messageId,
    reason,
    description: description || null,
    created_at: new Date().toISOString(),
    status: "submitted",
    resolution: null,
  };
  store.moderation_reports.push(report);
  return { ok: true, report };
}

export function moderationMeForUser(store, userId) {
  ensureModeration(store);
  const id = String(userId || "").trim();
  const reports = store.moderation_reports
    .filter((row) => row.reporter_id === id)
    .sort((a, b) => String(b.created_at || "").localeCompare(String(a.created_at || "")))
    .slice(0, 100)
    .map((row) => ({
      id: row.id,
      case_id: row.case_id,
      channel_slug: row.channel_slug,
      reason: row.reason,
      created_at: row.created_at,
      status: row.status || "submitted",
      resolution: row.resolution ?? null,
    }));

  return {
    reports,
    violations: [],
    restrictions: [],
    active_points: 0,
  };
}