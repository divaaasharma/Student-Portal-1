import assert from "node:assert/strict";
import test from "node:test";

import {
  readUpstreamJwtVerifierConfig,
  signHs256TestToken,
  verifyUpstreamAccessToken,
} from "./studentUpstreamAccessTokenVerify.mjs";

const ISSUER = "https://upstream.example";
const SECRET = "unit-test-secret-do-not-use-in-prod";

async function withVerifierEnv(fn) {
  const prior = {
    UPSTREAM_JWT_SECRET: process.env.UPSTREAM_JWT_SECRET,
    UPSTREAM_JWT_ISSUER: process.env.UPSTREAM_JWT_ISSUER,
    UPSTREAM_JWT_AUDIENCE: process.env.UPSTREAM_JWT_AUDIENCE,
    UPSTREAM_JWT_PUBLIC_KEY: process.env.UPSTREAM_JWT_PUBLIC_KEY,
  };
  process.env.UPSTREAM_JWT_SECRET = SECRET;
  process.env.UPSTREAM_JWT_ISSUER = ISSUER;
  delete process.env.UPSTREAM_JWT_AUDIENCE;
  delete process.env.UPSTREAM_JWT_PUBLIC_KEY;
  try {
    await fn();
  } finally {
    for (const [key, value] of Object.entries(prior)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
}

test("readUpstreamJwtVerifierConfig requires issuer and secret or public key", () => {
  withVerifierEnv(() => {
    assert.equal(readUpstreamJwtVerifierConfig().configured, true);
  });
});

test("readUpstreamJwtVerifierConfig falls back to SECRET_KEY and API_UPSTREAM", () => {
  const prior = { SECRET_KEY: process.env.SECRET_KEY, UPSTREAM_JWT_SECRET: process.env.UPSTREAM_JWT_SECRET };
  delete process.env.UPSTREAM_JWT_SECRET;
  process.env.SECRET_KEY = "platform-shared-secret";
  process.env.API_UPSTREAM = "https://health.dkaitech.com";
  try {
    const config = readUpstreamJwtVerifierConfig();
    assert.equal(config.configured, true);
    assert.equal(config.secret, "platform-shared-secret");
    assert.equal(config.issuer, "https://health.dkaitech.com");
  } finally {
    if (prior.SECRET_KEY === undefined) delete process.env.SECRET_KEY;
    else process.env.SECRET_KEY = prior.SECRET_KEY;
    if (prior.UPSTREAM_JWT_SECRET === undefined) delete process.env.UPSTREAM_JWT_SECRET;
    else process.env.UPSTREAM_JWT_SECRET = prior.UPSTREAM_JWT_SECRET;
  }
});

test("verifyUpstreamAccessToken accepts a valid HS256 token", async () => {
  await withVerifierEnv(async () => {
    const token = signHs256TestToken(
      {
        iss: ISSUER,
        sub: "student-1",
        email: "ada@college.edu",
        user_type: "student",
        exp: Math.floor(Date.now() / 1000) + 3600,
      },
      SECRET,
    );
    const result = await verifyUpstreamAccessToken(token, "ada@college.edu");
    assert.equal(result.status, "verified");
    assert.equal(result.claims.sub, "student-1");
  });
});

test("verifyUpstreamAccessToken rejects invalid signatures", async () => {
  await withVerifierEnv(async () => {
    const token = signHs256TestToken(
      {
        iss: ISSUER,
        sub: "student-1",
        email: "ada@college.edu",
        exp: Math.floor(Date.now() / 1000) + 3600,
      },
      "different-secret",
    );
    const result = await verifyUpstreamAccessToken(token, "ada@college.edu");
    assert.equal(result.status, "failed");
    assert.equal(result.reason, "invalid_signature");
  });
});

test("verifyUpstreamAccessToken rejects expired tokens", async () => {
  await withVerifierEnv(async () => {
    const token = signHs256TestToken(
      {
        iss: ISSUER,
        sub: "student-1",
        email: "ada@college.edu",
        exp: Math.floor(Date.now() / 1000) - 10,
      },
      SECRET,
    );
    const result = await verifyUpstreamAccessToken(token, "ada@college.edu");
    assert.equal(result.status, "failed");
    assert.equal(result.reason, "expired");
  });
});

test("verifyUpstreamAccessToken rejects issuer mismatches", async () => {
  await withVerifierEnv(async () => {
    const token = signHs256TestToken(
      {
        iss: "https://evil.example",
        sub: "student-1",
        email: "ada@college.edu",
        exp: Math.floor(Date.now() / 1000) + 3600,
      },
      SECRET,
    );
    const result = await verifyUpstreamAccessToken(token, "ada@college.edu");
    assert.equal(result.status, "failed");
    assert.equal(result.reason, "issuer_mismatch");
  });
});

test("verifyUpstreamAccessToken rejects alg none tokens", async () => {
  await withVerifierEnv(async () => {
    const header = Buffer.from(JSON.stringify({ alg: "none", typ: "JWT" })).toString("base64url");
    const body = Buffer.from(
      JSON.stringify({ iss: ISSUER, sub: "x", email: "ada@college.edu" }),
    ).toString("base64url");
    const token = `${header}.${body}.`;
    const result = await verifyUpstreamAccessToken(token, "ada@college.edu");
    assert.equal(result.status, "failed");
    assert.equal(result.reason, "insecure_algorithm");
  });
});

test("verifyUpstreamAccessToken enforces audience when configured", async () => {
  await withVerifierEnv(async () => {
    process.env.UPSTREAM_JWT_AUDIENCE = "dkai-student-portal";
    const token = signHs256TestToken(
      {
        iss: ISSUER,
        aud: "other-audience",
        sub: "student-1",
        email: "ada@college.edu",
        exp: Math.floor(Date.now() / 1000) + 3600,
      },
      SECRET,
    );
    const result = await verifyUpstreamAccessToken(token, "ada@college.edu");
    assert.equal(result.status, "failed");
    assert.equal(result.reason, "audience_mismatch");
  });
});