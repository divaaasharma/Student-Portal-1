/**
 * Rule-based intent router: no model call, so it adds no latency to a turn.
 * A quota is the most memories a layer may contribute; `primary` layers may be
 * returned for vague requests ("quiz me") that share no words with any memory.
 */
const INTENTS = [
  ["history", /\b(last time|earlier|previously|before|continue|where (?:were|did) we|we (?:were )?(?:discuss|talk)\w*|pehle|pahle)\b/i,
    { conversational: 3, research: 2, learning: 1, personal: 1 }, ["conversational"]],
  ["clinical", /\b(case|patient|differentials?|present(?:s|ing) with|work-?up|management plan|clinical reasoning|history of presenting)\b/i,
    { clinical: 3, learning: 2, personal: 1 }, ["clinical"]],
  ["research", /\b(research|papers?|pubmed|literature|evidence|journals?|citations?|trials?|meta-?analysis|guidelines?)\b/i,
    { research: 4, learning: 1, personal: 1 }, ["research"]],
  ["learning", /\b(quiz|test me|mcqs?|revis\w*|flashcards?|weak|struggl\w*|practi[cs]e|study plan|what should i study|exam)\b/i,
    { learning: 4, personal: 2 }, ["learning"]],
  ["profile", /\b(about me|my profile|who am i|my (?:goals?|interests?|preferences?)|remember)\b/i,
    { personal: 4, learning: 2, research: 1 }, ["personal"]],
];

const GENERAL = { intent: "general", quotas: { personal: 2, learning: 2, conversational: 1, research: 1, clinical: 1 }, primary: [] };

// Words that carry intent or grammar but no topic.
const FILLER = new Set(("the and for are was were what which who how why when where with about from that this these those can could would should " +
  "you your yours our ours some any more most please give tell show make need want help have has had did does into over under then than them they " +
  "quiz test revise revision flashcard flashcards mcq mcqs weak struggle struggling practice practise study plan exam case cases patient research " +
  "paper papers pubmed literature evidence journal citation trial trials guideline guidelines last time earlier previously before continue " +
  "remember profile goals goal interests interest preferences preference explain question questions topic topics next now today again").split(" "));

export function contentWords(text) {
  return new Set((String(text || "").toLowerCase().match(/[a-z0-9]{3,}/g) || []).filter((word) => !FILLER.has(word)));
}

export function classifyMemoryIntent(query) {
  const found = INTENTS.find(([, pattern]) => pattern.test(String(query || "")));
  const route = found ? { intent: found[0], quotas: found[2], primary: found[3] } : GENERAL;
  return { ...route, vague: contentWords(query).size === 0 };
}