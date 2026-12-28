import { isUpstreamJwtVerifierConfigured } from "./studentUpstreamAccessTokenVerify.mjs";

/** Bumped when bridge semantics change; surfaced in /api/student-portal/health. */
export const AUTH_BRIDGE_VERSION = 6;

export function authBridgeHealthBlock() {
  const features = [
    "login_body_fallback",
    "me_cookie_only",
    "structured_rejects",
    "upstream_client_timezone_header",
  ];
  if (isUpstreamJwtVerifierConfigured()) {
    features.push("verified_jwt_fallback");
  }
  return {
    version: AUTH_BRIDGE_VERSION,
    features,
    jwt_verifier_configured: isUpstreamJwtVerifierConfigured(),
  };
}