import assert from "node:assert/strict";
import { handleOrchestratedTurn } from "./orchestrator.mjs";
import { isNewStudyQuestion } from "./questionDetection.mjs";

assert.equal(isNewStudyQuestion("What is diabetes?"), true);
assert.equal(isNewStudyQuestion("Diabetes kya hota hai"), true);
assert.equal(isNewStudyQuestion("मधुमेह क्या है"), true);
assert.equal(isNewStudyQuestion("insulin resistance in lean patients"), false);

const orchestratorDeps = (learning, llmReply) => ({
  loadAvaLearning: async () => learning,
  saveAvaLearning: async () => {},
  llmReply: llmReply || (async (prompt) => String(prompt)),
  buildResearchBrief: async () => ({ accepted: false }),
  readStore: () => ({}),
  ensurePlatformChannels: (store) => store,
  writeStore: () => {},
  streakDays: 0,
});

const staleQuizDiabetes = await handleOrchestratedTurn({
  utterance: "What is diabetes?",
  user: { user_id: "student-1", full_name: "Divyanshi", interests: [] },
  store: {},
  language: "en",
  activeFiles: [],
  conversationContext: { recentTurns: [], summary: "" },
  chatJson: async () => JSON.stringify({ intent: "answer", risk: "low", agents: ["tutor"], token_budget: 600 }),
  deps: orchestratorDeps(
    {
      topics: {},
      cards: [],
      active_quiz: {
        topic: "cardiology",
        question: "A 58-year-old with crushing chest pain and ST elevation — next step?",
        asked_at: new Date().toISOString(),
      },
    },
    async (prompt) => {
      const text = String(prompt);
      if (/grading a medical student's answer/i.test(text)) {
        throw new Error("quiz grading must not run for a new What is question");
      }
      if (text === "What is diabetes?") {
        return "Diabetes is a chronic condition of impaired glucose regulation. Type 1 is autoimmune beta-cell loss; type 2 involves insulin resistance.";
      }
      return "Diabetes overview for students.";
    },
  ),
});
assert.match(staleQuizDiabetes.text, /diabetes/i);
assert.doesNotMatch(staleQuizDiabetes.text, /Correct\.|Not quite\./i);

console.log("questionDetection.test.mjs: ok");