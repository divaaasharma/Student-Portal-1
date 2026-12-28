/** Hand-written regression cases. They catch routing regressions; they are not a measure of real-world quality. */
const row = (id, layer, kind, subject, value, extra = {}) => ({ id, layer, kind, subject, topic: subject, content: { value }, confidence: 0.9, importance: "medium", updated_at: new Date().toISOString(), ...extra });

export const MEMORIES = [
  row("style", "personal", "preference", "response style", "concise explanations"),
  row("exam", "personal", "goal", "exam", "NEET-PG", { importance: "high" }),
  row("hobby", "personal", "explicit_fact", "student note", "plays football on Sundays"),
  row("gap-cardio", "learning", "learning_gap", "cardiac output", "Needs revision after 2 recent incorrect answers", { importance: "high" }),
  row("gap-renal", "learning", "learning_gap", "renal clearance", "Needs revision after 3 recent incorrect answers", { importance: "high" }),
  row("talk", "conversational", "conversation_context", "brachial plexus", "Wanted to finish the brachial plexus walkthrough"),
  row("paper", "research", "research_reference", "PMID 1", "SGLT2 inhibitors in heart failure", { topic: "SGLT2 heart failure" }),
  row("case", "clinical", "clinical_case", "case c1", "cardiology practice case; answered pericarditis", { topic: "cardiology" }),
];

// `relevant` lists what a tutor should see for the query, including standing preference and exam.
export const RETRIEVAL_CASES = [
  ["quiz me", ["style", "exam", "gap-cardio", "gap-renal"]],
  ["quiz me on renal clearance", ["style", "exam", "gap-renal"]],
  ["show me papers on SGLT2 inhibitors", ["style", "exam", "paper"]],
  ["where were we last time", ["style", "exam", "talk"]],
  ["walk me through the differentials for this cardiology case", ["style", "exam", "case"]],
  ["what is the mechanism of penicillin", ["style", "exam"]],
].map(([query, relevant]) => ({ query, relevant, memories: MEMORIES }));

export const EXTRACTION_CASES = [
  { text: "My target exam is NEET-PG.", kinds: ["goal"] },
  { text: "I prefer diagrams.", kinds: ["preference"] },
  { text: "I struggle with acid base balance.", kinds: ["learning_gap"] },
  { text: "What is the Frank-Starling law?", kinds: [] },
  { text: "I was diagnosed with asthma.", kinds: [] },
  { text: "Renal physiology never sticks for me.", kinds: ["learning_gap"] },
];