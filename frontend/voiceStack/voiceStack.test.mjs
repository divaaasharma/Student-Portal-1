import assert from "node:assert/strict";
import { attachDocumentAgent, routeVoiceTurn } from "./router.mjs";
import { verifyAgentOutputs } from "./verifier.mjs";
import { composeSpokenScript } from "./composer.mjs";

const plan = await routeVoiceTurn("quiz me on heart failure", { weak_topics: ["cardiology"] }, null);
assert.ok(plan.agents.includes("quiz"));

const withDoc = attachDocumentAgent(
  { agents: ["tutor"], resolved_utterance: "explain ACE inhibitors", token_budget: 600, risk: "low", intent: "answer" },
  { documents: [{ id: "1", title: "cardio.pdf" }] },
);
assert.ok(withDoc.agents.includes("document"));

const { verified } = verifyAgentOutputs([{ agent: "tutor", text: "Test answer." }], plan);
assert.equal(verified.length, 1);
const spoken = composeSpokenScript(verified, { verbosity: "brief" });
assert.ok(spoken.length > 5);

console.log("voiceStack.test.mjs: ok");