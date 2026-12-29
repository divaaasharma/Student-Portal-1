/** True when the student is asking a new question (not submitting a quiz answer). */

const EN_QUESTION =
  /\b(what|why|how|when|where|which|who|whom|whose|explain|describe|define|tell me about|can you|could you|is there|are there|does|do|did|should|would)\b/i;

const HINGLISH_QUESTION =
  /\b(kya|kaise|kyun|kyon|kab|kahan|kahaan|kis|konsa|kaun|batao|batado|samjha[oao]|matlab|meaning)\b/i;

const DEVANAGARI_QUESTION = /[?？]|क्या|क्यों|कैसे|कब|कहाँ|कहां|कौन|बताओ|समझाओ/i;

export function isNewStudyQuestion(utterance) {
  const text = String(utterance || "").trim();
  if (!text) return false;
  if (/\?\s*$/.test(text)) return true;
  if (DEVANAGARI_QUESTION.test(text)) return true;
  if (EN_QUESTION.test(text)) return true;
  if (HINGLISH_QUESTION.test(text)) return true;
  return false;
}

export function isQuizControlCommand(utterance) {
  return /\b(quiz|test me|mcq|revise|flashcard|briefing|stop|cancel|skip|next question)\b/i.test(String(utterance || ""));
}