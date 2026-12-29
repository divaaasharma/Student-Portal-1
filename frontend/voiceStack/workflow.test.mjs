import assert from "node:assert/strict";
import { detectWorkflow } from "./workflow.mjs";
import { handleOrchestratedTurn } from "./orchestrator.mjs";

const mockQuizJson = JSON.stringify({
  questions: [
    {
      stem: "Which stain is classic in pathology?",
      options: ["Gram", "Ziehl–Neelsen", "PAS", "Giemsa"],
      correct_index: 1,
      explanation: "AFB rods use Ziehl–Neelsen.",
    },
    {
      stem: "Apoptosis morphology?",
      options: ["Swelling", "Shrinkage", "Karyorrhexis", "Both B and C"],
      correct_index: 3,
      explanation: "Shrinkage and nuclear fragmentation.",
    },
    {
      stem: "Granuloma hallmark?",
      options: ["Neutrophils", "Macrophages", "Eosinophils", "Mast cells"],
      correct_index: 1,
      explanation: "Epithelioid macrophages dominate.",
    },
  ],
});

const pubmedSources = [
  {
    title: "Pathology advances 2026",
    url: "https://pubmed.ncbi.nlm.nih.gov/9990001/",
    pmid: "9990001",
    published: "2026 Jan",
    journal: "J Pathol",
    authors: "Lee A",
    content: "Study findings on pathology.",
  },
];

const deps = {
  loadAvaLearning: async () => ({ topics: {}, cards: [], active_quiz: null }),
  saveAvaLearning: async (_id, state) => {
    deps._learning = state;
  },
  llmReply: async (msg) => `Tutor says: ${String(msg).slice(0, 40)}`,
  buildResearchBrief: async (query) => ({
    accepted: true,
    notice: "PubMed via MCP.",
    retrieval: { pubmedVia: "mcp" },
    brief: { body: {}, sources: pubmedSources.map((s) => ({ ...s })) },
    query,
  }),
  readStore: () => ({}),
  ensurePlatformChannels: (s) => s,
  writeStore: () => {},
};

deps._learning = { topics: {}, cards: [], active_quiz: null };
deps.loadAvaLearning = async () => deps._learning;
deps.saveAvaLearning = async (_id, state) => {
  deps._learning = state;
};

const chatJson = async ({ userContent }) => {
  if (String(userContent).includes("Topic: pathology")) return mockQuizJson;
  return JSON.stringify({ agents: ["tutor"], intent: "answer", risk: "low", token_budget: 600 });
};

assert.equal(detectWorkflow("Generate a quiz based on pathology.").id, "quiz_start");
assert.equal(
  detectWorkflow("I want to search real-world research papers based on pathology. Give me data from PubMed.", {
    activeQuiz: { phase: "asking", questions: [{}], current_index: 0 },
  }).id,
  "research",
);
assert.equal(detectWorkflow("Explain autoimmune hepatitis.").id, "explain");

const step1 = await handleOrchestratedTurn({
  utterance: "Generate a quiz based on pathology.",
  user: { user_id: "t1", full_name: "Test", interests: [] },
  store: {},
  language: "en",
  activeFiles: [],
  conversationContext: null,
  chatJson,
  deps,
});
assert.ok(step1.quiz_session?.options?.length === 4, "structured MCQ options");
assert.equal(step1.workflow, "quiz_start");
assert.match(step1.text, /A\.\s+Gram/i, "options visible in chat text");

const step1b = await handleOrchestratedTurn({
  utterance: "B",
  user: { user_id: "t1", full_name: "Test", interests: [] },
  store: {},
  language: "en",
  activeFiles: [],
  conversationContext: null,
  chatJson,
  deps,
});
assert.equal(step1b.workflow, "quiz_answer", "letter answer grades quiz");
assert.match(step1b.text, /Correct|Not quite/i);
assert.ok(step1b.quiz_session?.question_index === 1 || /Quiz complete/i.test(step1b.text), "advances or finishes");
assert.doesNotMatch(step1b.text, /Quiz on pathology — 3 multiple-choice/i, "must not restart quiz");

const step2 = await handleOrchestratedTurn({
  utterance: "I want to search real-world research papers based on pathology. Give me data from PubMed.",
  user: { user_id: "t1", full_name: "Test", interests: [] },
  store: {},
  language: "en",
  activeFiles: [],
  conversationContext: null,
  chatJson,
  deps,
});
assert.equal(step2.workflow, "research");
assert.ok(!step2.quiz_session, "quiz cleared for research");
assert.match(step2.text, /PubMed/i);
assert.equal(step2.citations[0]?.url, pubmedSources[0].url);

const step3 = await handleOrchestratedTurn({
  utterance: "Explain autoimmune hepatitis.",
  user: { user_id: "t1", full_name: "Test", interests: [] },
  store: {},
  language: "en",
  activeFiles: [],
  conversationContext: null,
  chatJson,
  deps,
});
assert.equal(step3.workflow, "explain");
assert.ok(!step3.quiz_session);
assert.match(step3.text, /Tutor says/i);

console.log("workflow.test.mjs: ok");