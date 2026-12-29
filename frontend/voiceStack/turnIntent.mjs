/**
 * Structured turn intent: rules first, optional LLM with recent chat context.
 */
const INTENTS = new Set(["quiz", "roadmap", "profile_update", "progress", "research", "clarify", "general"]);

export function researchTopicsFromContext(ctx = {}) {
  const activityTopics = (ctx.activities || [])
    .filter((row) => row.source === "medical_research" && row.topic_text)
    .map((row) => String(row.topic_text).trim());
  return [...new Set([...activityTopics, ...(ctx.recent_research || [])].filter(Boolean))];
}

export function recentTurnLines(recentTurns = [], limit = 6) {
  return (recentTurns || []).slice(-limit).map((row) => `${row.role}: ${String(row.content || "").slice(0, 280)}`);
}

export function ruleClassifyTurnIntent(utterance, ctx = {}) {
  const text = String(utterance || "").trim();
  if (ctx.active_quiz?.phase === "asking" && /^[A-D]$/i.test(text)) {
    return { intent: "quiz_answer", topic_source: "explicit", topic: text.toUpperCase(), confidence: 1, clarify_question: "" };
  }
  const lower = text.toLowerCase();
  const topics = researchTopicsFromContext(ctx);
  const wantsQuiz = /\b(quiz|mcqs?|test\s+me|multiple\s+choice)\b/i.test(text);
  const historyRef = /\b(previously|earlier|before|last\s+time|what\s+i\s+searched|searched|researched|looked\s+up|pehle|pahle|maine|kri\s+thi|kiya\s+tha)\b/i.test(text);

  if (wantsQuiz && (historyRef || (!extractQuizTopic(text) && topics.length))) {
    return {
      intent: "quiz",
      topic_source: "history",
      topic: extractQuizTopic(text) || "",
      confidence: 0.92,
      clarify_question: "",
    };
  }
  if (wantsQuiz) {
    return {
      intent: "quiz",
      topic_source: extractQuizTopic(text) ? "explicit" : "none",
      topic: extractQuizTopic(text) || "",
      confidence: extractQuizTopic(text) ? 0.88 : 0.55,
      clarify_question: extractQuizTopic(text) ? "" : "What topic should I quiz you on?",
    };
  }

  if (/\b(road\s*map|roadmap|prep\s+plan|study\s+roadmap|plan\s+(?:a\s+)?roadmap|build\s+(?:my\s+)?(?:prep|study)\s+plan)\b/i.test(text)
    || /\bshould\s+you\s+plan\b/i.test(text)) {
    return { intent: "roadmap", topic_source: "none", topic: "", confidence: 0.9, clarify_question: "" };
  }

  if (profileExamFromUtterance(text)) {
    return {
      intent: "profile_update",
      topic_source: "explicit",
      topic: profileExamFromUtterance(text),
      confidence: 0.9,
      clarify_question: "",
    };
  }

  if (/\b(streak|dashboard|saved\s+notes|flashcards?)\b/i.test(text) && /\b(how\s+am\s+i|my\s+progress|stats?)\b/i.test(text)) {
    return { intent: "progress", topic_source: "none", topic: "", confidence: 0.85, clarify_question: "" };
  }

  if (/\b(research(?:ed|ing)?|pubmed|papers?|literature)\b/i.test(text) && historyRef) {
    return { intent: "research", topic_source: "history", topic: "", confidence: 0.8, clarify_question: "" };
  }

  return { intent: "general", topic_source: "none", topic: "", confidence: 0.4, clarify_question: "" };
}

export async function classifyTurnIntent(utterance, ctx = {}, chatJson = null) {
  const ruled = ruleClassifyTurnIntent(utterance, ctx);
  if (ruled.intent === "quiz_answer" || ruled.confidence >= 0.85 || !chatJson) return ruled;
  if (/^[A-D]$/i.test(String(utterance || "").trim())) return ruled;

  const system =
    "Classify the latest student message using recent turns. Return JSON only: " +
    '{"intent":"quiz|roadmap|profile_update|progress|research|clarify|general","topic_source":"explicit|history|none","topic":"","confidence":0.0,"clarify_question":""}. ' +
    "quiz+past research -> topic_source history. NEET/USMLE student identity -> profile_update. roadmap request -> roadmap. " +
    "Low confidence -> clarify with one short question, intent clarify.";

  const userPayload = JSON.stringify({
    recent_turns: recentTurnLines(ctx.recent_turns || ctx.recentTurns),
    research_topics: researchTopicsFromContext(ctx),
    utterance,
  });

  try {
    const raw = await chatJson({ system, userContent: userPayload, temperature: 0.1 });
    const parsed = JSON.parse(String(raw || "{}").replace(/^```json\s*|\s*```$/g, ""));
    const intent = INTENTS.has(parsed.intent) ? parsed.intent : ruled.intent;
    return {
      intent,
      topic_source: ["explicit", "history", "none"].includes(parsed.topic_source) ? parsed.topic_source : ruled.topic_source,
      topic: String(parsed.topic || "").trim().slice(0, 120),
      confidence: Math.min(1, Math.max(0, Number(parsed.confidence) || ruled.confidence)),
      clarify_question: String(parsed.clarify_question || "").trim().slice(0, 240),
    };
  } catch {
    return ruled;
  }
}

function extractQuizTopic(utterance) {
  return (
    utterance.match(/\b(?:quiz|test)\s+me\s+(?:on|about)\s+(.+?)[.?!]?$/i)?.[1]?.trim()
    || utterance.match(/\b(?:generate|create)\s+(?:a\s+)?quiz\s+(?:based\s+on|on|about)\s+(.+?)[.?!]?$/i)?.[1]?.trim()
    || utterance.match(/\b(?:quiz|mcqs?)\s+(?:on|about|for)\s+(.+?)[.?!]?$/i)?.[1]?.trim()
    || null
  );
}

export function profileExamFromUtterance(text) {
  const student = String(text || "").match(/\bi(?:'m| am)\s+(?:a\s+)?(.+?)\s+student\b/i);
  if (student) {
    const phrase = student[1].trim();
    if (/\bneet\b/i.test(phrase)) return "NEET-PG";
    if (/\busmle\b/i.test(phrase)) return phrase.match(/\bstep\s*[12]\b/i)?.[0]?.toUpperCase() || "USMLE";
    if (phrase.length >= 2 && phrase.length <= 80) return phrase;
  }
  const exam = String(text || "").match(/\bmy (?:target )?exams? (?:is|are)\s+([^.!?]{2,80})/i);
  if (exam) return exam[1].trim();
  return "";
}