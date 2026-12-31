/**
 * Ava voice transcription via OpenAI Whisper (same stack as the Python student assistant).
 * Long lectures may be normalized or split with ffmpeg when available.
 */

import { spawn } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import ffmpegStatic from "ffmpeg-static";

const MAX_BYTES = 8 * 1024 * 1024;
const MAX_LECTURE_BYTES = 25 * 1024 * 1024;
const ALLOWED = new Set([".webm", ".mp3", ".wav", ".m4a", ".ogg", ".mp4", ".aac"]);

const HALLUCINATIONS = new Set([
  "thank you",
  "thanks for watching",
  "thank you for watching",
  "please subscribe",
  "bye",
  ".",
  "",
]);

function openaiConfigured() {
  return Boolean((process.env.OPENAI_API_KEY || process.env.LLM_API_KEY || "").trim());
}

function sniffAudioContainer(data) {
  if (!data?.length || data.length < 12) return null;
  if (data.toString("ascii", 0, 3) === "ID3") return { ext: ".mp3", mime: "audio/mpeg" };
  if (data[0] === 0x1a && data[1] === 0x45 && data[2] === 0xdf && data[3] === 0xa3) {
    return { ext: ".webm", mime: "audio/webm" };
  }
  if (data.toString("ascii", 0, 4) === "RIFF" && data.toString("ascii", 8, 12) === "WAVE") {
    return { ext: ".wav", mime: "audio/wav" };
  }
  if (data.toString("ascii", 0, 4) === "OggS") return { ext: ".ogg", mime: "audio/ogg" };
  if (data.toString("ascii", 4, 8) === "ftyp") return { ext: ".m4a", mime: "audio/mp4" };
  if (data[0] === 0xff && (data[1] & 0xe0) === 0xe0) return { ext: ".mp3", mime: "audio/mpeg" };
  return null;
}

function suffixOf(filename, contentType, data) {
  const sniffed = sniffAudioContainer(data);
  if (sniffed) return sniffed.ext;
  const fromName = String(filename || "").toLowerCase().match(/\.[a-z0-9]+$/)?.[0];
  if (fromName && ALLOWED.has(fromName)) return fromName;
  const type = String(contentType || "").toLowerCase();
  if (type.includes("webm")) return ".webm";
  if (type.includes("ogg")) return ".ogg";
  if (type.includes("wav")) return ".wav";
  if (type.includes("mpeg") || type.includes("mp3")) return ".mp3";
  if (type.includes("mp4") || type.includes("m4a")) return ".m4a";
  return ".webm";
}

function whisperErrorMessage(detail, status) {
  const raw = String(detail || "").trim();
  try {
    const parsed = JSON.parse(raw);
    const msg = String(parsed?.error?.message || "");
    if (/invalid file format/i.test(msg)) {
      return "That recording could not be read. Speak for at least 2–3 seconds, then tap stop. If it keeps failing, try Chrome or Safari and allow microphone access.";
    }
    if (msg) return msg.slice(0, 280);
  } catch {
  }
  return raw.slice(0, 280) || `Voice transcription failed (HTTP ${status})`;
}

/**
 * Transcribe a short audio clip. Returns plain text.
 * @param {Buffer} data
 * @param {{ filename?: string, contentType?: string, language?: string }} opts
 */
export async function transcribeClip(data, opts = {}) {
  return whisperTranscribe(data, opts, MAX_BYTES);
}

export function transcriptionConfigured() {
  return openaiConfigured();
}

function isUnusableTranscript(text) {
  const trimmed = String(text || "").trim();
  if (!trimmed) return true;
  const normalized = trimmed.toLowerCase().replace(/[.!?,]+$/g, "").trim();
  if (trimmed.length < 80 && HALLUCINATIONS.has(normalized)) return true;
  return false;
}

function formatVerboseTranscript(payload, timeOffsetSec = 0) {
  const segments = Array.isArray(payload?.segments) ? payload.segments : [];
  const lines = [];
  for (const segment of segments) {
    const spoken = String(segment?.text || "").replace(/\s+/g, " ").trim();
    if (!spoken) continue;
    const start = Number(segment?.start);
    if (Number.isFinite(start)) {
      const total = Math.max(0, Math.floor(start + timeOffsetSec));
      lines.push(`[${String(Math.floor(total / 60)).padStart(2, "0")}:${String(total % 60).padStart(2, "0")}] ${spoken}`);
    } else {
      lines.push(spoken);
    }
  }
  const plain = String(payload?.text || "")
    .replace(/\s+/g, " ")
    .trim();
  return lines.length ? lines.join("\n") : plain;
}

async function whisperTranscribe(data, opts, maxBytes) {
  if (!data?.length || data.length > maxBytes) {
    const err = new Error(
      maxBytes > MAX_BYTES
        ? "This lecture audio is too large to transcribe in one pass (max 25 MB per chunk)."
        : "Record a short clip under 8 MB.",
    );
    err.statusCode = 400;
    throw err;
  }
  if (data.length < 512) {
    const err = new Error("No clear audio was captured.");
    err.statusCode = 422;
    throw err;
  }
  if (!openaiConfigured()) {
    const err = new Error("Voice transcription is not available right now. Try again later.");
    err.statusCode = 503;
    throw err;
  }

  const key = (process.env.OPENAI_API_KEY || process.env.LLM_API_KEY || "").trim();
  const base = (process.env.OPENAI_BASE_URL || process.env.LLM_BASE_URL || "https://api.openai.com/v1").replace(/\/$/, "");
  const model = (process.env.WHISPER_MODEL || process.env.COMMUNITY_MODERATION_AI_TRANSCRIBE_MODEL || "whisper-1").trim();
  const requested = String(opts.language || "en").toLowerCase();
  const language = requested === "hi" || requested === "hinglish" ? "hi" : "en";
  const sniffed = sniffAudioContainer(data);
  const ext = suffixOf(opts.filename, opts.contentType, data);
  const filename = `lecture${ext}`;
  const mime =
    sniffed?.mime
    || opts.contentType
    || (ext === ".webm"
      ? "audio/webm"
      : ext === ".ogg"
        ? "audio/ogg"
        : ext === ".wav"
          ? "audio/wav"
          : ext === ".mp3"
            ? "audio/mpeg"
            : "audio/mp4");

  const form = new FormData();
  form.append("file", new Blob([data], { type: mime }), filename);
  form.append("model", model);
  if (requested !== "hinglish" && requested !== "auto") {
    form.append("language", language);
  }
  form.append("response_format", opts.verbose ? "verbose_json" : "json");
  form.append(
    "prompt",
    "Medical school lecture with anatomy, physiology, pathology, pharmacology, and clinical teaching.",
  );
  form.append("temperature", "0");

  const response = await fetch(`${base}/audio/transcriptions`, {
    method: "POST",
    headers: { authorization: `Bearer ${key}` },
    body: form,
  });
  if (!response.ok) {
    const detail = await response.text();
    const err = new Error(whisperErrorMessage(detail, response.status));
    err.statusCode = response.status >= 500 ? 502 : 400;
    throw err;
  }
  const payload = await response.json();
  const text = opts.verbose ? formatVerboseTranscript(payload, opts.timeOffsetSec || 0) : String(payload?.text || "").replace(/\s+/g, " ").trim();
  if (isUnusableTranscript(text)) {
    const err = new Error("No clear speech was found in that lecture recording.");
    err.statusCode = 422;
    throw err;
  }
  return text;
}

function ffmpegBinary() {
  const fromEnv = String(process.env.FFMPEG_PATH || "").trim();
  if (fromEnv) return fromEnv;
  if (ffmpegStatic) return ffmpegStatic;
  return "ffmpeg";
}

async function runFfmpeg(args) {
  return new Promise((resolve, reject) => {
    const proc = spawn(ffmpegBinary(), args, { stdio: ["ignore", "pipe", "pipe"] });
    let stderr = "";
    proc.stderr.on("data", (chunk) => {
      stderr += chunk;
    });
    proc.on("error", (err) => reject(err));
    proc.on("close", (code) => {
      if (code === 0) resolve();
      else reject(new Error(stderr.slice(-500) || `ffmpeg exited with code ${code}`));
    });
  });
}

async function whisperVerbosePayload(data, opts) {
  if (!data?.length || data.length > MAX_LECTURE_BYTES) {
    const err = new Error("Lecture audio chunk is too large for transcription.");
    err.statusCode = 400;
    throw err;
  }
  if (!openaiConfigured()) {
    const err = new Error("Voice transcription is not available right now. Try again later.");
    err.statusCode = 503;
    throw err;
  }

  const key = (process.env.OPENAI_API_KEY || process.env.LLM_API_KEY || "").trim();
  const base = (process.env.OPENAI_BASE_URL || process.env.LLM_BASE_URL || "https://api.openai.com/v1").replace(/\/$/, "");
  const model = (process.env.WHISPER_MODEL || process.env.COMMUNITY_MODERATION_AI_TRANSCRIBE_MODEL || "whisper-1").trim();
  const requested = String(opts.language || "en").toLowerCase();
  const language = requested === "hi" || requested === "hinglish" ? "hi" : "en";
  const ext = suffixOf(opts.filename, opts.contentType, data);
  const mime = ext === ".mp3" ? "audio/mpeg" : "audio/mp4";

  const form = new FormData();
  form.append("file", new Blob([data], { type: mime }), `chunk${ext}`);
  form.append("model", model);
  if (requested !== "hinglish" && requested !== "auto") {
    form.append("language", language);
  }
  form.append("response_format", "verbose_json");
  form.append(
    "prompt",
    "Medical school lecture with anatomy, physiology, pathology, pharmacology, and clinical teaching.",
  );
  form.append("temperature", "0");

  const response = await fetch(`${base}/audio/transcriptions`, {
    method: "POST",
    headers: { authorization: `Bearer ${key}` },
    body: form,
  });
  if (!response.ok) {
    const detail = await response.text();
    const err = new Error(whisperErrorMessage(detail, response.status));
    err.statusCode = response.status >= 500 ? 502 : 400;
    throw err;
  }
  return response.json();
}

async function transcribeLectureWithFfmpeg(data, opts) {
  const ext = suffixOf(opts.filename, opts.contentType, data);
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "ava-lecture-"));
  const input = path.join(root, `input${ext}`);
  const audio = path.join(root, "lecture.mp3");
  const segmentPattern = path.join(root, "segment_%03d.mp3");
  try {
    await fs.writeFile(input, data);
    await runFfmpeg(["-y", "-i", input, "-vn", "-ac", "1", "-ar", "16000", "-b:a", "32k", audio]);
    const stat = await fs.stat(audio);
    let parts = [audio];
    if (stat.size > MAX_LECTURE_BYTES) {
      await fs.unlink(audio).catch(() => {});
      await runFfmpeg([
        "-y",
        "-i",
        input,
        "-vn",
        "-f",
        "segment",
        "-segment_time",
        "600",
        "-ac",
        "1",
        "-ar",
        "16000",
        "-b:a",
        "32k",
        segmentPattern,
      ]);
      parts = (await fs.readdir(root))
        .filter((name) => /^segment_\d+\.mp3$/i.test(name))
        .sort()
        .map((name) => path.join(root, name));
    }
    if (!parts.length) return null;

    const lines = [];
    const segmentSeconds = 600;
    for (let index = 0; index < parts.length; index += 1) {
      const partPath = parts[index];
      const chunk = await fs.readFile(partPath);
      if (chunk.length < 512) continue;
      const offset = parts.length > 1 ? index * segmentSeconds : 0;
      const payload = await whisperVerbosePayload(chunk, opts);
      const chunkText = formatVerboseTranscript(payload, offset);
      if (chunkText.trim()) lines.push(chunkText);
    }
    const merged = lines.join("\n").trim();
    if (isUnusableTranscript(merged)) return null;
    return merged;
  } catch (err) {
    if (err?.code === "ENOENT") return null;
    throw err;
  } finally {
    await fs.rm(root, { recursive: true, force: true }).catch(() => {});
  }
}

/** Full lecture or long audio for Ava notes (Whisper; ffmpeg chunking when needed). */
export async function transcribeLectureAudio(data, opts = {}) {
  const canTryDirect = data.length <= MAX_LECTURE_BYTES;
  if (canTryDirect) {
    try {
      return await whisperTranscribe(data, { ...opts, verbose: true }, MAX_LECTURE_BYTES);
    } catch (err) {
      const retryable =
        err.statusCode === 400
        || /invalid file format|could not be read|too large/i.test(String(err.message || ""));
      if (!retryable) throw err;
    }
  }
  const chunked = await transcribeLectureWithFfmpeg(data, opts);
  if (chunked) return chunked;
  if (!canTryDirect) {
    const err = new Error(
      "This lecture file is too large to transcribe on the server. Try a shorter recording or MP3 under 25 MB.",
    );
    err.statusCode = 413;
    throw err;
  }
  const err = new Error("That lecture audio could not be transcribed. Try MP3 or M4A, or re-export the recording.");
  err.statusCode = 422;
  throw err;
}
