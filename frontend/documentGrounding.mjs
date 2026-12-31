/**
 * Grounded document Q&A: retrieve relevant chunks, model outputs claims with quotes,
 * drop any claim whose quote is not a literal substring of the retrieved chunk.
 */
import { looksLikeBinaryLeakInText } from "./avaContentGuard.mjs";
import { pageLabelForChunk } from "./lecturePages.mjs";
import { normalizeExtractedDocumentText, normalizeForQuoteMatch } from "./documentTextNormalize.mjs";
import { isLabReportFollowUpQuestion } from "./studyMaterial.mjs";

const CHUNK_CHARS = 780;
const CHUNK_OVERLAP = 120;
const TOP_K = 3;
const MIN_BEST_SCORE = 0.08;
const MIN_HIT_SCORE = 0.1;

const STOP = new Set(
  "a an the and or but if in on at to for of is are was were be been being have has had do does did will would can could should may might from with about into than that this these those it its as by not".split(
    " ",
  ),
);

const ABSTAIN =
  "I could not find enough in this document to answer that safely. Try rephrasing, naming a heading from the file, or ask for an overview of a section that appears in the PDF.";

export const DOCUMENT_UNAVAILABLE =
  "I don't have readable text for that uploaded file in this chat. Please attach the PDF again (paperclip), wait for it to load, then ask your question — I'll answer only from that document.";

export const STUDENT_SIMPLE_MARKER = "[[STUDENT_SIMPLE_EXPLANATION]]";

const CLAIM_BASE =
  "You answer medical study questions using ONLY the numbered source chunks. " +
  'Return one JSON object and nothing else. Shape: {"claims":[{"text":"...","source_index":1,"quote":"...","term":"...","plain":"...","clinical":"...","exam":"..."}]}. ' +
  "Rules: source_index matches a chunk number. quote MUST be copied exactly from that chunk (contiguous words). " +
  "Never add facts beyond the quote. Use short sentences. " +
  "text = one precise study sentence. plain = simpler explanation in different words (not a copy of text). " +
  "exam = one distinct high-yield board/USMLE-style pearl (not a copy of text or plain). " +
  "term = main medical term when present. clinical = one-line why it matters clinically when supported. " +
  "Each field must add new information. At most 4 claims. No duplicate ideas. If chunks do not contain the answer, return {\"claims\":[]}.";

const CLAIM_SYSTEM = `${CLAIM_BASE} Write for a typical clinical-year medical student.`;

const CLAIM_SYSTEM_SIMPLE =
  `${CLAIM_BASE} Junior medical student audience: everyday words only. ` +
  "You MUST fill plain, clinical, and exam on every claim when the quote supports it — they must be different sentences. " +
  "plain = ELI5; clinical = why doctors care; exam = one testable pearl.";

const CLAIM_SYSTEM_LAB =
  `${CLAIM_BASE} The student asks about lab/blood-report interpretation (deficiencies, abnormal values, what the results suggest). ` +
  "Do NOT write a generic report summary. Each claim must name a specific test/marker and value or flag (low/high/abnormal) from the quote. " +
  "When they ask what deficiency or abnormality applies, list only findings supported by the quotes.";

/** Strip mobile/app markers and isolate the retrieval question. */
export function parseStudentQuestion(raw) {
  let question = compactWhitespace(raw);
  let simple = false;
  if (question.startsWith(STUDENT_SIMPLE_MARKER)) {
    simple = true;
    question = compactWhitespace(question.slice(STUDENT_SIMPLE_MARKER.length));
  }
  const studentMatch = /^Student question:\s*([\s\S]*?)(?:\n\n|$)/i.exec(question);
  if (studentMatch) {
    question = compactWhitespace(studentMatch[1]);
  }
  const sectionOnly = isSectionOnlyAnalyserQuestion(question);
  const overview =
    !sectionOnly &&
    (/^Provide a document overview/i.test(question) || isDocumentOverviewQuestion(question));
  const labInterpretation =
    isLabReportFollowUpQuestion(question) &&
    !overview &&
    !isDocumentOverviewQuestion(question);
  return { question, simple, overview, sectionOnly, labInterpretation };
}

/** Broad document-summary / structure questions — use spread retrieval, not keyword-only scoring. */
/** Mobile/web analyser chips ask for one section only — not the full overview pipeline. */
export function isSectionOnlyAnalyserQuestion(question) {
  const q = String(question || "").trim();
  if (!q) return false;
  return /\b(write only|return only)\b/i.test(q) || /\bdo not include\b/i.test(q);
}

export function isDocumentOverviewQuestion(question) {
  const q = String(question || "").trim();
  if (!q) return false;
  if (isSectionOnlyAnalyserQuestion(q)) return false;
  if (/^Provide a document overview/i.test(q)) return true;
  return /\b(summar(?:y|ize|ise)|overview|brief\s+description|roadmap|outline|structure|table\s+of\s+contents|key\s+findings?|important\s+concepts|what\s+does\s+(?:this|the|my)\s+report|report\s+tell|explain\s+(?:the\s+)?findings?|each\s+section|walk\s+me\s+through)\b/i.test(
    q,
  );
}

function compactWhitespace(text) {
  return String(text || "")
    .replace(/\s+/g, " ")
    .trim();
}

function paragraphBody(text) {
  return String(text || "")
    .split(/\n{2,}/)
    .map((part) => part.replace(/\s*\n\s*/g, " ").replace(/\s+/g, " ").trim())
    .filter(Boolean)
    .join("\n\n");
}

function keywords(question) {
  return [
    ...new Set(
      compactWhitespace(question)
        .toLowerCase()
        .replace(/[^a-z0-9\s-]/g, " ")
        .split(/\s+/)
        .filter((w) => w.length > 2 && !STOP.has(w)),
    ),
  ];
}

export function chunkDocumentText(raw) {
  const text = normalizeExtractedDocumentText(raw);
  if (!text) return [];
  const paragraphs = text.split(/\n{2,}/).map((p) => p.trim()).filter(Boolean);
  const chunks = [];
  let buffer = "";

  function flush() {
    const piece = paragraphBody(buffer);
    if (piece.length >= 40) chunks.push(piece);
    buffer = "";
  }

  for (const para of paragraphs.length ? paragraphs : [text]) {
    if (!buffer) {
      buffer = para;
    } else if (`${buffer} ${para}`.length <= CHUNK_CHARS) {
      buffer = `${buffer}\n\n${para}`;
    } else {
      flush();
      buffer = para;
    }
    while (buffer.length > CHUNK_CHARS) {
      const slice = buffer.slice(0, CHUNK_CHARS);
      chunks.push(slice);
      buffer = buffer.slice(CHUNK_CHARS - CHUNK_OVERLAP);
    }
  }
  flush();
  if (!chunks.length && text) chunks.push(text.slice(0, CHUNK_CHARS));
  return chunks.map((body, index) => {
    const page = pageLabelForChunk(body);
    return { index, text: body, ...(page != null ? { page } : {}) };
  });
}

function labChunkSignal(chunkText) {
  const lower = String(chunkText || "").toLowerCase();
  let score = 0;
  if (/\b(low|high|deficien|abnormal|below|above|decreased|increased|reference|range|critical)\b/.test(lower)) score += 0.35;
  if (/\b(ha?emoglobin|hgb|hb|ferritin|vitamin|mcv|mch|platelet|wbc|rbc|glucose|hba1c|creatinine|bilirubin)\b/.test(lower)) {
    score += 0.25;
  }
  if (/\d+(\.\d+)?\s*(g\/dl|mg\/dl|mmol\/l|µmol|umol|u\/l|iu\/l|10\^?\d*%|x10)/i.test(chunkText)) score += 0.3;
  return score;
}

export function scoreChunk(question, chunkText) {
  const keys = keywords(question);
  if (!keys.length) return 0.05;
  const lower = chunkText.toLowerCase();
  let hits = 0;
  for (const key of keys) {
    if (lower.includes(key)) hits += 1;
  }
  const density = hits / keys.length;
  const lengthPenalty = Math.min(1, chunkText.length / 200);
  let score = density * 0.85 + lengthPenalty * 0.15;
  if (isLabReportFollowUpQuestion(question)) score += labChunkSignal(chunkText);
  return score;
}

function spreadOverviewChunks(chunks, topK) {
  if (!chunks.length) return [];
  if (chunks.length <= topK) return chunks.map((c, i) => ({ ...c, score: 1 - i * 0.05 }));
  const indices = new Set([0, Math.floor(chunks.length / 3), Math.floor((2 * chunks.length) / 3), chunks.length - 1]);
  const picked = [...indices].sort((a, b) => a - b);
  while (picked.length < topK && picked.length < chunks.length) {
    const next = picked.length;
    picked.push(Math.min(chunks.length - 1, Math.floor((next * chunks.length) / (topK + 1))));
  }
  return [...new Set(picked)]
    .slice(0, topK)
    .map((index, ordinal) => ({ ...chunks[index], score: Math.max(0.5, 1 - ordinal * 0.08) }));
}

export function retrieveChunks(question, extractedText, { topK = TOP_K, overview = false } = {}) {
  const chunks = chunkDocumentText(extractedText);
  if (!chunks.length) {
    return { hits: [], abstain: true, reason: "empty_document" };
  }
  const useOverview =
    overview || (isDocumentOverviewQuestion(question) && !isSectionOnlyAnalyserQuestion(question));
  if (useOverview) {
    const hits = spreadOverviewChunks(chunks, topK);
    return { hits, abstain: false, reason: null };
  }
  const scored = chunks
    .map((chunk) => ({ ...chunk, score: scoreChunk(question, chunk.text) }))
    .sort((left, right) => right.score - left.score);
  const best = scored[0]?.score ?? 0;
  if (best < MIN_BEST_SCORE) {
    if (isLabReportFollowUpQuestion(question)) {
      const labScored = chunks
        .map((chunk) => ({ ...chunk, score: labChunkSignal(chunk.text) }))
        .sort((left, right) => right.score - left.score);
      const labHits = labScored.filter((row) => row.score >= 0.2).slice(0, topK);
      if (labHits.length) return { hits: labHits, abstain: false, reason: "lab_signal" };
    }
    const fallback = spreadOverviewChunks(chunks, Math.min(3, topK));
    if (fallback.length) return { hits: fallback, abstain: false, reason: "low_relevance_spread" };
    return { hits: [], abstain: true, reason: "low_relevance" };
  }
  const hits = scored.filter((row) => row.score >= MIN_HIT_SCORE).slice(0, topK);
  return { hits: hits.length ? hits : [scored[0]], abstain: false, reason: null };
}

export function quoteInSource(quote, sourceText) {
  const rawQ = String(quote || "");
  const rawSrc = String(sourceText || "");
  if (!rawQ.trim() || !rawSrc) return false;
  if (rawSrc.includes(rawQ)) return true;
  const q = normalizeForQuoteMatch(rawQ);
  const src = normalizeForQuoteMatch(rawSrc);
  if (!q || !src) return false;
  if (src.includes(q)) return true;
  return src.toLowerCase().includes(q.toLowerCase());
}

export function verifyClaims(claims, hits) {
  const byOrdinal = new Map(hits.map((h, i) => [i + 1, h]));
  const kept = [];
  const seen = new Set();

  for (const raw of claims || []) {
    if (!raw || typeof raw !== "object") continue;
    const text = compactWhitespace(raw.text);
    const quote = compactWhitespace(raw.quote);
    const sourceIndex = Number(raw.source_index);
    if (!text || !quote || !Number.isFinite(sourceIndex)) continue;
    const hit = byOrdinal.get(sourceIndex);
    if (!hit) continue;
    if (!quoteInSource(quote, hit.text)) continue;
    const key = `${sourceIndex}:${quote.toLowerCase()}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const term = compactWhitespace(raw.term);
    const plain = compactWhitespace(raw.plain);
    const clinical = compactWhitespace(raw.clinical);
    const exam = compactWhitespace(raw.exam);
    kept.push({
      text,
      quote,
      source_index: sourceIndex,
      chunk_index: hit.index,
      page: hit.page ?? pageLabelForChunk(hit.text),
      score: hit.score,
      ...(term ? { term } : {}),
      ...(plain ? { plain } : {}),
      ...(clinical ? { clinical } : {}),
      ...(exam ? { exam } : {}),
    });
  }
  return kept;
}

export function localClaimsFromHits(question, hits) {
  const keys = keywords(question);
  const claims = [];
  for (const hit of hits.slice(0, 2)) {
    const sentences = hit.text.split(/(?<=[.!?])\s+/).map((s) => s.trim()).filter(Boolean);
    const ranked = sentences
      .map((sentence) => {
        const lower = sentence.toLowerCase();
        const score = keys.reduce((n, k) => n + (lower.includes(k) ? 1 : 0), 0);
        return { sentence, score };
      })
      .sort((a, b) => b.score - a.score);
    const pick = (ranked[0]?.score ? ranked.filter((r) => r.score > 0) : ranked).slice(0, 2);
    for (const row of pick) {
      const quote = row.sentence.slice(0, 320);
      if (!quoteInSource(quote, hit.text)) continue;
      const sentence = row.sentence.slice(0, 500);
      const plain = firstSentences(sentence, 1);
      claims.push({
        text: sentence,
        quote,
        plain: plain !== sentence ? plain : undefined,
        source_index: hits.indexOf(hit) + 1,
        chunk_index: hit.index,
        page: hit.page ?? pageLabelForChunk(hit.text),
        score: hit.score,
      });
    }
  }
  return claims.slice(0, 4);
}

function parseClaimsJson(text) {
  const raw = String(text || "").trim();
  const start = raw.indexOf("{");
  const end = raw.lastIndexOf("}");
  if (start < 0 || end <= start) return [];
  try {
    const data = JSON.parse(raw.slice(start, end + 1));
    return Array.isArray(data?.claims) ? data.claims : [];
  } catch {
    return [];
  }
}

function uniqueClaims(verified) {
  const seen = new Set();
  const out = [];
  for (const claim of verified || []) {
    const key = claim.text.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(claim);
  }
  return out;
}

function firstSentences(text, maxSentences = 3) {
  const parts = String(text || "")
    .split(/(?<=[.!?])\s+/)
    .map((s) => s.trim())
    .filter(Boolean);
  return parts.slice(0, maxSentences).join(" ").trim();
}

function claimBullet(claim, { simple } = {}) {
  const term = claim.term?.trim();
  const plain = claim.plain?.trim();
  if (term && plain) {
    return `- **${term}** — ${plain}`;
  }
  if (plain && simple) {
    return `- ${plain}`;
  }
  let line = claim.text?.trim() || "";
  if (line.length > 220) {
    line = firstSentences(line, 2) || line.slice(0, 200).trim();
  }
  return line ? `- ${line}` : "";
}

function normalizeForDedupe(text) {
  return String(text || "")
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function isNearDuplicate(a, b) {
  if (!a || !b) return false;
  const left = normalizeForDedupe(a);
  const right = normalizeForDedupe(b);
  if (!left || !right) return false;
  if (left === right) return true;
  const shorter = left.length < right.length ? left : right;
  const longer = shorter === left ? right : left;
  return longer.includes(shorter) && shorter.length >= 24;
}

function quickAnswerText(claims) {
  const parts = claims
    .slice(0, 2)
    .map((c) => c.plain?.trim() || firstSentences(c.text, 1))
    .filter(Boolean);
  return firstSentences(parts.join(" "), 3);
}

function explainedSimplyBullets(claims, quickText) {
  const bullets = [];
  const seen = new Set();
  for (const claim of claims) {
    let line = "";
    if (claim.term?.trim() && claim.plain?.trim()) {
      line = `- **${claim.term.trim()}** — ${claim.plain.trim()}`;
    } else if (claim.plain?.trim()) {
      line = `- ${claim.plain.trim()}`;
    } else if (claim.clinical?.trim() && !isNearDuplicate(claim.clinical, quickText)) {
      line = `- ${claim.clinical.trim()}`;
    } else if (claim.text?.trim() && !isNearDuplicate(claim.text, quickText)) {
      line = `- ${firstSentences(claim.text, 2)}`;
    }
    if (!line) continue;
    const key = normalizeForDedupe(line);
    if (seen.has(key)) continue;
    seen.add(key);
    bullets.push(line);
  }
  return bullets.join("\n");
}

function examPearlsForSimple(claims, plainLines, what) {
  let exam = examBullets(claims, { avoid: [] });
  if (exam) return exam;
  const lines = [];
  const seen = new Set();
  for (const claim of claims) {
    const term = claim.term?.trim();
    const gist = firstSentences(claim.plain?.trim() || claim.text, 1);
    if (term && gist) {
      const line = `- **${term}**: high-yield — ${gist}`;
      const key = normalizeForDedupe(line);
      if (!seen.has(key)) {
        seen.add(key);
        lines.push(line);
      }
    } else if (claim.exam?.trim()) {
      lines.push(`- ${claim.exam.trim()}`);
    } else if (gist) {
      lines.push(`- Remember: ${gist}`);
    }
    if (lines.length >= 4) break;
  }
  if (!lines.length && plainLines.length) {
    for (const raw of plainLines.slice(0, 3)) {
      const text = raw.replace(/^\s*-\s*/, "").replace(/\*\*/g, "").trim();
      if (!text) continue;
      lines.push(`- Exam tip: ${firstSentences(text, 1)}`);
    }
  }
  if (!lines.length && what) {
    lines.push(`- Exam tip: ${firstSentences(what, 2)}`);
  }
  return lines.join("\n");
}

function examBullets(claims, { avoid = [] } = {}) {
  const lines = [];
  const seen = new Set();
  const blocked = avoid.map(normalizeForDedupe).filter(Boolean);

  const blockedBy = (candidate) => {
    const key = normalizeForDedupe(candidate);
    if (!key || seen.has(key)) return true;
    return blocked.some((b) => isNearDuplicate(key, b));
  };

  for (const claim of claims) {
    const exam = claim.exam?.trim();
    if (exam && !blockedBy(exam)) {
      seen.add(normalizeForDedupe(exam));
      lines.push(`- ${exam}`);
      continue;
    }
    const term = claim.term?.trim();
    const plain = claim.plain?.trim() || firstSentences(claim.text, 1);
    if (term && plain) {
      const pearl = `Board pearl — ${term}: ${firstSentences(plain, 1)}`;
      if (!blockedBy(pearl)) {
        seen.add(normalizeForDedupe(pearl));
        lines.push(`- ${pearl}`);
      }
    }
    if (lines.length >= 4) break;
  }
  return lines.join("\n");
}

function clinicalSection(claims) {
  const lines = [];
  const seen = new Set();
  for (const claim of claims) {
    const clinical = claim.clinical?.trim();
    if (!clinical) continue;
    const key = clinical.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    lines.push(`- ${clinical}`);
  }
  return lines.join("\n");
}

function comparisonTable(claims) {
  const rows = claims.filter((c) => c.term && c.plain && c.term.toLowerCase() !== c.plain.toLowerCase());
  if (rows.length < 2 || rows.length > 4) return "";
  const header = "| Term | In simple words |\n| --- | --- |";
  const body = rows
    .slice(0, 4)
    .map((c) => `| ${c.term.replace(/\|/g, "\\|")} | ${c.plain.replace(/\|/g, "\\|")} |`)
    .join("\n");
  return `${header}\n${body}`;
}

export function formatSectionOnlyAnswer(verified) {
  const claims = uniqueClaims(verified);
  if (!claims.length) return ABSTAIN;
  return claims
    .map((c) => claimBullet(c, { simple: true }))
    .filter(Boolean)
    .join("\n")
    .trim();
}

/** Simple-explanation chip: four roles, no repeated "Quick answer" block. */
export function formatSimpleExplanationAnswer(verified, hits) {
  const claims = uniqueClaims(verified);
  if (!claims.length) return ABSTAIN;

  const lead = claims[0];
  const what =
    lead.plain?.trim() ||
    (lead.term ? `${lead.term} is ${firstSentences(lead.text, 1).toLowerCase()}` : firstSentences(lead.text, 2));

  const plainLines = [];
  const plainSeen = new Set([normalizeForDedupe(what)]);
  for (const claim of claims) {
    if (claim.term?.trim() && claim.plain?.trim()) {
      const line = `- **${claim.term.trim()}** — ${claim.plain.trim()}`;
      const key = normalizeForDedupe(line);
      if (plainSeen.has(key)) continue;
      plainSeen.add(key);
      plainLines.push(line);
      continue;
    }
    if (claim.plain?.trim() && !isNearDuplicate(claim.plain, what)) {
      const line = `- ${claim.plain.trim()}`;
      const key = normalizeForDedupe(line);
      if (plainSeen.has(key)) continue;
      plainSeen.add(key);
      plainLines.push(line);
    }
  }

  const clinicalLines = [];
  const clinSeen = new Set();
  for (const claim of claims) {
    const line = claim.clinical?.trim();
    if (!line || isNearDuplicate(line, what)) continue;
    const key = normalizeForDedupe(line);
    if (clinSeen.has(key)) continue;
    clinSeen.add(key);
    clinicalLines.push(`- ${line}`);
  }
  if (!clinicalLines.length) {
    for (const claim of claims.slice(1, 3)) {
      const bit = claim.plain?.trim() || (claim.text?.trim() ? firstSentences(claim.text, 1) : "");
      if (!bit || isNearDuplicate(bit, what)) continue;
      const key = normalizeForDedupe(bit);
      if (clinSeen.has(key)) continue;
      clinSeen.add(key);
      clinicalLines.push(`- ${bit}`);
    }
  }

  const exam = examPearlsForSimple(claims, plainLines, what);

  const lines = ["## What it is", what];
  if (plainLines.length) {
    lines.push("", "## In plain words", plainLines.join("\n"));
  }
  if (clinicalLines.length) {
    lines.push("", "## Why it matters clinically", clinicalLines.join("\n"));
  }
  lines.push("", "## Remember for exams", exam || `- Recall the main idea: ${firstSentences(what, 1)}`);
  if (lead.quote) {
    lines.push("", "## From your document", `> “${normalizeForQuoteMatch(lead.quote)}”`);
  }
  lines.push(
    "",
    `_Based on ${hits.length} passage${hits.length === 1 ? "" : "s"} from your upload. Study aid only — not clinical advice._`,
  );
  return lines.join("\n").trim();
}

export function formatLabInterpretationAnswer(verified, hits) {
  const claims = uniqueClaims(verified);
  if (!claims.length) return ABSTAIN;

  const findingLines = claims
    .map((c) => {
      const label = c.term?.trim() || firstSentences(c.text, 1);
      const detail = c.plain?.trim() || c.text?.trim();
      return detail ? `- **${label}** — ${detail}` : `- ${c.text}`;
    })
    .join("\n");

  const valueLines = claims
    .map((c, index) => {
      const pageLoc = c.page != null && c.page !== "" ? `, p. ${c.page}` : "";
      const loc = Number.isFinite(c.chunk_index) ? ` (passage ${c.chunk_index + 1}${pageLoc})` : "";
      return `> [${index + 1}]${loc} “${normalizeForQuoteMatch(c.quote)}”`;
    })
    .join("\n\n");

  const lines = [
    "## Findings from your report",
    findingLines,
    "",
    "## Values in the document",
    valueLines,
    "",
    `_Based on ${hits.length} passage${hits.length === 1 ? "" : "s"} from your upload. Study aid only — not clinical advice for a specific patient._`,
  ];
  return lines.join("\n").trim();
}

export function formatStudentAnswer(verified, hits, { simple = false, overview = false, compact = false } = {}) {
  const claims = uniqueClaims(verified);
  if (!claims.length) return ABSTAIN;

  if (overview) {
    const summaryText = firstSentences(claims.map((c) => c.text).join(" "), 3);
    const findingBullets = claims
      .slice(0, 5)
      .map((c) => claimBullet(c, { simple }))
      .filter(Boolean)
      .join("\n");
    const conceptBullets = claims
      .map((c) => {
        if (c.term && c.plain) return `- **${c.term}**: ${c.plain}`;
        return claimBullet(c, { simple });
      })
      .filter(Boolean)
      .slice(0, 6)
      .join("\n");
    const exam = examBullets(claims);
    const lines = [
      "## Summary",
      summaryText || claims[0].text,
      "",
      "## Key findings",
      findingBullets || `- ${claims[0].text}`,
      "",
      "## Important concepts",
      conceptBullets || findingBullets || `- ${claims[0].text}`,
    ];
    if (exam) {
      lines.push("", "## Key takeaways & exam points", exam);
    }
    lines.push("", "## Supporting excerpts from your document", "");
    claims.forEach((claim, index) => {
      const pageLoc = claim.page != null && claim.page !== "" ? `, p. ${claim.page}` : "";
      const loc = Number.isFinite(claim.chunk_index) ? ` (passage ${claim.chunk_index + 1}${pageLoc})` : pageLoc ? ` (${pageLoc.trim()})` : "";
      lines.push(`> [${index + 1}]${loc} “${normalizeForQuoteMatch(claim.quote)}”`, "");
    });
    lines.push(
      `_Based on ${hits.length} passage${hits.length === 1 ? "" : "s"} from your upload (${claims.length} verified point${claims.length === 1 ? "" : "s"}). Study aid only — not clinical advice._`,
    );
    return lines.join("\n").trim();
  }

  const quick = quickAnswerText(claims) || firstSentences(claims[0]?.text, 2) || claims[0].text;
  const explainBullets = explainedSimplyBullets(claims, quick) || claims.map((c) => claimBullet(c, { simple })).filter(Boolean).join("\n");
  const clinical = compact ? "" : clinicalSection(claims);
  const exam = examBullets(claims, { avoid: [quick, explainBullets] });
  const table = simple || compact ? "" : comparisonTable(claims);
  const excerptClaims = compact ? claims.slice(0, 2) : claims.slice(0, 3);

  const lines = ["## Quick answer", quick, "", "## Explained simply", explainBullets];
  if (clinical && !isNearDuplicate(clinical, quick)) {
    lines.push("", "## Clinical context", clinical);
  }
  if (table) {
    lines.push("", "## Terms at a glance", table);
  }
  if (exam) {
    lines.push("", "## Key takeaways & exam points", exam);
  }
  lines.push("", "## Supporting excerpts from your document", "");
  excerptClaims.forEach((claim, index) => {
    const pageLoc = claim.page != null && claim.page !== "" ? `, p. ${claim.page}` : "";
    const loc = Number.isFinite(claim.chunk_index) ? ` (passage ${claim.chunk_index + 1}${pageLoc})` : pageLoc ? ` (${pageLoc.trim()})` : "";
    lines.push(`> [${index + 1}]${loc} “${normalizeForQuoteMatch(claim.quote)}”`, "");
  });
  lines.push(
    `_Based on ${hits.length} passage${hits.length === 1 ? "" : "s"} from your upload (${claims.length} verified point${claims.length === 1 ? "" : "s"}). Study aid only — not clinical advice._`,
  );
  return lines.join("\n").trim();
}

function retrievalTopK(parsed) {
  if (parsed.overview) return 4;
  if (parsed.labInterpretation) return 4;
  if (parsed.sectionOnly || parsed.simple) return 2;
  return TOP_K;
}

function claimMaxTokens(parsed) {
  if (parsed.overview) return 900;
  if (parsed.sectionOnly) return 320;
  if (parsed.simple) return 480;
  return 520;
}

function maxClaimsFor(parsed) {
  if (parsed.sectionOnly) return 3;
  if (parsed.simple) return 3;
  if (parsed.overview) return 4;
  return 4;
}

export async function answerFromSharedDocument({
  question,
  extractedText,
  openaiChat,
  temperature = 0,
}) {
  const parsed = parseStudentQuestion(question);
  const q = parsed.question;
  if (!q) return ABSTAIN;
  if (looksLikeBinaryLeakInText(extractedText)) {
    return (
      "This upload is audio or binary data, not readable lecture text. " +
      "Upload a PDF, DOCX, or text file — or upload audio/video so AVA can transcribe it first — then ask again."
    );
  }

  const topK = retrievalTopK(parsed);
  const { hits, abstain } = retrieveChunks(q, extractedText, { overview: parsed.overview, topK });
  if (abstain || !hits.length) return ABSTAIN;

  const sourcesBlock = hits
    .map((hit, ordinal) => {
      const pageHint = hit.page != null && hit.page !== "" ? `, page ${hit.page}` : "";
      return `[${ordinal + 1}] (chunk ${hit.index + 1}${pageHint}, score ${hit.score.toFixed(2)})\n${hit.text}`;
    })
    .join("\n\n");

  const claimSystem = parsed.labInterpretation
    ? CLAIM_SYSTEM_LAB
    : parsed.simple
      ? CLAIM_SYSTEM_SIMPLE
      : CLAIM_SYSTEM;
  const claimLimit = maxClaimsFor(parsed);
  const systemWithLimit = `${claimSystem} Return at most ${claimLimit} claims.`;

  let verified = [];
  if (openaiChat) {
    try {
      const raw = await openaiChat({
        system: systemWithLimit,
        userContent: `Sources:\n${sourcesBlock}\n\nQuestion: ${q}\n\nJSON:`,
        temperature,
        max_tokens: claimMaxTokens(parsed),
      });
      verified = verifyClaims(parseClaimsJson(raw), hits);
    } catch (err) {
      console.error("grounded document llm failed", err.message);
    }
  }

  if (!verified.length) {
    verified = verifyClaims(localClaimsFromHits(q, hits), hits);
  }

  if (!verified.length) return ABSTAIN;
  if (parsed.simple) {
    return formatSimpleExplanationAnswer(verified, hits);
  }
  if (parsed.sectionOnly) {
    return formatSectionOnlyAnswer(verified);
  }
  if (parsed.labInterpretation) {
    return formatLabInterpretationAnswer(verified, hits);
  }
  return formatStudentAnswer(verified, hits, {
    simple: false,
    overview: parsed.overview,
    compact: false,
  });
}

export { ABSTAIN as GROUNDED_DOCUMENT_ABSTAIN };