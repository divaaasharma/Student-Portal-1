import assert from "node:assert/strict";
import test from "node:test";
import {
  buildUpstreamLoginBody,
  cookieHeaderFromSetCookies,
  flattenUpstreamIdentityBody,
  identityMatchesLoginEmail,
  normalizeLoginEmail,
  parseUpstreamStudentIdentity,
  resolveBridgedStudentIdentity,
  rewriteUpstreamSetCookies,
} from "./studentUpstreamAuth.mjs";
import { initStore, readStore, resolveStudentForUpstreamIdentity } from "./studentStore.mjs";

test("normalizeLoginEmail lowercases and trims", () => {
  assert.equal(normalizeLoginEmail("  Ada@College.edu "), "ada@college.edu");
});

test("cookieHeaderFromSetCookies keeps name=value pairs only", () => {
  const header = cookieHeaderFromSetCookies([
    "session=abc; Path=/; HttpOnly",
    "boot=1; Secure; SameSite=None; Domain=.example.com",
  ]);
  assert.equal(header, "session=abc; boot=1");
});

test("rewriteUpstreamSetCookies strips Domain and normalizes SameSite", () => {
  const [line] = rewriteUpstreamSetCookies(["sid=1; Domain=.dkaitech.com; SameSite=None; Path=/"]);
  assert.match(line, /sid=1/);
  assert.doesNotMatch(line, /Domain=/i);
  assert.match(line, /SameSite=Lax/i);
});

test("parseUpstreamStudentIdentity reads nested user payloads", () => {
  assert.deepEqual(
    parseUpstreamStudentIdentity({
      user: { user_id: "u-nested", email: "nested@college.edu", user_type: "student" },
    }),
    {
      user_id: "u-nested",
      email: "nested@college.edu",
      user_type: "student",
      profile_id: "",
      name: "",
      institution: "",
      course_year: "",
    },
  );
  assert.deepEqual(flattenUpstreamIdentityBody({ user: { user_id: "x" } })?.user_id, "x");
});

test("parseUpstreamStudentIdentity requires user_id and email", () => {
  assert.equal(parseUpstreamStudentIdentity(null), null);
  assert.deepEqual(parseUpstreamStudentIdentity({ user_id: "u1", email: "a@b.co", user_type: "student" }), {
    user_id: "u1",
    email: "a@b.co",
    user_type: "student",
    profile_id: "",
    name: "",
    institution: "",
    course_year: "",
  });
});

test("resolveBridgedStudentIdentity falls back to login JSON when auth/me is empty", () => {
  const loginEmail = "ada@college.edu";
  const loginJson = {
    user_id: "up-1",
    email: "ada@college.edu",
    user_type: "student",
    access_token: "secret-token-not-logged",
  };
  const resolved = resolveBridgedStudentIdentity({
    loginEmail,
    loginOk: true,
    loginJson,
    meOk: false,
    meJson: { detail: "Not authenticated" },
  });
  assert.equal(resolved.source, "login_body");
  assert.equal(resolved.identity?.user_id, "up-1");
});

test("buildUpstreamLoginBody normalizes email and supplies timezone offset", () => {
  const body = buildUpstreamLoginBody({
    body: { email: " Ada@College.edu ", password: "x", timezone_offset_minutes: -330 },
  });
  assert.equal(body.email, "ada@college.edu");
  assert.equal(body.timezone_offset_minutes, -330);
});

test("identityMatchesLoginEmail compares normalized addresses", () => {
  assert.equal(
    identityMatchesLoginEmail({ email: "Ada@College.edu" }, "ada@college.edu"),
    true,
  );
  assert.equal(identityMatchesLoginEmail({ email: "other@school.edu" }, "ada@college.edu"), false);
});

test("resolveStudentForUpstreamIdentity links and provisions local rows", async () => {
  await initStore();
  const store = readStore();
  store.users = {
    "ada@college.edu": {
      user_id: "local-1",
      profile_id: "prof-1",
      email: "ada@college.edu",
      password_hash: "hash",
      full_name: "Ada",
      institution: "AIIMS",
      course_year: "Y2",
      interests: [],
    },
  };
  const linked = resolveStudentForUpstreamIdentity({
    user_id: "upstream-9",
    email: "ada@college.edu",
    name: "Ada Lovelace",
    user_type: "student",
  });
  assert.equal(linked.user_id, "local-1");
  assert.equal(linked.upstream_user_id, "upstream-9");

  const fresh = resolveStudentForUpstreamIdentity({
    user_id: "upstream-new",
    email: "new@college.edu",
    name: "New Student",
    user_type: "student",
  });
  assert.equal(fresh.email, "new@college.edu");
  assert.equal(fresh.auth_source, "upstream");
  assert.equal(fresh.upstream_user_id, "upstream-new");
});
