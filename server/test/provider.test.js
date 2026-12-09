import { test, beforeEach, after } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const axios = require("axios");
const provider = require("../ai/provider.js");

const originalPost = axios.post;
let sent;
axios.post = async (url, payload) => {
  sent = { url, payload };
  return { status: 200, data: { choices: [{ message: { content: '{"ok":true}' }, finish_reason: "stop" }], usage: {} } };
};
after(() => { axios.post = originalPost; });

const origLog = console.log;
beforeEach(() => {
  sent = undefined;
  for (const k of ["FORTIFAI_TEMPERATURE", "FORTIFAI_PRESENCE_PENALTY", "FORTIFAI_INSECURE_TLS"]) delete process.env[k];
  process.env.FORTIFAI_BEARER_TOKEN = "t";
  process.env.GROQ_API_KEY = "g";
  process.env.GEMINI_API_KEY = "k";
  console.log = () => {}; // runLLM is chatty
});
const run = async (llm, profile) => {
  process.env.LLM_PROVIDER = llm;
  await provider.runLLM([{ role: "user", content: "hi" }], { profile, maxTokens: 50 });
  console.log = origLog;
  return sent.payload;
};

test("Fortifai: temperature 0.1 and presence_penalty 0 for BOTH profiles", async () => {
  for (const profile of ["structured", "descriptive"]) {
    const p = await run("fortifai", profile);
    assert.equal(p.temperature, 0.1, profile);
    assert.equal(p.presence_penalty, 0, profile);
    assert.equal(p.top_p, 0.8); // unchanged
    assert.equal(p.top_k, 20); // unchanged vLLM params still sent
  }
});

test("Fortifai values can be tuned with env vars (including 0.0)", async () => {
  process.env.FORTIFAI_TEMPERATURE = "0";
  process.env.FORTIFAI_PRESENCE_PENALTY = "0.5";
  const p = await run("fortifai", "structured");
  assert.equal(p.temperature, 0);
  assert.equal(p.presence_penalty, 0.5);
});

test("Fortifai: a non-numeric env value falls back to the default", async () => {
  process.env.FORTIFAI_TEMPERATURE = "abc";
  assert.equal((await run("fortifai", "structured")).temperature, 0.1);
});

test("other providers keep their original sampling (Groq) or omit penalties (Gemini)", async () => {
  const groq = await run("groq", "descriptive");
  assert.equal(groq.temperature, 0.7);
  assert.equal(groq.presence_penalty, 1);
  const gem = await run("gemini", "descriptive");
  assert.equal(gem.temperature, 0.7);
  assert.equal("presence_penalty" in gem, false);
});
