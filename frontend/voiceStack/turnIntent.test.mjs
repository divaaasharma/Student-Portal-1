import assert from "node:assert/strict";
import { ruleClassifyTurnIntent, profileExamFromUtterance } from "./turnIntent.mjs";

const ctx = {
  activities: [{ source: "medical_research", topic_text: "hypertension in pregnancy" }],
  recent_research: ["gestational diabetes"],
};

const quizHistory = ruleClassifyTurnIntent("Quiz me on what I previously searched", ctx);
assert.equal(quizHistory.intent, "quiz");
assert.equal(quizHistory.topic_source, "history");

const roadmap = ruleClassifyTurnIntent("Should you plan a roadmap for me?", ctx);
assert.equal(roadmap.intent, "roadmap");

const profile = ruleClassifyTurnIntent("I am NEET PG student", ctx);
assert.equal(profile.intent, "profile_update");
assert.match(profileExamFromUtterance("I am NEET PG student"), /NEET/i);

const researchOnly = ruleClassifyTurnIntent("What did I research earlier about lipids?", ctx);
assert.equal(researchOnly.intent, "research");

console.log("turn intent tests passed");