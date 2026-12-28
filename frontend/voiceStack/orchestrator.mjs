import { buildVoiceContext, composerStyle, routerBrief } from "./contextBuilder.mjs";
import { routeVoiceTurn } from "./router.mjs";
import { createVoiceAgents, runAgentsParallel } from "./agents.mjs";
import { verifyAgentOutputs, validateWorkflowReply } from "./verifier.mjs";
import { composeSpokenScript } from "./composer.mjs";
import { detectWorkflow, extractQuizTopic, parseQuizAnswer, publicQuizSession } from "./workflow.mjs";
import {
  formatQuizFeedback,
  formatQuizIntro,
  generateQuizQuestions,
  gradeQuizAnswer,
  startQuizSession,
} from "./quizSession.mjs";

export function voiceOrchestratorEnabled() {
  const flag = (process.env.STUDENT_VOICE_ORCHESTRATOR ?? "true").trim().toLowerCase();
  return flag !== "0" && flag !== "false" && flag !== "no" && flag !== "off";
}

function legacyLearningState(store, userId) {
  if (!store.voice_learning) store.voice_learning = {};
  if (!store.voice_learning[userId]) store.voice_learning[userId] = { topics: {}, cards: [], active_quiz: null };
  return store.voice_learning[userId];
}

function updateMastery(learning, topic, correct) {
  const current = learning.topics[topic] || { attempts: 0, correct: 0, mastery: 0 };
  current.attempts += 1;
  if (correct) current.correct += 1;
  current.mastery = Math.round((current.correct / current.attempts) * 100);
  current.updated_at = new Date().toISOString();
  learning.topics[topic] = current;
  const intervalDays = correct ? Math.min(30, Math.max(2, (current.interval_days || 1) * 2)) : 1;
  current.interval_days = intervalDays;
  current.next_review_at = new Date(Date.now() + intervalDays * 86400000).toISOString();
}

function isResearchHistoryRecall(utterance) {
  const text = String(utterance || "");
  const mentionsResearch = /\b(research(?:ed)?|search(?:ed)?|looked up|papers?|literature|study|studied)\b/i.test(text);
  const refersToPast = /\b(previously|earlier|before|last time|in the past|pehle|pahle|maine|ki thi|kiya tha|dekha tha)\b/i.test(text);
  return mentionsResearch && refersToPast;
}

function researchHistoryReply(ctx) {
  const activityTopics = (ctx.activities || [])
    .filter((row) => row.source === "medical_research" && row.topic_text)
    .map((row) => String(row.topic_text).trim());
  const topics = [...new Set([...activityTopics, ...(ctx.recent_research || [])].filter(Boolean))].slice(0, 3);
  if (!topics.length) {
    return "I can’t verify that from your saved research activity. If it was in another chat or was not saved, tell me the topic and I’ll continue without pretending I remember it.";
  }
  return `Yes — your saved research activity includes ${topics.join(", ")}. What would you like to revisit about it?`;
}

/**
 * Orchestrator: Router -> parallel agents -> Verifier -> Composer
 * (matches the architecture diagram; voice gateway supplies text turns.)
 */
export async function handleOrchestratedTurn({
  utterance,
  user,
  store,
  language,
  activeFiles,
  conversationContext,
  chatJson,
  deps,
}) {
  const learning = typeof deps.loadAvaLearning === "function"
    ? await deps.loadAvaLearning(user.user_id)
    : legacyLearningState(store, user.user_id);
  const ctx = buildVoiceContext(store, user, utterance, { language, activeFiles, conversationContext, learningState: learning });
  if (isResearchHistoryRecall(utterance)) {
    return {
      text: researchHistoryReply(ctx),
      citations: [],
      tools_used: ["orchestrator", "activity-history"],
      metrics: { claims_checked: 1, abstain: false },
      agents: [],
      learning: { weak_topics: [] },
    };
  }
  if (/\b(?:what are my interests|my interests|what do i study|what is my profile|who am i)\b/i.test(utterance)) {
    const interests = (user.interests || []).map((item) => String(item).trim()).filter(Boolean);
    const profile = /\b(?:what is my profile|who am i)\b/i.test(utterance)
      ? `You are ${user.full_name || "a student"}${user.course_year ? `, ${user.course_year}` : ""}${user.institution ? ` at ${user.institution}` : ""}. `
      : "";
    return {
      text: `${profile}${interests.length ? `Your saved academic interests are: ${interests.join(", ")}.` : "You have not saved any academic interests yet."}`,
      citations: [],
      tools_used: ["orchestrator", "student-profile"],
      metrics: { claims_checked: 1, abstain: false },
      agents: [],
      learning: { weak_topics: [] },
    };
  }
  const workflow = detectWorkflow(utterance, { activeQuiz: learning.active_quiz });
  if (workflow.clearQuiz && learning.active_quiz) {
    learning.active_quiz = null;
    if (typeof deps.saveAvaLearning === "function") await deps.saveAvaLearning(user.user_id, learning);
    else deps.writeStore?.(store);
  }

  if (workflow.id === "quiz_answer" && learning.active_quiz?.phase === "asking") {
    const session = learning.active_quiz;
    const question = session.questions?.[session.current_index || 0];
    const chosen = parseQuizAnswer(utterance, question);
    if (chosen == null) {
      return {
        text: "Pick A, B, C, or D for the current question, or say “cancel quiz” to switch tasks.",
        citations: [],
        quiz_session: publicQuizSession(session),
        tools_used: ["orchestrator", "quiz"],
        workflow: workflow.id,
        metrics: { claims_checked: 0, abstain: false },
        agents: [],
        learning: { weak_topics: [] },
      };
    }
    const graded = gradeQuizAnswer(session, chosen);
    updateMastery(learning, session.topic, graded.feedback.correct);
    await deps.logQuizAnswer?.(session.topic, graded.feedback.correct);
    if (graded.done) {
      learning.active_quiz = null;
    } else {
      learning.active_quiz = graded.session;
    }
    if (typeof deps.saveAvaLearning === "function") await deps.saveAvaLearning(user.user_id, learning);
    else deps.writeStore?.(store);
    const text = graded.summary
      ? `${formatQuizFeedback(graded.feedback, null)}\n\n${graded.summary}`
      : formatQuizFeedback(graded.feedback, graded.session);
    return {
      text,
      citations: [],
      quiz_session: publicQuizSession(learning.active_quiz),
      tools_used: ["orchestrator", "quiz", "mastery"],
      workflow: workflow.id,
      metrics: { claims_checked: 1, abstain: false },
      agents: [{ agent: "quiz", text }],
      learning: {
        weak_topics: Object.entries(learning.topics)
          .sort((a, b) => a[1].mastery - b[1].mastery)
          .slice(0, 3)
          .map(([topic]) => topic),
      },
    };
  }

  if (workflow.id === "quiz_start") {
    const topic =
      workflow.topic ||
      extractQuizTopic(utterance) ||
      ctx.gap_topics?.[0] ||
      ctx.weak_topics?.[0] ||
      planTopicFromUtterance(utterance) ||
      "general pathology";
    const questions = await generateQuizQuestions(topic, chatJson);
    if (!questions?.length) {
      return {
        text: "I could not build structured MCQs right now. Try again or narrow the topic, for example: quiz on nephrotic syndrome.",
        citations: [],
        tools_used: ["orchestrator", "quiz"],
        workflow: workflow.id,
        metrics: { claims_checked: 0, abstain: true },
        agents: [],
        learning: { weak_topics: [] },
      };
    }
    learning.active_quiz = startQuizSession(topic, questions);
    if (typeof deps.saveAvaLearning === "function") await deps.saveAvaLearning(user.user_id, learning);
    else deps.writeStore?.(store);
    const intro = formatQuizIntro(learning.active_quiz);
    const first = learning.active_quiz.questions[0];
    return {
      text: `${intro}\n\nQuestion 1 of ${learning.active_quiz.questions.length}:\n${first.stem}`,
      citations: [],
      quiz_session: publicQuizSession(learning.active_quiz),
      tools_used: ["orchestrator", "quiz", "verifier"],
      workflow: workflow.id,
      metrics: { claims_checked: questions.length, abstain: false },
      agents: [{ agent: "quiz", text: first.stem }],
      learning: { weak_topics: [] },
    };
  }

  const plan = await routeVoiceTurn(utterance, routerBrief(ctx), chatJson);
  if (workflow.exclusive && workflow.agents?.length) {
    plan.agents = workflow.agents;
    plan.intent = workflow.id;
  }
  ctx.streak_days = deps.streakDays ?? 0;

  const agentRegistry = createVoiceAgents(deps);
  let outputs = await runAgentsParallel(plan, ctx, plan.agents, agentRegistry);
  const documentOutput = outputs.find((row) => row.agent === "document");
  const mcpOutputs = outputs.filter((row) => row.mcpUsed);

  let sourceMatches = [...outputs.map((row) => row.text).join("\n").matchAll(/\[(\d+)\]\s+([^:\n]+):\s+(https?:\/\/\S+)/g)];
  if (!sourceMatches.length && !documentOutput && plan.agents.some((name) => name === "tutor" || name === "drug")) {
    try {
      const evidence = await deps.buildResearchBrief(plan.topic || plan.resolved_utterance, "synthesis");
      const sourceLines = (evidence?.brief?.sources || []).slice(0, 3)
        .map((source, index) => `[${index + 1}] ${source.title}: ${source.url}`);
      if (sourceLines.length && outputs[0]) outputs[0].text += `\n\nSources:\n${sourceLines.join("\n")}`;
      sourceMatches = [...outputs.map((row) => row.text).join("\n").matchAll(/\[(\d+)\]\s+([^:\n]+):\s+(https?:\/\/\S+)/g)];
    } catch {
      // The verifier still returns the answer; the UI will clearly show that no source was retrieved.
    }
  }

  const outputCitations = outputs.flatMap((row) => row.citations || []);
  const citations = outputCitations.length
    ? outputCitations.slice(0, 5)
    : documentOutput
    ? [
        {
          title:
            documentOutput.materialTitle ||
            ctx.activeFiles?.[0] ||
            ctx.documents?.[0]?.title ||
            "Uploaded study material",
          url: null,
        },
      ]
    : sourceMatches.slice(0, 3).map((match) => ({ title: match[2].trim(), url: match[3].trim() }));
  outputs = outputs.map((row) => ({ ...row, text: row.text.replace(/\n\nSources:\n[\s\S]*$/i, "").trim() }));

  const { verified, metrics } = verifyAgentOutputs(outputs, plan);
  const validated = validateWorkflowReply(workflow.id || plan.intent, verified, citations);
  const spoken = composeSpokenScript(validated, composerStyle(ctx));

  return {
    text: spoken,
    citations,
    workflow: workflow.id !== "general" ? workflow.id : plan.intent,
    quiz_session: publicQuizSession(learning.active_quiz),
    tools_used: [
      "orchestrator",
      "router",
      ...validated.map((v) => v.agent),
      ...(mcpOutputs.length ? ["mcp"] : []),
      ...(mcpOutputs.some((row) => row.agent === "research") ? ["pubmed"] : []),
      ...(mcpOutputs.some((row) => row.agent === "drug") ? ["openfda", "rxnorm"] : []),
      "composer",
      "verifier",
    ],
    plan,
    metrics,
    agents: validated,
    learning: { weak_topics: Object.entries(learning.topics).sort((a, b) => a[1].mastery - b[1].mastery).slice(0, 3).map(([topic]) => topic) },
  };
}

function planTopicFromUtterance(utterance) {
  return String(utterance || "")
    .replace(/\b(generate|create|quiz|mcq|test|based on|about|please)\b/gi, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 80);
}
