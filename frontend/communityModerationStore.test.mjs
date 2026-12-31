import assert from "node:assert/strict";
import { moderationMeForUser, recordCommunityReport } from "./communityModerationStore.mjs";

const store = { moderation_reports: [] };
const saved = recordCommunityReport(store, {
  reporterId: "u1",
  channelSlug: "anatomy",
  messageId: "msg-1",
  reason: "spam_scams",
  description: "test",
});
assert.equal(saved.ok, true);

const dup = recordCommunityReport(store, {
  reporterId: "u1",
  channelSlug: "anatomy",
  messageId: "msg-1",
  reason: "other",
});
assert.equal(dup.conflict, true);

const me = moderationMeForUser(store, "u1");
assert.equal(me.reports.length, 1);
assert.equal(me.reports[0].reason, "spam_scams");
assert.equal(me.reports[0].channel_slug, "anatomy");

console.log("communityModerationStore.test.mjs ok");