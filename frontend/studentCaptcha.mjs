/**
 * Turnstile config for mobile and web clients. Challenge must run on a hostname
 * allowed in the Cloudflare Turnstile widget (usually the platform upstream).
 */

function trimOrigin(value, fallback) {
  const text = String(value || fallback || "").trim().replace(/\/$/, "");
  return text;
}

export function resolveTurnstileChallengeOrigin({ upstream, portalOrigin, env = process.env }) {
  return trimOrigin(env.TURNSTILE_CHALLENGE_ORIGIN, upstream);
}

/** Empty page so WebView gets a real hostname without loading the SPA bundle. */
export function resolveTurnstileChallengePageUrl(challengeOrigin, portalOrigin) {
  const challenge = trimOrigin(challengeOrigin, "");
  const portal = trimOrigin(portalOrigin, "");
  if (!challenge) return "";
  if (portal && challenge === portal) return `${challenge}/auth/turnstile-shell`;
  return `${challenge}/`;
}

export function enrichCaptchaConfigPayload(payload, { challengeOrigin, challengePageUrl }) {
  const base = payload && typeof payload === "object" ? { ...payload } : {};
  return {
    ...base,
    challenge_origin: challengeOrigin,
    challenge_page_url: challengePageUrl,
    provider: "cloudflare_turnstile",
  };
}

export function logCaptchaConfigServed(details = {}) {
  const safe = {};
  for (const [key, value] of Object.entries(details)) {
    if (value === undefined || value === null) continue;
    if (typeof value === "boolean" || typeof value === "number") safe[key] = value;
    else if (typeof value === "string" && !value.includes("@") && !value.includes("0x")) {
      safe[key] = value.length > 120 ? `${value.slice(0, 120)}…` : value;
    }
  }
  console.info(`[student-captcha] captcha_config_served ${JSON.stringify(safe)}`);
}

export function logTurnstileShellServed(details = {}) {
  const host = String(details.host || "").trim();
  if (!host || host.includes("@")) return;
  console.info(`[student-captcha] turnstile_shell ${JSON.stringify({ host })}`);
}