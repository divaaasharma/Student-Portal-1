import assert from "node:assert/strict";
import {
  isStraightforwardStudyQuestion,
  isTeachOrExplainRequest,
  ruleClassifyTurnIntent,
  profileExamFromUtterance,
} from "./turnIntent.mjs";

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

const teach = ruleClassifyTurnIntent("can you explain what is Cardiology", ctx);
assert.equal(teach.intent, "general");
assert.ok(teach.confidence >= 0.9);
const ecg = ruleClassifyTurnIntent("I want to learn ECG what is heart failure and diabetes effects on heart", ctx);
assert.equal(ecg.intent, "general", "multi-topic teach must not become research");
assert.ok(isTeachOrExplainRequest("if I don't know any research previously can you explain ECG"));

const notRecall = ruleClassifyTurnIntent("if I don't know any research previously give me answer on cardiology", ctx);
assert.notEqual(notRecall.intent, "research");

assert.ok(isStraightforwardStudyQuestion("What causes hyperkalemia in renal failure?"));
assert.ok(isStraightforwardStudyQuestion("yes mechanism"));
assert.ok(!isStraightforwardStudyQuestion("quiz me on cardiology"));

console.log("turn intent tests passed");