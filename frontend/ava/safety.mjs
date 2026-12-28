/** Checks applied before anything academic or model-extracted is stored. */
const IDENTIFIERS = [
  /[\w.+-]+@[\w-]+\.[\w.]+/, // email
  /(?:\+?\d[\s-]?){10,}/, // phone, Aadhaar, long account numbers
  /\b(?:mrn|uhid|ip ?no|op ?no|aadhaar|passport|ssn)\b/i,
  /\b(?:mr|mrs|ms|miss|shri|smt)\.?\s+[A-Z][a-z]+/,
  /\bpatient(?:'s)?\s+(?:name\s*(?:is|:)|named)\s*\S+/i,
  /\b(?:dob|date of birth)\b/i,
  /\b(?:password|secret|api key|credit card)\b/i,
];
const PERSONAL_HEALTH = /\b(?:i|i'm|i am|i've|i have|my (?:mother|father|mom|dad|sister|brother|friend|partner|wife|husband|child))\b[^.!?]{0,60}\b(?:diagnos\w*|pregnan\w*|hiv|cancer|depress\w*|anxiety|medication|suicid\w*|asthma|diabet\w*|disorder)\b/i;

export function hasIdentifier(text) {
  return IDENTIFIERS.some((pattern) => pattern.test(String(text || "")));
}

/** Academic text may name diseases and drugs, but not people or the student's own health. */
export function unsafeAcademicText(text) {
  return hasIdentifier(text) || PERSONAL_HEALTH.test(String(text || ""));
}