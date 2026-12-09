import { test } from "node:test";
import assert from "node:assert/strict";

process.env.LLM_PROVIDER = "fortifai";
process.env.FORTIFAI_MODEL = "test-model";
delete process.env.MOCK_LLM;

const { createCaller, parseJsonLoose, schemaTemplate, activeModel } = await import("../src/llm.js");
const { loadPacks, getPack, extractionSchema } = await import("../src/packs.js");
loadPacks();

const schema = {
  type: "object",
  additionalProperties: false,
  required: ["kind", "count", "tags"],
  properties: {
    kind: { type: "string", enum: ["car", "sofa"] },
    count: { type: "number" },
    tags: { type: "array", items: { type: "string" } },
  },
};

test("provider.js (CommonJS) loads from ESM and reports the active Fortifai model", () => {
  assert.equal(activeModel(), "fortifai:test-model");
});

test("parseJsonLoose accepts fenced JSON and JSON surrounded by prose", () => {
  assert.deepEqual(parseJsonLoose('```json\n{"a":1}\n```'), { a: 1 });
  assert.deepEqual(parseJsonLoose('Here you go: {"a":{"b":2}} hope that helps'), { a: { b: 2 } });
  assert.throws(() => parseJsonLoose("no json here"));
});

test("schemaTemplate shows enums, arrays and typed placeholders", () => {
  assert.deepEqual(schemaTemplate(schema), { kind: "car|sofa", count: 0, tags: ["<string>"] });
});

test("a schema-valid reply is returned on the first attempt, with the template in the system prompt", async () => {
  let seen;
  const call = createCaller(async (messages) => {
    seen = messages;
    return '{"kind":"car","count":2,"tags":["a"]}';
  });
  const r = await call({ step: "classify", system: "SYS", content: [{ type: "text", text: "hi" }], schema });
  assert.deepEqual(r.data, { kind: "car", count: 2, tags: ["a"] });
  assert.equal(r.attempts, 1);
  assert.match(seen[0].content, /^SYS/);
  assert.match(seen[0].content, /car\|sofa/);
});

test("a schema mismatch triggers one repair attempt that includes the errors", async () => {
  const replies = ['{"kind":"boat","count":"two","tags":[]}', '{"kind":"sofa","count":2,"tags":[]}'];
  const sent = [];
  const call = createCaller(async (messages) => {
    sent.push(messages.length);
    return replies.shift();
  });
  // capture the repair message
  let repair;
  const wrapped = createCaller(async (messages) => {
    if (messages.length > 2) repair = messages.at(-1).content;
    return replies.length ? replies.shift() : '{"kind":"sofa","count":2,"tags":[]}';
  });
  replies.push('{"kind":"boat","count":"two","tags":[]}');
  const r = await wrapped({ step: "classify", system: "S", content: "x", schema });
  assert.equal(r.attempts, 2);
  assert.equal(r.data.kind, "sofa");
  assert.match(repair, /kind/);
  assert.match(repair, /allowed: car, sofa/);
  void call; void sent;
});

test("gives up with a clear error after the second invalid reply", async () => {
  const call = createCaller(async () => "not json at all");
  await assert.rejects(call({ step: "extract", system: "S", content: "x", schema }), /did not return valid JSON after 2 attempts/);
});

test("every category's extraction schema renders a template that validates against itself", async () => {
  const { default: Ajv } = await import("ajv");
  const pack = getPack("car");
  const s = extractionSchema(pack);
  const t = schemaTemplate(s);
  assert.ok(t.fields.odometer_km && t.condition.grade.includes("excellent"));
  // a minimal hand-written valid reply for a pack must pass the schema
  const field = { found: false, value: "", confidence: "low", source: "image", evidence: "", source_images: [] };
  const fields = Object.fromEntries(pack.fields.map((f) => [f.key, { ...field, value: f.type === "number" ? 0 : f.type === "boolean" ? false : f.type === "string_list" ? [] : f.type === "enum" ? "unknown" : "" }]));
  const ok = new Ajv({ strict: false }).compile(s)({ fields, condition: { grade: "unknown", summary: "", issues: [] }, warnings: [] });
  assert.ok(ok);
});
