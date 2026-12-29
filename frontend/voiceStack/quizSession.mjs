/** Structured voice/chat MCQ generation and session state. */

const AVA_QUIZ_COUNT = 3;

function parseQuizJson(raw) {
  const match = String(raw || "").match(/\{[\s\S]*\}/);
  const data = JSON.parse(match?.[0] || "{}");
  const rows = Array.isArray(data.questions) ? data.questions : [];
  return rows
    .map((row) => {
      const options = (Array.isArray(row.options) ? row.options : []).map((o) => String(o || "").trim()).filter(Boolean);
      const correct = Number(row.correct_index);
      if (options.length !== 4 || !Number.isInteger(correct) || correct < 0 || correct > 3) return null;
      return {
        stem: String(row.stem || "").trim(),
        options,
        correct_index: correct,
        explanation: String(row.explanation || "").trim() || "Review your notes on this topic.",
      };
    })
    .filter((row) => row?.stem);
}

export async function generateQuizQuestions(topic, chatJson) {
  if (typeof chatJson !== "function") return null;
  const raw = await chatJson({
    system:
      `You write medical-student MCQs. Return one JSON object only: {"questions":[...]}. ` +
      `Include exactly ${AVA_QUIZ_COUNT} questions. Each question has stem (string), options (array of exactly 4 strings), ` +
      `correct_index (0-3), explanation (string, shown after the student answers). ` +
      `Do not combine multiple questions into one stem. Educational only.`,
    userContent: `Topic: ${topic}`,
    temperature: 0.25,
  });
  if (!raw) return null;
  try {
    const questions = parseQuizJson(raw);
    return questions.length ? questions.slice(0, AVA_QUIZ_COUNT) : null;
  } catch {
    return null;
  }
}

export function startQuizSession(topic, questions) {
  return {
    topic,
    questions,
    current_index: 0,
    score: 0,
    phase: "asking",
    asked_at: new Date().toISOString(),
  };
}

export function gradeQuizAnswer(session, chosenIndex) {
  const index = Number(session.current_index) || 0;
  const question = session.questions[index];
  if (!question) return { done: true, session: null, feedback: "Quiz session ended." };
  const correct = chosenIndex === question.correct_index;
  if (correct) session.score = (Number(session.score) || 0) + 1;
  const feedback = {
    correct,
    explanation: question.explanation,
    correct_option: question.options[question.correct_index],
    chosen: question.options[chosenIndex] ?? "No option",
  };
  const nextIndex = index + 1;
  if (nextIndex >= session.questions.length) {
    return {
      done: true,
      session: null,
      feedback,
      summary: `Quiz complete: ${session.score}/${session.questions.length} correct.`,
    };
  }
  session.current_index = nextIndex;
  return { done: false, session, feedback };
}

export function formatQuizIntro(session) {
  const total = session.questions.length;
  return `Quiz on ${session.topic} — ${total} multiple-choice question${total === 1 ? "" : "s"}. Pick A–D below; answers are revealed after you submit.`;
}

export function formatQuestionBlock(session, index = session?.current_index || 0) {
  const question = session?.questions?.[index];
  if (!question) return "";
  const n = index + 1;
  const opts = question.options.map((opt, i) => `${String.fromCharCode(65 + i)}. ${opt}`).join("\n");
  return `Question ${n} of ${session.questions.length}:\n${question.stem}\n\n${opts}`;
}

export function formatQuizFeedback(feedback, session) {
  const verdict = feedback.correct ? "Correct." : `Not quite. The best answer is: ${feedback.correct_option}.`;
  const lines = [`${verdict} ${feedback.explanation}`];
  if (session) lines.push(`\n${formatQuestionBlock(session)}`);
  return lines.join("\n");
}