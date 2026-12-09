import "dotenv/config";
import { randomUUID } from "node:crypto";
import cors from "cors";
import express from "express";
import multer from "multer";
import { config } from "./config.js";
import { activeModel } from "./llm.js";
import { getPack, listCategories, loadPacks } from "./packs.js";
import { confirmDetails, runPipeline } from "./pipeline.js";
import { sellerFields, validateSellerDetails } from "./sellerDetails.js";
import * as store from "./store.js";
import { salesAgent } from "./sales/agent.js";
import { getProductPack, listProductPacks, loadProductPacks } from "./sales/catalog.js";
import * as chats from "./sales/sessions.js";

const packs = loadPacks();
const productPacks = loadProductPacks();
const app = express();
app.use(cors());
app.use(express.json());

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

app.get("/api/listings", (_req, res) => res.json(store.list()));

app.get("/api/listings/:id", (req, res) => {
  const l = store.get(req.params.id);
  if (!l) return res.status(404).json({ error: "Not found" });
  if (!l.category) return res.json(l); // still being classified
  // The compulsory fields come from the category pack; they are pre-filled from the photos and the seller confirms or corrects them.
  const seller_fields = sellerFields(getPack(l.category.id));
  res.json({ ...l, seller_fields, details_confirmed: seller_fields.length === 0 || l.details_confirmed === true });
});

// The seller confirms (or corrects) the compulsory details. Every one of them must be filled in.
app.put("/api/listings/:id/details", (req, res) => {
  const l = store.get(req.params.id);
  if (!l) return res.status(404).json({ error: "Not found" });
  if (l.status !== "ready") return res.status(409).json({ error: "This listing is still being processed. Try again in a moment." });

  const { values, errors } = validateSellerDetails(getPack(l.category.id), req.body?.details);
  if (errors.length) return res.status(400).json({ error: errors.join(" "), errors });

  confirmDetails(l.id, values); // intentionally not awaited: re-drafts the listing and price in the background
  res.status(202).json({ id: l.id });
});

app.get("/api/listings/:id/images/:file", (req, res) => {
  const p = store.imagePath(req.params.id, req.params.file);
  return p ? res.sendFile(p) : res.status(404).end();
});

// Upload photos -> returns immediately; the pipeline runs in the background and the UI polls.
app.post("/api/listings", upload.array("images", config.images.maxCount), (req, res) => {
  if (!req.files?.length) return res.status(400).json({ error: "Upload at least one image." });

  const id = randomUUID();
  const askingPrice = String(req.body.asking_price ?? "").trim();
  const input = {
    notes: String(req.body.notes ?? "").trim().slice(0, 2000),
    city: String(req.body.city ?? "").trim().slice(0, 100),
    asking_price: askingPrice ? askingPrice.slice(0, 40) : null,
    category_hint: String(req.body.category ?? "").trim() || null,
  };

  store.createJob(id);
  runPipeline(id, req.files, input); // intentionally not awaited
  res.status(202).json({ id });
});

// ---- Sales chat ---------------------------------------------------------------------------------------------------
// The agent sells whatever the chosen product pack contains (server/product_packs/*.json).

app.get("/api/product-packs", (_req, res) => res.json(listProductPacks()));

// Start a chat: returns the session and the opening line (already saved as the first message).
app.post("/api/chat", (req, res) => {
  const started = salesAgent.start(String(req.body?.pack_id ?? ""));
  if (!started) return res.status(404).json({ error: "Unknown product pack." });
  res.status(201).json({ session_id: started.session.id, opening: started.opening, persona: started.pack.persona, business: started.pack.business.name });
});

app.post("/api/chat/:id/messages", async (req, res, next) => {
  try {
    res.json(await salesAgent.respond(req.params.id, req.body?.message));
  } catch (err) {
    next(err);
  }
});

app.get("/api/chat/:id", (req, res) => {
  const s = chats.getSession(req.params.id);
  if (!s) return res.status(404).json({ error: "Chat not found." });
  const pack = getProductPack(s.pack_id);
  res.json({ ...s, persona: pack?.persona ?? null, business: pack?.business.name ?? null });
});

// For the business: who is interested, who wants a call back (no login yet, like the rest of the app).
app.get("/api/chats", (_req, res) => res.json(chats.listSessions()));

app.use((err, _req, res, _next) => {
  if (err.status) return res.status(err.status).json({ error: err.message });
  const status = err instanceof multer.MulterError || err.message?.startsWith("Unsupported") ? 400 : 500;
  res.status(status).json({ error: err.message });
});

app.listen(config.port, () => {
  console.log(`Terra Agent server on http://localhost:${config.port}  (mock=${config.mock})`);
  console.log(`Categories: ${packs.map((p) => p.id).join(", ")}`);
  console.log(`Product packs: ${productPacks.map((p) => p.id).join(", ") || "(none)"}`);
});
