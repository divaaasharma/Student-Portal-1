/**
 * Bridge upstream DKAI Health platform login to local sp_session cookies.
 * Never mints a session from HTTP status alone ΓÇö confirms identity via /auth/me.
 */
import { loginPayload, resolveStudentForUpstreamIdentity } from "./studentStore.mjs";
import { verifyUpstreamAccessToken } from "./studentUpstreamAccessTokenVerify.mjs";
import { logBridgeReject, logBridgeStage } from "./studentUpstreamAuthLog.mjs";

export function normalizeLoginEmail(email) {
  return String(email || "").trim().toLowerCase();
}

export function cookieHeaderFromSetCookies(setCookies) {
  const pairs = [];
  for (const line of setCookies || []) {
    const part = String(line).split(";")[0].trim();
    if (part) pairs.push(part);
  }
  return pairs.join("; ");
}

/** Drop bootstrap / anonymous cookies that break upstream /auth/me. */
export function filterUpstreamMeCookies(setCookies) {
  const input = setCookies || [];
  if (!input.length) return input;
  const kept = [];
  for (const line of input) {
    const name = String(line).split(";")[0].split("=")[0].trim().toLowerCase();
    if (name === "dkai_boot") continue;
    if (name === "dkai_session_id") continue;
    kept.push(line);
  }
  return kept.length ? kept : input;
}

export function rewriteUpstreamSetCookies(setCookies) {
  const rewritten = [];
  for (const cookie of setCookies || []) {
    rewritten.push(
      String(cookie)
        .replace(/;\s*Domain=[^;]*/gi, "")
        .replace(/;\s*SameSite=[^;]*/gi, "; SameSite=Lax"),
    );
  }
  return rewritten;
}

function parseJsonBody(text, contentType) {
  const trimmed = String(text || "").trim();
  if (!trimmed) return null;
  const type = String(contentType || "").toLowerCase();
  if (type && !type.includes("json") && trimmed[0] !== "{" && trimmed[0] !== "[") {
    return null;
  }
  try {
    return JSON.parse(trimmed);
  } catch {
    return null;
  }
}

/** Flatten upstream /auth/me payloads that nest fields under `user` (matches web authStorage). */
export function flattenUpstreamIdentityBody(body) {
  if (!body || typeof body !== "object") return null;
  const nested =
    body.user && typeof body.user === "object"
      ? body.user
      : body.profile && typeof body.profile === "object" && !body.user_id
        ? body.profile
      : body.account && typeof body.account === "object" && !body.user_id
        ? body.account
      : body.data && typeof body.data === "object" && !body.user_id
        ? body.data
        : null;
  if (!nested) return body;
  return { ...body, ...nested };
}

export function parseUpstreamStudentIdentity(body) {
  const flat = flattenUpstreamIdentityBody(body);
  if (!flat) return null;
  const userId = String(flat.user_id || flat.id || flat.uuid || "").trim();
  const email = normalizeLoginEmail(flat.email || (String(flat.username || "").includes("@") ? flat.username : ""));
  const userType = String(flat.user_type || "").trim().toLowerCase();
  if (!userId || !email) return null;
  return {
    user_id: userId,
    email,
    user_type: userType,
    profile_id: String(flat.profile_id || "").trim(),
    name: String(flat.name || flat.full_name || "").trim(),
    institution: String(flat.institution || "").trim(),
    course_year: String(flat.course_year || "").trim(),
  };
}

function bearerFromLoginBody(loginJson) {
  if (!loginJson || typeof loginJson !== "object") return "";
  const token = String(loginJson.access_token || "").trim();
  return token;
}

function responseKind(contentType, text) {
  const type = String(contentType || "").toLowerCase();
  if (type.includes("json")) return "json";
  const trimmed = String(text || "").trim();
  if (trimmed.startsWith("{") || trimmed.startsWith("[")) return "json";
  if (type.includes("html") || trimmed.startsWith("<!")) return "html";
  return type || "unknown";
}

export function identityMatchesLoginEmail(identity, email) {
  return normalizeLoginEmail(identity?.email) === normalizeLoginEmail(email);
}

/** Align portal login body with the web client (`frontend/src/api/auth.ts`). */
export function buildUpstreamLoginBody(req) {
  const email = normalizeLoginEmail(req.body?.email);
  const body = { ...(req.body || {}), email };
  const tz = Number(req.body?.timezone_offset_minutes);
  body.timezone_offset_minutes = Number.isFinite(tz) ? tz : new Date().getTimezoneOffset();
  return body;
}

function isCaptchaChallengePayload(loginJson, loginText) {
  const detail = String(loginJson?.detail || loginJson?.message || "").toLowerCase();
  if (detail.includes("captcha")) return true;
  if (detail.includes("turnstile")) return true;
  if (detail.includes("security check")) return true;
  const code = String(loginJson?.code || loginJson?.error || "").toLowerCase();
  if (code.includes("captcha")) return true;
  return String(loginText || "").toLowerCase().includes("captcha");
}

/** Decode JWT payload segments without verifying a signature (tests/diagnostics only). */
export function parseAccessTokenClaims(accessToken) {
  const token = String(accessToken || "").trim();
  const parts = token.split(".");
  if (parts.length < 2) return null;
  try {
    const segment = parts[1].replace(/-/g, "+").replace(/_/g, "/");
    const padded = segment + "=".repeat((4 - (segment.length % 4)) % 4);
    const json = Buffer.from(padded, "base64").toString("utf8");
    const payload = JSON.parse(json);
    return payload && typeof payload === "object" ? payload : null;
  } catch {
    return null;
  }
}

export function identityFromAccessTokenClaims(claims, loginEmail) {
  if (!claims || typeof claims !== "object") return null;
  const roles = Array.isArray(claims.roles)
    ? claims.roles.map((role) => String(role).trim().toLowerCase())
    : [];
  const userType =
    String(claims.user_type || claims.role || "").trim().toLowerCase() ||
    (roles.includes("student") ? "student" : "");
  return parseUpstreamStudentIdentity({
    user_id: claims.sub || claims.user_id || claims.id,
    email: claims.email || claims.preferred_username || claims.username,
    user_type: userType,
    profile_id: claims.profile_id,
    name: claims.name || claims.full_name,
  });
}

/**
 * Prefer upstream /auth/me (cookie session), then login JSON from the authenticated login
 * response, then cryptographically verified access-token claims when configured.
 */
export async function resolveBridgedStudentIdentity({
  loginEmail,
  loginOk,
  loginJson,
  meOk,
  meJson,
  accessToken,
}) {
  const fromMe = meOk ? parseUpstreamStudentIdentity(meJson) : null;
  if (fromMe && identityMatchesLoginEmail(fromMe, loginEmail)) {
    return { identity: fromMe, source: "auth_me", tokenVerification: null };
  }

  if (!loginOk) return { identity: null, source: "none", tokenVerification: null };

  if (loginJson) {
    const fromLogin = parseUpstreamStudentIdentity(loginJson);
    if (fromLogin && identityMatchesLoginEmail(fromLogin, loginEmail)) {
      return {
        identity: fromLogin,
        source: meOk ? "login_body_after_me_mismatch" : "login_body",
        tokenVerification: null,
      };
    }
  }

  const verification = await verifyUpstreamAccessToken(accessToken, loginEmail);
  if (verification.status === "verified") {
    const fromToken = identityFromAccessTokenClaims(verification.claims, loginEmail);
    if (fromToken && identityMatchesLoginEmail(fromToken, loginEmail)) {
      return {
        identity: fromToken,
        source: "verified_access_token",
        tokenVerification: verification,
      };
    }
    return {
      identity: null,
      source: "none",
      tokenVerification: { status: "failed", reason: "claims_missing_identity" },
    };
  }

  return {
    identity: null,
    source: "none",
    tokenVerification: verification.status === "failed" ? verification : null,
  };
}

function proxyBridgeResult({
  status,
  text,
  contentType = "application/json; charset=utf-8",
  setCookies = [],
  rejectReason = "",
}) {
  return { kind: "proxy", status, text, contentType, setCookies, rejectReason };
}

function upstreamFetchHeaders(upstream, upstreamHost, extra = {}) {
  return {
    origin: upstream,
    referer: `${upstream}/`,
    host: upstreamHost,
    accept: "application/json",
    ...extra,
  };
}

/** Upstream /auth/me is cookie-session only; Authorization triggers a hard rejection. */
function upstreamAuthMeHeaders(upstream, upstreamHost, cookieHeader, req) {
  const extra = {};
  const clientTz = String(req?.headers?.["x-client-timezone"] || "").trim();
  if (clientTz) extra["X-Client-Timezone"] = clientTz;
  if (cookieHeader) extra.cookie = cookieHeader;
  return upstreamFetchHeaders(upstream, upstreamHost, extra);
}

/**
 * @returns {Promise<
 *   | { kind: "success", user: object, loginJson: object, upstreamSetCookies: string[] }
 *   | { kind: "proxy", status: number, text: string, contentType: string | null, setCookies: string[] }
 * >}
 */
export async function bridgeUpstreamStudentLogin(req, { upstream, upstreamHost }) {
  const email = normalizeLoginEmail(req.body?.email);
  const loginBody = buildUpstreamLoginBody(req);

  logBridgeStage("upstream_login_start", { upstreamHost });

  let loginResponse;
  try {
    const loginHeaders = upstreamFetchHeaders(upstream, upstreamHost, {
      "content-type": "application/json",
    });
    const clientTz = String(req?.headers?.["x-client-timezone"] || "").trim();
    if (clientTz) loginHeaders["X-Client-Timezone"] = clientTz;

    loginResponse = await fetch(`${upstream}/auth/login`, {
      method: "POST",
      headers: loginHeaders,
      body: JSON.stringify(loginBody),
    });
  } catch (err) {
    console.error("upstream login unreachable", err.message);
    logBridgeReject("upstream_login_unreachable");
    return {
      kind: "proxy",
      status: 502,
      text: JSON.stringify({ detail: "Upstream API unavailable." }),
      contentType: "application/json; charset=utf-8",
      setCookies: [],
    };
  }

  const loginText = await loginResponse.text();
  const loginContentType = loginResponse.headers.get("content-type");
  const setCookies = loginResponse.headers.getSetCookie?.() || [];
  const rewrittenCookies = rewriteUpstreamSetCookies(setCookies);
  const loginJson = parseJsonBody(loginText, loginContentType);
  const loginAccessToken = bearerFromLoginBody(loginJson);

  logBridgeStage("upstream_login_response", {
    status: loginResponse.status,
    responseKind: responseKind(loginContentType, loginText),
    setCookieCount: setCookies.length,
    hasAccessToken: Boolean(loginAccessToken),
  });

  if (loginResponse.ok) {
    logBridgeStage("upstream_login_success", {
      setCookieCount: setCookies.length,
      hasAccessToken: Boolean(loginAccessToken),
    });
  }

  if (!loginResponse.ok) {
    if (loginResponse.status === 429) {
      logBridgeReject("upstream_login_rate_limited", { status: loginResponse.status });
      return proxyBridgeResult({
        status: 429,
        text: JSON.stringify({
          detail: "Too many sign-in attempts. Wait a moment and try again.",
        }),
        setCookies: rewrittenCookies,
        rejectReason: "upstream_login_rate_limited",
      });
    }
    if (isCaptchaChallengePayload(loginJson, loginText)) {
      logBridgeReject("upstream_login_captcha", { status: loginResponse.status });
    } else {
      logBridgeReject("upstream_login_denied", { status: loginResponse.status });
    }
    return proxyBridgeResult({
      status: loginResponse.status,
      text: loginText,
      contentType: loginContentType,
      setCookies: rewrittenCookies,
      rejectReason: isCaptchaChallengePayload(loginJson, loginText)
        ? "upstream_login_captcha"
        : "upstream_login_denied",
    });
  }

  if (!setCookies.length && !loginAccessToken) {
    logBridgeReject("upstream_login_missing_session", {
      status: loginResponse.status,
      responseKind: responseKind(loginContentType, loginText),
    });
    return proxyBridgeResult({
      status: 401,
      text: JSON.stringify({ detail: "Invalid credentials." }),
      setCookies: rewrittenCookies,
      rejectReason: "upstream_login_missing_session",
    });
  }

  const meCookies = filterUpstreamMeCookies(setCookies);
  const cookieHeader = cookieHeaderFromSetCookies(meCookies);

  logBridgeStage("upstream_me_start", {
    cookieCount: meCookies.length,
    authMode: cookieHeader ? "cookie" : "none",
  });

  let meResponse = null;
  try {
    if (cookieHeader) {
      meResponse = await fetch(`${upstream}/auth/me`, {
        method: "GET",
        headers: upstreamAuthMeHeaders(upstream, upstreamHost, cookieHeader, req),
      });
    }
  } catch (err) {
    console.error("upstream auth/me unreachable", err.message);
    logBridgeReject("upstream_me_unreachable");
    return {
      kind: "proxy",
      status: 502,
      text: JSON.stringify({ detail: "Upstream API unavailable." }),
      contentType: "application/json; charset=utf-8",
      setCookies: rewrittenCookies,
    };
  }

  const meOk = Boolean(meResponse?.ok);
  const meText = meResponse ? await meResponse.text() : "";
  const meContentType = meResponse?.headers?.get("content-type") || "";
  const meJson = meOk ? parseJsonBody(meText, meContentType) : parseJsonBody(meText, meContentType);

  if (meOk) {
    logBridgeStage("upstream_me_success", {
      responseKind: responseKind(meContentType, meText),
    });
  } else if (cookieHeader) {
    logBridgeStage("upstream_me_denied", {
      status: meResponse?.status || 0,
      responseKind: responseKind(meContentType, meText),
    });
  }

  const loginIdentityHint = parseUpstreamStudentIdentity(loginJson);
  if (loginResponse.ok && loginIdentityHint && identityMatchesLoginEmail(loginIdentityHint, email)) {
    logBridgeStage("upstream_login_identity", {
      identitySource: "login_body",
      hasUserType: Boolean(loginIdentityHint.user_type),
    });
  }

  const resolved = await resolveBridgedStudentIdentity({
    loginEmail: email,
    loginOk: loginResponse.ok,
    loginJson,
    meOk,
    meJson,
    accessToken: loginAccessToken,
  });
  const identity = resolved.identity;

  logBridgeStage("upstream_me_response", {
    status: meResponse?.status || 0,
    responseKind: responseKind(meContentType, meText),
    identityParsed: Boolean(identity),
    identitySource: resolved.source,
    userType: identity?.user_type || "",
  });

  if (!identity) {
    if (resolved.tokenVerification?.status === "failed") {
      logBridgeStage("identity_verification_failed", {
        reason: resolved.tokenVerification.reason,
      });
    }
    const loginIdentity = parseUpstreamStudentIdentity(loginJson);
    let rejectReason = "upstream_identity_unresolved";
    if (resolved.tokenVerification?.status === "failed") {
      rejectReason = "identity_verification_failed";
    } else if (cookieHeader && !meOk && !loginIdentity) {
      rejectReason = "upstream_me_denied";
    }
    logBridgeReject(rejectReason, {
      status: meResponse?.status || 0,
      responseKind: responseKind(meContentType, meText),
      meOk,
    });
    return proxyBridgeResult({
      status: 401,
      text: JSON.stringify({ detail: "Invalid credentials." }),
      setCookies: rewrittenCookies,
      rejectReason,
    });
  }

  if (String(identity.user_type || "").trim() && identity.user_type !== "student") {
    logBridgeReject("upstream_not_student", { userType: identity.user_type });
    return proxyBridgeResult({
      status: 403,
      text: JSON.stringify({ detail: "This portal is for student accounts only." }),
      setCookies: rewrittenCookies,
      rejectReason: "upstream_not_student",
    });
  }

  if (!identityMatchesLoginEmail(identity, email)) {
    logBridgeReject("upstream_email_mismatch");
    return proxyBridgeResult({
      status: 401,
      text: JSON.stringify({ detail: "Invalid credentials." }),
      setCookies: rewrittenCookies,
      rejectReason: "upstream_email_mismatch",
    });
  }

  const localUser = resolveStudentForUpstreamIdentity(identity);
  logBridgeStage("bridge_success", {
    authSource: localUser.auth_source || "upstream",
    identitySource: resolved.source,
  });
  return {
    kind: "success",
    user: localUser,
    loginJson: loginPayload(localUser),
    upstreamSetCookies: rewrittenCookies,
  };
}

export function sendProxyLoginResult(res, result) {
  for (const cookie of result.setCookies || []) {
    res.append("set-cookie", cookie);
  }
  res.status(result.status);
  if (result.contentType) res.setHeader("content-type", result.contentType);
  res.send(result.text);
}
