import assert from "node:assert/strict";
import test from "node:test";

import { bridgeUpstreamStudentLogin, parseUpstreamStudentIdentity } from "./studentUpstreamAuth.mjs";
import { signHs256TestToken } from "./studentUpstreamAccessTokenVerify.mjs";
import { initStore, readStore, writeStore } from "./studentStore.mjs";

const ISSUER = "https://upstream.example";
const SECRET = "integration-test-jwt-secret";

async function withVerifierEnv(fn) {
  const prior = {
    UPSTREAM_JWT_SECRET: process.env.UPSTREAM_JWT_SECRET,
    UPSTREAM_JWT_ISSUER: process.env.UPSTREAM_JWT_ISSUER,
  };
  process.env.UPSTREAM_JWT_SECRET = SECRET;
  process.env.UPSTREAM_JWT_ISSUER = ISSUER;
  try {
    await fn();
  } finally {
    for (const [key, value] of Object.entries(prior)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
}

test("bridge succeeds via cookie-only upstream /auth/me without Authorization header", async () => {
  await initStore();
  writeStore({ users: {}, sessions: {} });

  const upstream = "https://upstream.example";
  const email = "ada@college.edu";

  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    const href = String(url);
    if (href.endsWith("/auth/login")) {
      assert.equal(String(init?.headers?.authorization || ""), "");
      return new Response(JSON.stringify({ access_token: "opaque-token-ignored-for-me" }), {
        status: 200,
        headers: {
          "content-type": "application/json",
          "set-cookie": ["dkai_session=authenticated; Path=/; HttpOnly"],
        },
      });
    }
    if (href.endsWith("/auth/me")) {
      assert.equal(String(init?.headers?.authorization || ""), "");
      assert.match(String(init?.headers?.cookie || ""), /dkai_session=authenticated/);
      return new Response(
        JSON.stringify({ user_id: "upstream-77", email, user_type: "student", name: "Ada" }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    }
    return new Response("not found", { status: 404 });
  };

  try {
    const result = await bridgeUpstreamStudentLogin(
      {
        body: { email, password: "mock", timezone_offset_minutes: -330 },
        headers: { "x-client-timezone": "Asia/Kolkata" },
      },
      { upstream, upstreamHost: "upstream.example" },
    );

    assert.equal(result.kind, "success");
    assert.equal(parseUpstreamStudentIdentity(result.loginJson)?.email, email);
    const store = readStore();
    const user = Object.values(store.users).find((row) => row.email === email);
    assert.ok(user);
    assert.equal(user.upstream_user_id, "upstream-77");
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("bridge falls back to verified JWT when /auth/me fails and verifier is configured", async () => {
  await withVerifierEnv(async () => {
    await initStore();
    writeStore({ users: {}, sessions: {} });

    const upstream = "https://upstream.example";
    const email = "jwt@college.edu";
    const token = signHs256TestToken(
      {
        iss: ISSUER,
        sub: "jwt-88",
        email,
        user_type: "student",
        exp: Math.floor(Date.now() / 1000) + 7200,
      },
      SECRET,
    );

    const originalFetch = globalThis.fetch;
    globalThis.fetch = async (url) => {
      const href = String(url);
      if (href.endsWith("/auth/login")) {
        return new Response(JSON.stringify({ access_token: token, token_type: "bearer" }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      if (href.endsWith("/auth/me")) {
        return new Response(JSON.stringify({ detail: "Not authenticated" }), { status: 401 });
      }
      return new Response("not found", { status: 404 });
    };

    try {
      const result = await bridgeUpstreamStudentLogin(
        { body: { email, password: "mock", timezone_offset_minutes: -330 } },
        { upstream, upstreamHost: "upstream.example" },
      );
      assert.equal(result.kind, "success");
      const store = readStore();
      const user = Object.values(store.users).find((row) => row.email === email);
      assert.equal(user?.upstream_user_id, "jwt-88");
    } finally {
      globalThis.fetch = originalFetch;
    }
  });
});

test("bridge rejects when /auth/me fails and JWT verifier is not configured", async () => {
  const priorSecret = process.env.UPSTREAM_JWT_SECRET;
  const priorIssuer = process.env.UPSTREAM_JWT_ISSUER;
  delete process.env.UPSTREAM_JWT_SECRET;
  delete process.env.UPSTREAM_JWT_ISSUER;

  await initStore();
  writeStore({ users: {}, sessions: {} });

  const upstream = "https://upstream.example";
  const email = "fail@college.edu";

  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (url) => {
    const href = String(url);
    if (href.endsWith("/auth/login")) {
      return new Response(JSON.stringify({ access_token: "unverified.jwt.mock" }), {
        status: 200,
        headers: {
          "content-type": "application/json",
          "set-cookie": ["dkai_boot=1; Path=/"],
        },
      });
    }
    if (href.endsWith("/auth/me")) {
      return new Response(JSON.stringify({ detail: "Not authenticated" }), { status: 401 });
    }
    return new Response("not found", { status: 404 });
  };

  try {
    const result = await bridgeUpstreamStudentLogin(
      { body: { email, password: "mock", timezone_offset_minutes: -330 } },
      { upstream, upstreamHost: "upstream.example" },
    );
    assert.equal(result.kind, "proxy");
    assert.equal(result.status, 401);
    assert.equal(result.rejectReason, "upstream_me_denied");
  } finally {
    globalThis.fetch = originalFetch;
    if (priorSecret === undefined) delete process.env.UPSTREAM_JWT_SECRET;
    else process.env.UPSTREAM_JWT_SECRET = priorSecret;
    if (priorIssuer === undefined) delete process.env.UPSTREAM_JWT_ISSUER;
    else process.env.UPSTREAM_JWT_ISSUER = priorIssuer;
  }
});