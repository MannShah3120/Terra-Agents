import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const num = (v, d) => (Number.isFinite(Number(v)) && Number(v) > 0 ? Number(v) : d);

// Uploaded photos live on disk here (the database stores each photo's path, relative to this folder) and are served at /api/uploads.
const uploadsDir = process.env.UPLOADS_DIR ? path.resolve(process.env.UPLOADS_DIR) : path.resolve(here, "../data/uploads");

export const config = {
  port: Number(process.env.PORT || 3001),
  uploadsDir,
  packsDir: path.resolve(here, "../packs"),

  // Postgres: listings, photo paths, chat sessions and messages. DATABASE_URL, or the standard PG* variables.
  // DB_SCHEMA keeps everything in its own schema (the tests use a throwaway one); the default is "public".
  db: {
    url: process.env.DATABASE_URL || undefined,
    schema: process.env.DB_SCHEMA || "public",
    migrationsDir: path.resolve(here, "../db/migrations"),
  },

  // Sales chat: product packs (what the agent sells). Conversations are saved in Postgres.
  productPacksDir: process.env.PRODUCT_PACKS_DIR ? path.resolve(process.env.PRODUCT_PACKS_DIR) : path.resolve(here, "../product_packs"),
  sales: {
    maxMessageChars: 1000,
    maxMessagesPerChat: 300,
    historyMessages: 16, // most recent messages sent to the model; older context lives in the saved chat state
    fullCatalogMax: 8, // catalogues up to this size are shown to the model whole
    shortlistSize: 6, // otherwise the best matches for the conversation
    maxTokens: 1500,
    // How far below the asking price the agent may go for an uploaded listing when the seller did not set a lowest price.
    defaultDiscountPct: Math.min(50, num(process.env.LISTING_DEFAULT_DISCOUNT_PCT, 10)),
    // How far BELOW the seller's lowest price (as a % of the asking price) an offer may still be worth the seller's attention.
    // Inside that band the seller is alerted; further below it the offer is simply declined. Kept here, never in a prompt.
    nearMissPct: Math.min(50, num(process.env.NEGOTIATION_NEAR_MISS_PCT, 5)),
  },

  // Skip real LLM calls and return schema-shaped fake data (UI / plumbing tests).
  mock: process.env.MOCK_LLM === "1",

  // The model itself is chosen in server/ai/provider.js (LLM_PROVIDER, FORTIFAI_* env vars).
  llm: {
    maxJsonAttempts: 2, // 1 call + 1 repair retry when the JSON does not match the schema
    maxTokens: { classify: 3000, extract: 6000, listing: 2000 },
  },

  // Market data. Provider and Gemini settings are read from the environment in marketSearch.js.
  market: {
    cacheMinutes: num(process.env.MARKET_CACHE_MINUTES, 360), // scraped pages are reused for this long
  },

  images: {
    maxCount: 12,
    maxBytes: 12 * 1024 * 1024,
    // Longest edge sent to the model. Vision models bill/limit by image tokens, so keep these modest;
    // raise IMAGE_EDGE_EXTRACT if odometer or label text is not legible enough.
    classifyEdge: num(process.env.IMAGE_EDGE_CLASSIFY, 640),
    extractEdge: num(process.env.IMAGE_EDGE_EXTRACT, 1280),
    allowedMime: ["image/jpeg", "image/png", "image/webp"],
  },
};

// Shot types any category pack may refer to in its photo checklist.
export const SHOT_TYPES = [
  "front",
  "rear",
  "left_side",
  "right_side",
  "front_three_quarter",
  "rear_three_quarter",
  "top",
  "interior",
  "dashboard_odometer",
  "engine",
  "wheels_tyres",
  "screen_on",
  "ports_and_sides",
  "label_or_plate",
  "document",
  "accessories",
  "damage_closeup",
  "detail",
  "other",
];
