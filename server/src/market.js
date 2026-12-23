import express from "express";
import { currentUser, requireUser } from "./auth.js";
import { pickCover } from "./cover.js";
import { query } from "./db.js";
import { salesAgent } from "./sales/agent.js";
import { isConfirmed, listingToProduct, listProductPacks, orderedPhotos } from "./sales/catalog.js";
import * as chats from "./sales/sessions.js";

/**
 * The buying side. Anyone with an account can also buy, so signed-in people can browse what OTHER sellers have listed, open a
 * product, and start a chat with the seller (answered by the seller's sales assistant, which holds the seller's price rules).
 *
 *   GET  /api/market            listings by other sellers, optionally ?category=car&q=sofa
 *   GET  /api/market/:id        one product, as a buyer may see it
 *   POST /api/market/:id/chat   start (or resume) my chat about it
 *   GET  /api/my/chats[/:id]    the chats I started as a buyer, one per product: just the conversation, no scoring
 *
 * What a buyer can see is whitelisted here, field by field. The record also holds the seller's lowest price, their private
 * vehicle fields (number plate, ...) and their notes: none of that is ever copied into these responses.
 */

const wrap = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);
const ID = /^[0-9a-f-]{36}$/;

// A seller's listings that other people may see: finished, details confirmed, a price, and an owner who is not the viewer.
async function visible({ viewerId, id = null }) {
  const { rows } = await query(
    `SELECT l.id, l.user_id, l.data, l.created_at, u.name AS seller_name
       FROM listings l
       JOIN users u ON u.id = l.user_id
      WHERE l.status = 'ready' AND l.user_id <> $1 AND ($2::uuid IS NULL OR l.id = $2)
      ORDER BY l.created_at DESC`,
    [viewerId, id],
  );
  const out = [];
  for (const r of rows) {
    const l = r.data;
    if (!l?.category || !isConfirmed(l)) continue;
    const product = listingToProduct(l);
    if (!product) continue; // no price, nothing to sell
    out.push({ row: r, l, price: product.price });
  }
  return out;
}

const summary = ({ row, l, price }) => ({
  id: row.id,
  title: l.listing?.title ?? l.category.product_summary ?? "Item",
  category: l.category.id,
  category_label: l.category.label,
  city: l.listing?.city || null,
  price,
  cover: pickCover(l.images),
  condition: l.condition?.grade && l.condition.grade !== "unknown" ? l.condition.grade : null,
  seller: chats.sellerLabel(row.seller_name),
  listed_at: row.created_at.toISOString(),
});

export async function browse({ viewerId, category = "", q = "" }) {
  const words = String(q).toLowerCase().split(/\s+/).filter(Boolean).slice(0, 6);
  return (await visible({ viewerId }))
    .map(summary)
    .filter((s) => !category || s.category === category)
    .filter((s) => words.every((w) => `${s.title} ${s.category_label} ${s.city ?? ""} ${s.seller}`.toLowerCase().includes(w)));
}

export async function productFor({ viewerId, id }) {
  if (!ID.test(id ?? "")) return null;
  const [found] = await visible({ viewerId, id });
  if (!found) return null;
  const { l } = found;
  return {
    ...summary(found),
    description: l.listing?.description ?? "",
    highlights: l.listing?.highlights ?? [],
    condition_summary: l.condition?.summary ?? "",
    issues: (l.condition?.issues ?? []).map((i) => ({ type: i.type, location: i.location, severity: i.severity })),
    details: Object.values(l.product?.fields ?? {})
      .filter((f) => f.found && !f.private && f.value !== null && f.value !== "")
      .map((f) => ({ label: f.label, value: Array.isArray(f.value) ? f.value.join(", ") : typeof f.value === "boolean" ? (f.value ? "Yes" : "No") : `${f.value}${f.unit ? " " + f.unit : ""}` })),
    photos: orderedPhotos(l),
    my_chat: await chats.findBuyerChat({ buyerId: viewerId, listingId: id }),
  };
}

export function marketRouter() {
  const r = express.Router();
  r.use(requireUser);

  r.get("/", wrap(async (req, res) => res.json(await browse({ viewerId: req.user.id, category: String(req.query.category ?? ""), q: String(req.query.q ?? "") }))));

  r.get("/:id", wrap(async (req, res) => {
    const p = await productFor({ viewerId: req.user.id, id: req.params.id });
    if (!p) return res.status(404).json({ error: "This item is no longer available." });
    res.json(p);
  }));

  // "Chat with seller". One chat per buyer and product: pressing it again goes back to the same conversation.
  r.post("/:id/chat", wrap(async (req, res) => {
    const p = await productFor({ viewerId: req.user.id, id: req.params.id });
    if (!p) return res.status(404).json({ error: "This item is no longer available." });
    if (p.my_chat) return res.json({ session_id: p.my_chat, resumed: true });
    const pack = listProductPacks().find((x) => x.include_listings);
    if (!pack) return res.status(503).json({ error: "Chats are not set up for uploaded listings yet." });
    const started = await salesAgent.start(pack.id, { listingId: p.id, source: "live", buyerId: req.user.id });
    res.status(201).json({ session_id: started.session.id, resumed: false });
  }));

  return r;
}

export function myChatsRouter() {
  const r = express.Router();
  r.use(requireUser);

  r.get("/", wrap(async (req, res) => res.json(await chats.listMine({ userId: req.user.id }))));

  r.get("/:id", wrap(async (req, res) => {
    const [chat] = await chats.listMine({ userId: req.user.id, sessionId: req.params.id });
    if (!chat) return res.status(404).json({ error: "Chat not found." });
    const session = await chats.getSession(req.params.id);
    res.json({ chat, messages: session.messages.map(({ role, content, at }) => ({ role, content, at })) });
  }));

  return r;
}

/**
 * A chat started by a signed-in buyer belongs to them: only they can read it or write to it (404 for anyone else, so ids cannot be
 * probed). Open chats (no buyer on record) and the seller's own previews stay as they were: whoever holds the id can use them.
 */
export const buyerChatGuard = wrap(async (req, res, next) => {
  const buyer = await chats.buyerOf(req.params.id);
  if (buyer) {
    const me = await currentUser(req);
    if (me?.id !== buyer) return res.status(404).json({ error: "Chat not found." });
  }
  next();
});
