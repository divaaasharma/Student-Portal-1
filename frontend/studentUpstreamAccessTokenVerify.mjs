/**
 * Cryptographic verification for upstream access tokens (optional fallback).
 * Never decode JWT payloads for identity without a verified signature.
 */
import crypto from "node:crypto";

const ALLOWED_ALGORITHMS = new Set(["HS256", "RS256"]);

function base64UrlDecode(segment) {
  const normalized = String(segment).replace(/-/g, "+").replace(/_/g, "/");
  const padded = normalized + "=".repeat((4 - (normalized.length % 4)) % 4);
  return Buffer.from(padded, "base64");
}

function parseJsonSegment(segment) {
  try {
    const text = base64UrlDecode(segment).toString("utf8");
    const value = JSON.parse(text);
    return value && typeof value === "object" ? value : null;
  } catch {
    return null;
  }
}

function timingSafeEqualString(a, b) {
  const left = Buffer.from(String(a));
  const right = Buffer.from(String(b));
  if (left.length !== right.length) return false;
  return crypto.timingSafeEqual(left, right);
}

export function isUpstreamJwtVerifierConfigured() {
  return readUpstreamJwtVerifierConfig().configured;
}

export function readUpstreamJwtVerifierConfig(env = process.env) {
  const secret =
    String(env.UPSTREAM_JWT_SECRET || "").trim() || String(env.SECRET_KEY || "").trim();
  const publicKeyPem = String(env.UPSTREAM_JWT_PUBLIC_KEY || "").trim();
  const issuer =
    String(env.UPSTREAM_JWT_ISSUER || "").trim() ||
    String(env.API_UPSTREAM || "https://health.dkaitech.com").replace(/\/$/, "");
  const audienceRaw = String(process.env.UPSTREAM_JWT_AUDIENCE || "").trim();
  const audience = audienceRaw
    ? audienceRaw
        .split(",")
        .map((entry) => entry.trim())
        .filter(Boolean)
    : [];

  const configured = Boolean(secret || publicKeyPem) && Boolean(issuer);
  return { secret, publicKeyPem, issuer, audience, configured };
}

/**
 * @returns {Promise<
 *   | { status: "skipped" }
 *   | { status: "verified", claims: object, algorithm: string }
 *   | { status: "failed", reason: string }
 * >}
 */
export async function verifyUpstreamAccessToken(accessToken, loginEmail) {
  const token = String(accessToken || "").trim();
  if (!token) return { status: "skipped" };

  const config = readUpstreamJwtVerifierConfig();
  if (!config.configured) return { status: "skipped" };

  const parts = token.split(".");
  if (parts.length !== 3) return { status: "failed", reason: "malformed_token" };

  const header = parseJsonSegment(parts[0]);
  const claims = parseJsonSegment(parts[1]);
  if (!header || !claims) return { status: "failed", reason: "malformed_token" };

  const algorithm = String(header.alg || "").trim();
  if (!algorithm || algorithm.toLowerCase() === "none") {
    return { status: "failed", reason: "insecure_algorithm" };
  }
  if (!ALLOWED_ALGORITHMS.has(algorithm)) {
    return { status: "failed", reason: "unsupported_algorithm" };
  }

  const signingInput = `${parts[0]}.${parts[1]}`;
  const signature = parts[2];

  if (algorithm === "HS256") {
    if (!config.secret) return { status: "failed", reason: "verifier_mismatch" };
    const expected = crypto.createHmac("sha256", config.secret).update(signingInput).digest("base64url");
    if (!timingSafeEqualString(expected, signature)) {
      return { status: "failed", reason: "invalid_signature" };
    }
  } else if (algorithm === "RS256") {
    if (!config.publicKeyPem) return { status: "failed", reason: "verifier_mismatch" };
    try {
      const ok = crypto
        .createVerify("RSA-SHA256")
        .update(signingInput)
        .verify(config.publicKeyPem, base64UrlDecode(signature));
      if (!ok) return { status: "failed", reason: "invalid_signature" };
    } catch {
      return { status: "failed", reason: "invalid_signature" };
    }
  }

  const now = Math.floor(Date.now() / 1000);
  if (claims.exp !== undefined && Number(claims.exp) <= now) {
    return { status: "failed", reason: "expired" };
  }
  if (claims.nbf !== undefined && Number(claims.nbf) > now) {
    return { status: "failed", reason: "not_yet_valid" };
  }

  const tokenIssuer = String(claims.iss || "").trim();
  if (tokenIssuer && tokenIssuer !== config.issuer) {
    return { status: "failed", reason: "issuer_mismatch" };
  }

  if (config.audience.length) {
    const tokenAudience = claims.aud;
    const audiences = Array.isArray(tokenAudience)
      ? tokenAudience.map((entry) => String(entry).trim())
      : tokenAudience
        ? [String(tokenAudience).trim()]
        : [];
    const allowed = config.audience.some((expected) => audiences.includes(expected));
    if (!allowed) return { status: "failed", reason: "audience_mismatch" };
  }

  const emailClaim =
    claims.email || claims.preferred_username || (String(claims.username || "").includes("@") ? claims.username : "");
  const subject = claims.sub || claims.user_id || claims.id;
  if (!subject || !emailClaim) return { status: "failed", reason: "claims_missing_identity" };
  const claimEmail = String(emailClaim).trim().toLowerCase();
  const login = String(loginEmail || "").trim().toLowerCase();
  if (!login || claimEmail !== login) return { status: "failed", reason: "email_mismatch" };

  return { status: "verified", claims, algorithm };
}

/** Test helper: build a signed HS256 JWT without logging secrets. */
export function signHs256TestToken(payload, secret) {
  const header = Buffer.from(JSON.stringify({ alg: "HS256", typ: "JWT" })).toString("base64url");
  const body = Buffer.from(JSON.stringify(payload)).toString("base64url");
  const signature = crypto
    .createHmac("sha256", secret)
    .update(`${header}.${body}`)
    .digest("base64url");
  return `${header}.${body}.${signature}`;
}