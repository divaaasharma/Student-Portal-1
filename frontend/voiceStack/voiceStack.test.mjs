import assert from "node:assert/strict";
import { attachDocumentAgent, routeVoiceTurn } from "./router.mjs";
import { verifyAgentOutputs } from "./verifier.mjs";
import { composeSpokenScript } from "./composer.mjs";
import { createVoiceAgents } from "./agents.mjs";

const plan = await routeVoiceTurn("quiz me on heart failure", { weak_topics: ["cardiology"] }, null);
assert.ok(plan.agents.includes("quiz"));

const drugPlan = await routeVoiceTurn("What is metformin?", {}, async () => JSON.stringify({
  intent: "answer", risk: "low", agents: ["tutor"], token_budget: 600,
  resolved_utterance: "What is metformin?", topic: "metformin",
}));
assert.deepEqual(drugPlan.agents, ["drug"], "drug queries must be forced through the drug agent");

let capturedPrompt = "";
const agents = createVoiceAgents({
  llmReply: async (prompt) => { capturedPrompt = prompt; return "Metformin teaching answer. Verify with an official formulary."; },
  mcpEnabled: () => true,
  mcpDrugFacts: async () => ({
    rxnorm: { concepts: [{ name: "metformin", rxcui: "6809" }] },
    openfda: { hits: [{ brand: "metformin", indications: "Adjunct to diet and exercise.", warnings: "Check renal function." }] },
  }),
});
const drugOutput = await agents.drug("What is metformin?", { user: {}, language: "en" });
assert.equal(drugOutput.mcpUsed, true);
assert.equal(drugOutput.citations.length, 2);
assert.match(capturedPrompt, /Retrieved via MCP/);
assert.match(capturedPrompt, /RxNorm/);
assert.match(capturedPrompt, /FDA label/);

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
