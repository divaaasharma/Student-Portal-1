/** Knowledge graph derived on read from existing rows, so it needs no new storage. */
const RELATION = {
  learning_gap: "struggles_with", mastery: "mastered", knowledge_state: "studies", study_context: "studies",
  research_interest: "researched", research_reference: "read_about", clinical_case: "practised",
  clinical_reasoning: "reasoned_about", conversation_context: "discussed",
};

export function buildKnowledgeGraph({ studentId, memories, learning }) {
  const nodes = new Map([["student", { id: "student", type: "student", label: String(studentId) }]]);
  const edges = new Map();
  const node = (type, label) => {
    const id = `${type}:${String(label).toLowerCase()}`;
    if (!nodes.has(id)) nodes.set(id, { id, type, label });
    return id;
  };
  const link = (from, to, relation, extra = {}) => edges.set(`${from}|${relation}|${to}`, { from, to, relation, ...extra });
  for (const row of memories) {
    if (!RELATION[row.kind] || row.feedback === "incorrect") continue;
    const topic = node("topic", row.topic || row.subject);
    link("student", topic, RELATION[row.kind], { confidence: Number(row.confidence) });
    if (row.kind === "research_reference") link(topic, node("reference", row.subject), "supported_by");
    if (row.kind === "clinical_case") link(topic, node("case", row.subject), "exercised_in");
  }
  for (const [name, state] of Object.entries(learning?.topics || {})) {
    link("student", node("topic", name), "attempted", { mastery: Number(state.mastery) || 0, attempts: state.attempts || 0 });
  }
  return { nodes: [...nodes.values()], edges: [...edges.values()] };
}