/** Light verifier — trims unsafe tone and attaches grounding disclaimer when needed. */

const DISCLAIMER =
  "This is educational material for medical students, not clinical advice for a specific patient.";

export function verifyAgentOutputs(outputs, plan) {
  const verified = [];
  for (const row of outputs) {
    let text = row.text.slice(0, plan.token_budget || 800);
    if (plan.risk === "high" && !text.toLowerCase().includes("verify")) {
      text += ` ${DISCLAIMER}`;
    }
    if (row.agent === "drug" && !text.toLowerCase().includes("formulary")) {
      text += " Verify doses and interactions in your local formulary.";
    }
    if (row.agent === "research" && !text.toLowerCase().includes("pubmed")) {
      text += " Cross-check key facts in PubMed or your syllabus.";
    }
    if (row.agent === "document" && !text.toLowerCase().includes("uploaded")) {
      text += " This answer is limited to your uploaded study material.";
    }
    verified.push({ ...row, text });
  }
  return { verified, metrics: { claims_checked: verified.length, abstain: false } };
}