/**
 * Bridge upstream DKAI Health platform login to local sp_session cookies.
 * Never mints a session from HTTP status alone ΓÇö confirms identity via /auth/me.
 */
import { loginPayload, resolveStudentForUpstreamIdentity } from "./studentStore.mjs";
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
  return String(loginText || "").toLowerCase().includes("captcha");
}

/**
 * Prefer verified /auth/me identity; fall back to upstream login JSON when login was 2xx
 * but server-side /auth/me cannot be read (common with cookie-only upstream sessions).
 */
export function resolveBridgedStudentIdentity({ loginEmail, loginOk, loginJson, meOk, meJson }) {
  const fromMe = meOk ? parseUpstreamStudentIdentity(meJson) : null;
  if (fromMe && identityMatchesLoginEmail(fromMe, loginEmail)) {
    return { identity: fromMe, source: "auth_me" };
  }

  if (!loginOk || !loginJson) return { identity: null, source: "none" };

  const fromLogin = parseUpstreamStudentIdentity(loginJson);
  if (fromLogin && identityMatchesLoginEmail(fromLogin, loginEmail)) {
    return { identity: fromLogin, source: meOk ? "login_body_after_me_mismatch" : "login_body" };
  }

  return { identity: null, source: "none" };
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
    loginResponse = await fetch(`${upstream}/auth/login`, {
      method: "POST",
      headers: upstreamFetchHeaders(upstream, upstreamHost, {
        "content-type": "application/json",
      }),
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

  if (!loginResponse.ok) {
    if (isCaptchaChallengePayload(loginJson, loginText)) {
      logBridgeReject("upstream_login_captcha", { status: loginResponse.status });
    } else {
      logBridgeReject("upstream_login_denied", { status: loginResponse.status });
    }
    return {
      kind: "proxy",
      status: loginResponse.status,
      text: loginText,
      contentType: loginContentType,
      setCookies: rewrittenCookies,
    };
  }

  if (!setCookies.length && !loginAccessToken) {
    logBridgeReject("upstream_login_missing_session", {
      status: loginResponse.status,
      responseKind: responseKind(loginContentType, loginText),
    });
    return {
      kind: "proxy",
      status: 401,
      text: JSON.stringify({ detail: "Invalid credentials." }),
      contentType: "application/json; charset=utf-8",
      setCookies: rewrittenCookies,
    };
  }

  const cookieHeader = cookieHeaderFromSetCookies(setCookies);
  const meHeaders = upstreamFetchHeaders(upstream, upstreamHost, {
    ...(cookieHeader ? { cookie: cookieHeader } : {}),
    ...(loginAccessToken ? { authorization: `Bearer ${loginAccessToken}` } : {}),
  });

  logBridgeStage("upstream_me_start", {
    cookieCount: setCookies.length,
    authMode: loginAccessToken ? (cookieHeader ? "cookie_and_bearer" : "bearer") : "cookie",
  });

  let meResponse;
  try {
    meResponse = await fetch(`${upstream}/auth/me`, {
      method: "GET",
      headers: meHeaders,
    });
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

  const meText = await meResponse.text();
  const meContentType = meResponse.headers.get("content-type");
  const meJson = parseJsonBody(meText, meContentType);
  const resolved = resolveBridgedStudentIdentity({
    loginEmail: email,
    loginOk: loginResponse.ok,
    loginJson,
    meOk: meResponse.ok,
    meJson,
  });
  const identity = resolved.identity;

  logBridgeStage("upstream_me_response", {
    status: meResponse.status,
    responseKind: responseKind(meContentType, meText),
    identityParsed: Boolean(identity),
    identitySource: resolved.source,
    userType: identity?.user_type || "",
  });

  if (!identity) {
    logBridgeReject(
      !meResponse.ok && !loginAccessToken && !setCookies.length
        ? "upstream_me_denied"
        : "upstream_identity_unresolved",
      {
        status: meResponse.status,
        responseKind: responseKind(meContentType, meText),
        meOk: meResponse.ok,
      },
    );
    return {
      kind: "proxy",
      status: 401,
      text: JSON.stringify({ detail: "Invalid credentials." }),
      contentType: "application/json; charset=utf-8",
      setCookies: rewrittenCookies,
    };
  }

  if (String(identity.user_type || "").trim() && identity.user_type !== "student") {
    logBridgeReject("upstream_not_student", { userType: identity.user_type });
    return {
      kind: "proxy",
      status: 403,
      text: JSON.stringify({ detail: "This portal is for student accounts only." }),
      contentType: "application/json; charset=utf-8",
      setCookies: rewrittenCookies,
    };
  }

  if (!identityMatchesLoginEmail(identity, email)) {
    logBridgeReject("upstream_email_mismatch");
    return {
      kind: "proxy",
      status: 401,
      text: JSON.stringify({ detail: "Invalid credentials." }),
      contentType: "application/json; charset=utf-8",
      setCookies: rewrittenCookies,
    };
  }

  const localUser = resolveStudentForUpstreamIdentity(identity);
  logBridgeStage("bridge_success", { authSource: localUser.auth_source || "upstream" });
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
