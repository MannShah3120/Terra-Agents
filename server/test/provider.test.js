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

test("model picker: lists Gemini, Fortifai and Claude with their models, and switches provider + model", () => {
  process.env.LLM_PROVIDER = "fortifai";
  delete process.env.GEMINI_MODEL;
  process.env.ANTHROPIC_API_KEY = "a";
  try {
    const list = provider.listProviders();
    assert.deepEqual(list.map((p) => p.id).sort(), ["claude", "fortifai", "gemini"]);
    assert.equal(list.find((p) => p.id === "fortifai").active, true);
    assert.ok(list.find((p) => p.id === "gemini").models.some((m) => m.id === "gemini-3.5-flash"));
    assert.ok(list.find((p) => p.id === "claude").models.length >= 3);

    provider.selectModel("gemini", "gemini-3.5-flash");
    assert.equal(provider.getPrimaryConfig().name, "gemini");
    assert.equal(provider.getPrimaryConfig().model, "gemini-3.5-flash");
    assert.equal(provider.listProviders().find((p) => p.id === "gemini").active, true);

    provider.selectModel("claude"); // no model given -> that provider's default
    assert.equal(provider.getPrimaryConfig().name, "claude");

    assert.throws(() => provider.selectModel("gemini", "not-a-model"), /not one of the Gemini models/);
    assert.throws(() => provider.selectModel("groq"), /Unknown provider/);
    assert.throws(() => provider.selectModel("nope"), /Unknown provider|not one of/);
    delete process.env.GEMINI_API_KEY;
    assert.throws(() => provider.selectModel("gemini"), /no API key/);
  } finally {
    provider.selectModel(null);
    delete process.env.ANTHROPIC_API_KEY;
  }
  assert.equal(provider.getPrimaryConfig().name, "fortifai"); // back to .env
});

test("a <PROVIDER>_MODELS env list adds selectable models", () => {
  process.env.GEMINI_MODELS = "gemini-x, gemini-y";
  try {
    const ids = provider.listProviders().find((p) => p.id === "gemini").models.map((m) => m.id);
    assert.ok(ids.includes("gemini-x") && ids.includes("gemini-y"));
  } finally {
    delete process.env.GEMINI_MODELS;
  }
});

test("Claude gets photos as image blocks; text-only chats stay plain strings", () => {
  const photo = { type: "image_url", image_url: { url: "data:image/jpeg;base64,QUJD" } };
  const { system, messages } = provider.formatMessagesForClaude([
    { role: "system", content: "be brief" },
    { role: "user", content: [{ type: "text", text: "what is this?" }, photo] },
  ]);
  assert.equal(system, "be brief");
  assert.deepEqual(messages[0].content, [
    { type: "text", text: "what is this?" },
    { type: "image", source: { type: "base64", media_type: "image/jpeg", data: "QUJD" } },
  ]);

  const plain = provider.formatMessagesForClaude([
    { role: "user", content: "a" },
    { role: "user", content: "b" },
    { role: "assistant", content: "c" },
  ]).messages;
  assert.deepEqual(plain, [{ role: "user", content: "a\n\nb" }, { role: "assistant", content: "c" }]);

  const mixed = provider.formatMessagesForClaude([{ role: "user", content: "a" }, { role: "user", content: [photo] }]).messages;
  assert.equal(mixed.length, 1);
  assert.deepEqual(mixed[0].content.map((b) => b.type), ["text", "image"]);
});
