import "dotenv/config";
import { randomUUID } from "node:crypto";
import cors from "cors";
import express from "express";
import multer from "multer";
import { config } from "./config.js";
import { migrate } from "./db.js";
import { activeModel } from "./llm.js";
import { getPack, listCategories, loadPacks } from "./packs.js";
import { startConfirm, runPipeline } from "./pipeline.js";
import { effectiveFloor, suggestedAsking, validateSalePrice } from "./salePrice.js";
import { sellerFields, validateSellerDetails } from "./sellerDetails.js";
import * as store from "./store.js";
import { salesAgent } from "./sales/agent.js";
import { getProductPack, listProductSources, loadProductPacks } from "./sales/catalog.js";
import * as chats from "./sales/sessions.js";

const packs = loadPacks();
const productPacks = loadProductPacks();
const app = express();
app.use(cors());
app.use(express.json());

// Uploaded photos, straight from the uploads folder (the listing_images table holds each photo's path).
app.use("/api/uploads", express.static(config.uploadsDir, { index: false, fallthrough: false, maxAge: "1h" }));

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { files: config.images.maxCount, fileSize: config.images.maxBytes },
  fileFilter: (_req, file, cb) => {
    if (config.images.allowedMime.includes(file.mimetype)) return cb(null, true);
    cb(new Error(`Unsupported file type "${file.mimetype}". Use JPEG, PNG or WebP (on iPhone: Settings > Camera > Formats > Most Compatible).`));
  },
});

app.get("/api/health", (_req, res) => res.json({ ok: true, mock: config.mock, model: activeModel() }));
app.get("/api/categories", (_req, res) => res.json(listCategories()));

// Express 4 does not catch rejected promises; this passes them to the error handler.
const wrap = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);

app.get("/api/listings", wrap(async (_req, res) => res.json(await store.list())));

app.get("/api/listings/:id", wrap(async (req, res) => {
  const l = await store.get(req.params.id);
  if (!l) return res.status(404).json({ error: "Not found" });
  const counts = (await store.counts(l.id)) ?? {};
  const extra = { image_count: counts.image_count ?? 0, chat_count: counts.chat_count ?? 0 };
  if (!l.category) return res.json({ ...l, ...extra }); // still being classified
  // What the seller is offered to start from in the price form, and what applies when they leave the lowest price empty.
  extra.sale_defaults = { asking_price: suggestedAsking(l), default_discount_pct: config.sales.defaultDiscountPct };
  // The compulsory fields come from the category pack; they are pre-filled from the photos and the seller confirms or corrects them.
  const seller_fields = sellerFields(getPack(l.category.id));
  res.json({ ...l, ...extra, seller_fields, details_confirmed: seller_fields.length === 0 || l.details_confirmed === true });
}));

// The chats that were about this upload (who is interested in it).
app.get("/api/listings/:id/chats", wrap(async (req, res) => res.json(await chats.listSessions({ listingId: req.params.id }))));

// The seller confirms (or corrects) the compulsory details. Every one of them must be filled in.
app.put("/api/listings/:id/details", wrap(async (req, res) => {
  const l = await store.get(req.params.id);
  if (!l) return res.status(404).json({ error: "Not found" });
  if (l.status !== "ready") return res.status(409).json({ error: "This listing is still being processed. Try again in a moment." });

  const { values, errors } = validateSellerDetails(getPack(l.category.id), req.body?.details);
  if (errors.length) return res.status(400).json({ error: errors.join(" "), errors });

  // Waits only until the listing is marked "processing"; the re-draft of the listing and price carries on in the background.
  const { done } = await startConfirm(l.id, values);
  done.catch((err) => console.error(`[${l.id}] confirm failed:`, err));
  res.status(202).json({ id: l.id });
}));

// The seller's price for buyers: asking price (pre-filled from the market recommendation) and, optionally, the lowest they
// would accept (an amount, or a percentage below the asking price). Without it the chat may go at most a default % lower.
// This is the seller's side of the app; the floor is never returned by /api/chat.
app.put("/api/listings/:id/sale-price", wrap(async (req, res) => {
  const l = await store.get(req.params.id);
  if (!l) return res.status(404).json({ error: "Not found" });
  if (l.status !== "ready") return res.status(409).json({ error: "This listing is still being processed. Try again in a moment." });

  const { sale, errors } = validateSalePrice(req.body);
  if (errors.length) return res.status(400).json({ error: errors.join(" "), errors });

  await store.save(l.id, { ...l, sale });
  res.json({ sale, lowest_price: effectiveFloor(sale.asking_price, sale) });
}));

app.get("/api/listings/:id/images/:file", wrap(async (req, res) => {
  const p = await store.imagePath(req.params.id, req.params.file);
  return p ? res.sendFile(p) : res.status(404).end();
}));

// Upload photos -> returns immediately; the pipeline runs in the background and the UI polls.
app.post("/api/listings", upload.array("images", config.images.maxCount), wrap(async (req, res) => {
  if (!req.files?.length) return res.status(400).json({ error: "Upload at least one image." });

  const id = randomUUID();
  const askingPrice = String(req.body.asking_price ?? "").trim();
  const input = {
    notes: String(req.body.notes ?? "").trim().slice(0, 2000),
    city: String(req.body.city ?? "").trim().slice(0, 100),
    asking_price: askingPrice ? askingPrice.slice(0, 40) : null,
    category_hint: String(req.body.category ?? "").trim() || null,
  };

  await store.createJob(id);
  runPipeline(id, req.files, input); // intentionally not awaited
  res.status(202).json({ id });
}));

// ---- Sales chat ---------------------------------------------------------------------------------------------------
// The agent sells whatever the chosen product pack contains (server/product_packs/*.json).

// Each pack with the product sources a chat can be about: demo products and/or live (uploaded) listings, with counts.
app.get("/api/product-packs", wrap(async (_req, res) => res.json(await listProductSources())));

// Start a chat: returns the session and the opening line (already saved as the first message).
// Optional listing_id: the uploaded product this chat is about (tracked in chat_sessions.listing_id).
app.post("/api/chat", wrap(async (req, res) => {
  const listingId = req.body?.listing_id ? String(req.body.listing_id) : null;
  // source: "demo" = the pack's sample products only, "live" = uploaded listings only (default: both, as before)
  const started = await salesAgent.start(String(req.body?.pack_id ?? ""), { listingId, source: req.body?.source ?? "all" });
  if (!started) return res.status(404).json({ error: "Unknown product pack." });
  res.status(201).json({ session_id: started.session.id, source: started.session.state.source, listing_id: started.session.listing_id, opening: started.opening, persona: started.pack.persona, business: started.pack.business.name });
}));

app.post("/api/chat/:id/messages", async (req, res, next) => {
  try {
    res.json(await salesAgent.respond(req.params.id, req.body?.message));
  } catch (err) {
    next(err);
  }
});

app.get("/api/chat/:id", wrap(async (req, res) => {
  const s = await chats.getSession(req.params.id);
  if (!s) return res.status(404).json({ error: "Chat not found." });
  const pack = await getProductPack(s.pack_id);
  res.json({ ...s, persona: pack?.persona ?? null, business: pack?.business.name ?? null });
}));

// For the business: who is interested, who wants a call back (no login yet, like the rest of the app).
app.get("/api/chats", wrap(async (_req, res) => res.json(await chats.listSessions())));

app.use((err, _req, res, _next) => {
  if (err.status) return res.status(err.status).json({ error: err.message });
  const status = err instanceof multer.MulterError || err.message?.startsWith("Unsupported") ? 400 : 500;
  res.status(status).json({ error: err.message });
});

// Wait for the database (it may still be starting alongside us) before taking requests.
async function start() {
  for (let attempt = 1; ; attempt++) {
    try {
      await migrate();
      break;
    } catch (err) {
      if (attempt >= 30) throw err;
      console.warn(`[db] not ready (${err.message}); retrying in 2 s (${attempt}/30)`);
      await new Promise((r) => setTimeout(r, 2000));
    }
  }
  app.listen(config.port, () => {
    console.log(`Terra Agent server on http://localhost:${config.port}  (mock=${config.mock})`);
    console.log(`Categories: ${packs.map((p) => p.id).join(", ")}`);
    console.log(`Product packs: ${productPacks.map((p) => p.id).join(", ") || "(none)"}`);
    console.log(`Photos: ${config.uploadsDir}`);
  });
}
start().catch((err) => {
  console.error("Could not start:", err);
  process.exit(1);
});
