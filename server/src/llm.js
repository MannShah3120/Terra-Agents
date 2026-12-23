import Ajv from "ajv";
import provider from "../ai/provider.js"; // CommonJS module; see server/ai/package.json
import { config } from "./config.js";

/**
 * Structured-output call on top of provider.runLLM().
 *
 * runLLM() talks to whichever provider LLM_PROVIDER selects (Fortifai/Qwen by default, with the
 * Groq fallback it implements). Its JSON mode guarantees valid JSON but not OUR schema, so we:
 *   1. put a template of the expected JSON in the prompt,
 *   2. validate the reply against the JSON schema (Ajv),
 *   3. on a mismatch, send the errors back once and ask for a corrected object.
 */

export function activeModel() {
  const c = provider.getPrimaryConfig();
  return `${c.name}:${c.model}`;
}

/** Providers with their selectable models, and switching the running server to one (see provider.js). */
export const listProviders = () => provider.listProviders();
export const selectModel = (providerName, model) => provider.selectModel(providerName, model);

export function createCaller(run) {
  return async function callJson({ step, system, content, schema, maxTokens, profile = "structured", history = [] }) {
    if (config.mock) return mockCall(schema);

    const validate = new Ajv({ allErrors: true, strict: false }).compile(schema);
    const messages = [
      { role: "system", content: `${system}\n\n${outputInstruction(schema)}` },
      ...history, // earlier turns of a conversation (chat); the extraction steps have none
      { role: "user", content },
    ];

    const t0 = Date.now();
    let lastProblem = "";
    for (let attempt = 1; attempt <= config.llm.maxJsonAttempts; attempt++) {
      const text = await run(messages, { profile, maxTokens: maxTokens ?? config.llm.maxTokens[step] });

      let data;
      try {
        data = parseJsonLoose(text);
      } catch {
        lastProblem = "The reply was not valid JSON.";
        messages.push({ role: "assistant", content: text }, { role: "user", content: `${lastProblem} Reply with only the JSON object.` });
        continue;
      }

      if (validate(data)) return { data, model: activeModel(), elapsed_ms: Date.now() - t0, attempts: attempt };

      lastProblem = formatErrors(validate.errors);
      console.warn(`[llm:${step}] schema mismatch on attempt ${attempt}:\n${lastProblem}`);
      messages.push(
        { role: "assistant", content: text },
        { role: "user", content: `That JSON does not match the template:\n${lastProblem}\nReturn the complete corrected JSON object only.` },
      );
    }
    throw new Error(`Step "${step}" did not return valid JSON after ${config.llm.maxJsonAttempts} attempts: ${lastProblem}`);
  };
}

export const callJson = createCaller((messages, opts) => provider.runLLM(messages, opts));

// ---------------------------------------------------------------------------

/** Tolerates code fences and surrounding prose around a single JSON object. */
export function parseJsonLoose(text) {
  const t = String(text).trim().replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/, "");
  try {
    return JSON.parse(t);
  } catch {
    const a = t.indexOf("{");
    const b = t.lastIndexOf("}");
    if (a === -1 || b <= a) throw new Error("no JSON object found");
    return JSON.parse(t.slice(a, b + 1));
  }
}

/** Compact example of the expected output, derived from the JSON schema. */
export function schemaTemplate(s) {
  if (s.enum) return s.enum.join("|");
  switch (s.type) {
    case "object":
      return Object.fromEntries(Object.entries(s.properties).map(([k, v]) => [k, schemaTemplate(v)]));
    case "array":
      return [schemaTemplate(s.items)];
    case "string":
      return "<string>";
    case "boolean":
      return false;
    default:
      return 0; // number / integer
  }
}

function outputInstruction(schema) {
  return `OUTPUT FORMAT
Reply with exactly one JSON object and nothing else: no markdown, no commentary.
It must have the same keys and nesting as this template. Every key must be present.
- A value like "a|b|c" means choose exactly one of those words.
- "<string>" means any text; numbers and booleans must be real JSON numbers and booleans.
- An array shows one example item; return as many items as needed (an empty array if none).

${JSON.stringify(schemaTemplate(schema), null, 1)}`;
}

function formatErrors(errors = []) {
  return errors.slice(0, 12).map((e) => `- ${e.instancePath || "(root)"} ${e.message}${e.params?.allowedValues ? ` (allowed: ${e.params.allowedValues.join(", ")})` : ""}`).join("\n");
}

// ---- mock mode: schema-shaped fake data, no network ------------------------

function mockCall(schema) {
  return { data: fake(schema), model: "mock", elapsed_ms: 0, attempts: 1 };
}

function fake(s) {
  if (s.enum) return s.enum[0];
  switch (s.type) {
    case "object":
      return Object.fromEntries(Object.entries(s.properties).map(([k, v]) => [k, fake(v)]));
    case "array":
      return s.items?.properties?.index ? [fake(s.items)] : s.items?.type === "string" ? ["mock"] : [];
    case "string":
      return "mock";
    case "number":
    case "integer":
      return 1;
    case "boolean":
      return true;
    default:
      return null;
  }
}
