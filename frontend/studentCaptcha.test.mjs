import assert from "node:assert/strict";
import test from "node:test";

import {
  enrichCaptchaConfigPayload,
  resolveTurnstileChallengeOrigin,
  resolveTurnstileChallengePageUrl,
} from "./studentCaptcha.mjs";

test("resolveTurnstileChallengeOrigin prefers TURNSTILE_CHALLENGE_ORIGIN", () => {
  const origin = resolveTurnstileChallengeOrigin({
    upstream: "https://health.dkaitech.com",
    portalOrigin: "https://dkai-student-portal.onrender.com",
    env: { TURNSTILE_CHALLENGE_ORIGIN: "https://allowed.example" },
  });
  assert.equal(origin, "https://allowed.example");
});

test("resolveTurnstileChallengeOrigin defaults to upstream", () => {
  const origin = resolveTurnstileChallengeOrigin({
    upstream: "https://health.dkaitech.com",
    portalOrigin: "https://dkai-student-portal.onrender.com",
    env: {},
  });
  assert.equal(origin, "https://health.dkaitech.com");
});

test("resolveTurnstileChallengePageUrl uses turnstile shell on portal host", () => {
  const url = resolveTurnstileChallengePageUrl(
    "https://dkai-student-portal.onrender.com",
    "https://dkai-student-portal.onrender.com",
  );
  assert.equal(url, "https://dkai-student-portal.onrender.com/auth/turnstile-shell");
});

test("resolveTurnstileChallengePageUrl uses upstream root when challenge host differs", () => {
  const url = resolveTurnstileChallengePageUrl(
    "https://health.dkaitech.com",
    "https://dkai-student-portal.onrender.com",
  );
  assert.equal(url, "https://health.dkaitech.com/");
});

test("enrichCaptchaConfigPayload adds challenge fields", () => {
  const enriched = enrichCaptchaConfigPayload(
    { site_key: "0xABCDEF", after_failures: 5 },
    {
      challengeOrigin: "https://health.dkaitech.com",
      challengePageUrl: "https://health.dkaitech.com/",
    },
  );
  assert.equal(enriched.challenge_origin, "https://health.dkaitech.com");
  assert.equal(enriched.challenge_page_url, "https://health.dkaitech.com/");
  assert.equal(enriched.provider, "cloudflare_turnstile");
});