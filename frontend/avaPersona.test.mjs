import assert from "node:assert/strict";
import { avaStudyTutorPolicy, avaSystemPrompt } from "./avaPersona.mjs";

const chat = avaSystemPrompt({ full_name: "Test", institution: "College", course_year: "Y3" }, { channel: "chat" });
assert.match(chat, /Do not ask clarifying questions/i);
assert.match(chat, /definition or specific information/i);
assert.match(avaStudyTutorPolicy("chat"), /## Quick answer/i);

const voice = avaSystemPrompt({ full_name: "Test", institution: "College", course_year: "Y3" }, { channel: "voice" });
assert.match(voice, /Do not ask clarifying questions/i);

console.log("avaPersona.test.mjs: ok");