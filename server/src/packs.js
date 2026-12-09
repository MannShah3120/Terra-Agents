import fs from "node:fs";
import path from "node:path";
import { config, SHOT_TYPES } from "./config.js";

/**
 * Category packs = the "product data file" for each product type.
 * Each pack declares which fields to extract, which photos are needed, the
 * condition rubric and listing style. Packs inherit via "extends", so adding a
 * new category means adding one JSON file - no code changes.
 */

const raw = new Map();
const resolved = new Map();

export function loadPacks() {
  raw.clear();
  resolved.clear();
  for (const file of fs.readdirSync(config.packsDir)) {
    if (!file.endsWith(".json")) continue;
    const pack = JSON.parse(fs.readFileSync(path.join(config.packsDir, file), "utf8"));
    if (!pack.id) throw new Error(`Pack ${file} has no id`);
    raw.set(pack.id, pack);
  }
  for (const id of raw.keys()) resolve(id); // fail fast on broken packs
  return listCategories();
}

function resolve(id, trail = []) {
  if (resolved.has(id)) return resolved.get(id);
  if (trail.includes(id)) throw new Error(`Pack inheritance cycle: ${[...trail, id].join(" -> ")}`);
  const pack = raw.get(id);
  if (!pack) throw new Error(`Unknown pack "${id}"`);

  const parent = pack.extends ? resolve(pack.extends, [...trail, id]) : null;
  const merged = {
    ...(parent || {}),
    ...pack,
    fields: mergeBy(parent?.fields, pack.fields, "key"),
    photo_checklist: mergeBy(parent?.photo_checklist, pack.photo_checklist, "shot"),
    listing: { ...(parent?.listing || {}), ...(pack.listing || {}) },
    pricing: { ...(parent?.pricing || {}), ...(pack.pricing || {}), condition: { ...(parent?.pricing?.condition || {}), ...(pack.pricing?.condition || {}) } },
  };
  validatePack(merged);
  resolved.set(id, merged);
  return merged;
}

function mergeBy(a = [], b = [], key) {
  const map = new Map();
  for (const item of [...a, ...b]) map.set(item[key], { ...(map.get(item[key]) || {}), ...item });
  return [...map.values()];
}

function validatePack(p) {
  const types = ["string", "number", "boolean", "enum", "string_list"];
  for (const f of p.fields) {
    if (!/^[a-z][a-z0-9_]*$/.test(f.key)) throw new Error(`Pack ${p.id}: bad field key "${f.key}"`);
    if (!types.includes(f.type)) throw new Error(`Pack ${p.id}: field ${f.key} has bad type "${f.type}"`);
    if (f.type === "enum" && !f.options?.length) throw new Error(`Pack ${p.id}: enum ${f.key} needs options`);
  }
  for (const k of ["depreciation_per_year", "per_10k_km", "asking_discount", "max_adjust"]) {
    const v = p.pricing?.[k];
    if (v !== undefined && !(typeof v === "number" && v >= 0 && v < 1)) throw new Error(`Pack ${p.id}: pricing.${k} must be a number from 0 to 1`);
  }
  for (const [grade, m] of Object.entries(p.pricing?.condition ?? {})) {
    if (!(typeof m === "number" && m > 0 && m <= 2)) throw new Error(`Pack ${p.id}: pricing.condition.${grade} must be a multiplier between 0 and 2`);
  }
  for (const s of p.photo_checklist) {
    if (!SHOT_TYPES.includes(s.shot)) throw new Error(`Pack ${p.id}: unknown shot type "${s.shot}"`);
  }
}

export function getPack(id) {
  return resolve(raw.has(id) ? id : "other");
}

/** Categories the classifier may pick (abstract packs are internal). */
export function listCategories() {
  return [...raw.values()]
    .filter((p) => !p.abstract)
    .map((p) => ({ id: p.id, label: p.label, description: p.description, classify_hint: p.classify_hint }));
}

// ---------------------------------------------------------------------------
// JSON schemas for structured output
// ---------------------------------------------------------------------------

const CONFIDENCE = ["high", "medium", "low"];
const SOURCE = ["image", "seller_notes", "inferred"];

export function classificationSchema() {
  const categories = listCategories().map((c) => c.id);
  return {
    type: "object",
    additionalProperties: false,
    required: ["category", "category_confidence", "reasoning", "product_summary", "multiple_products", "images"],
    properties: {
      category: { type: "string", enum: categories },
      category_confidence: { type: "string", enum: CONFIDENCE },
      reasoning: { type: "string" },
      product_summary: { type: "string" },
      multiple_products: { type: "boolean" },
      images: {
        type: "array",
        items: {
          type: "object",
          additionalProperties: false,
          required: ["index", "shot_type", "usable", "note"],
          properties: {
            index: { type: "integer" },
            shot_type: { type: "string", enum: SHOT_TYPES },
            usable: { type: "boolean" },
            note: { type: "string" },
          },
        },
      },
    },
  };
}

function valueSchema(f) {
  switch (f.type) {
    case "number":
      return { type: "number" };
    case "boolean":
      return { type: "boolean" };
    case "enum":
      return { type: "string", enum: [...f.options, "unknown"] };
    case "string_list":
      return { type: "array", items: { type: "string" } };
    default:
      return { type: "string" };
  }
}

export function extractionSchema(pack) {
  const fieldProps = {};
  for (const f of pack.fields) {
    fieldProps[f.key] = {
      type: "object",
      additionalProperties: false,
      required: ["found", "value", "confidence", "source", "evidence", "source_images"],
      properties: {
        found: { type: "boolean" },
        value: valueSchema(f),
        confidence: { type: "string", enum: CONFIDENCE },
        source: { type: "string", enum: SOURCE },
        evidence: { type: "string" },
        source_images: { type: "array", items: { type: "integer" } },
      },
    };
  }
  return {
    type: "object",
    additionalProperties: false,
    required: ["fields", "condition", "warnings"],
    properties: {
      fields: {
        type: "object",
        additionalProperties: false,
        required: pack.fields.map((f) => f.key),
        properties: fieldProps,
      },
      condition: {
        type: "object",
        additionalProperties: false,
        required: ["grade", "summary", "issues"],
        properties: {
          grade: { type: "string", enum: ["excellent", "good", "fair", "poor", "unknown"] },
          summary: { type: "string" },
          issues: {
            type: "array",
            items: {
              type: "object",
              additionalProperties: false,
              required: ["type", "location", "severity", "source_image"],
              properties: {
                type: { type: "string" },
                location: { type: "string" },
                severity: { type: "string", enum: ["minor", "moderate", "major"] },
                source_image: { type: "integer" },
              },
            },
          },
        },
      },
      warnings: { type: "array", items: { type: "string" } },
    },
  };
}

export const listingSchema = {
  type: "object",
  additionalProperties: false,
  required: ["title", "description", "highlights", "keywords"],
  properties: {
    title: { type: "string" },
    description: { type: "string" },
    highlights: { type: "array", items: { type: "string" } },
    keywords: { type: "array", items: { type: "string" } },
  },
};
