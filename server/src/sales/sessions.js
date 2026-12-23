import { randomUUID } from "node:crypto";
import { pickCover } from "../cover.js";
import { query, transaction } from "../db.js";
import { parsePrice } from "../pricing.js";
import { assess, effectiveAssessment } from "./leads.js";

/**
 * Saved conversations (Postgres):
 *   chat_sessions          one row per chat: lead details, stage, counters, and `state` (what the agent has learned so far,
 *                          so it keeps the thread even after old messages scroll out of the prompt)
 *   chat_messages          the transcript, append-only
 *   chat_session_products  every product the chat discussed (listing_id is set for uploaded listings)
 * chat_sessions.listing_id is the uploaded product the chat is about; listings.chat_count counts the chats per product.
 * Functions return and accept the same session object as before: { id, pack_id, listing_id, messages: [...], state: {...}, ... }.
 */

const ID = /^[0-9a-f-]{36}$/;

export async function createSession(packId, opening, { listingId = null, focus = [], source = "all", buyerId = null } = {}) {
  const now = new Date().toISOString();
  const session = {
    id: randomUUID(),
    pack_id: packId,
    listing_id: listingId,
    buyer_id: buyerId, // the signed-in buyer who started it from the marketplace (set once, never changed)
    created_at: now,
    updated_at: now,
    messages: opening ? [{ role: "assistant", content: opening, at: now }] : [],
    state: {
      language: null, // english | hindi | hinglish | gujarati | gujlish
      script: null, // latin | gujarati | devanagari
      source, // which products this chat is about: demo | live | all (see catalog.getProductPack)
      stage: "greeting",
      lead: { name: "", phone: "", visit_time: "", budget: null },
      requirements: {}, // answers to the pack's qualifying questions
      focus, // product ids under discussion, most recent last
      rounds: {}, // product id -> how many times the customer has been countered
      agreed: {}, // product id -> price both sides settled on
      seller_alerts: {}, // product id -> an offer just under the seller's lowest price, for the seller to look at (see agent.js)
      handoff: false, // the customer needs a person (or the agent could not give a verified answer)
    },
  };
  await save(session);
  return session;
}

export async function getSession(id) {
  if (!ID.test(id ?? "")) return null;
  const { rows } = await query(
    "SELECT id, pack_id, listing_id, buyer_id, state, created_at, updated_at FROM chat_sessions WHERE id = $1",
    [id],
  );
  const r = rows[0];
  if (!r) return null;
  const msgs = await query("SELECT role, content, language, script, created_at FROM chat_messages WHERE session_id = $1 ORDER BY seq", [id]);
  return {
    id: r.id,
    pack_id: r.pack_id,
    listing_id: r.listing_id,
    buyer_id: r.buyer_id,
    created_at: r.created_at.toISOString(),
    updated_at: r.updated_at.toISOString(),
    messages: msgs.rows.map((m) => ({
      role: m.role,
      content: m.content,
      at: m.created_at.toISOString(),
      ...(m.language ? { language: m.language } : {}),
      ...(m.script ? { script: m.script } : {}),
    })),
    state: r.state,
  };
}

/**
 * Writes the session. Messages are append-only: whatever is beyond what is already stored gets inserted.
 * `products` are the products this turn touched: [{ product_id, listing_id, source, agreed_price }].
 */
export async function save(session, { products = [] } = {}) {
  const s = session.state;
  await transaction(async (db) => {
    const listingId = session.listing_id ?? products.find((p) => p.listing_id)?.listing_id ?? null;
    session.listing_id = listingId;
    await db.query(
      `INSERT INTO chat_sessions (id, pack_id, listing_id, language, script, stage, handoff, lead_name, lead_phone, lead_visit_time, lead_budget, state, created_at, buyer_id)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14)
       ON CONFLICT (id) DO UPDATE SET
         listing_id = EXCLUDED.listing_id, language = EXCLUDED.language, script = EXCLUDED.script, stage = EXCLUDED.stage, handoff = EXCLUDED.handoff,
         lead_name = EXCLUDED.lead_name, lead_phone = EXCLUDED.lead_phone, lead_visit_time = EXCLUDED.lead_visit_time,
         lead_budget = EXCLUDED.lead_budget, state = EXCLUDED.state, updated_at = now()`,
      [session.id, session.pack_id, listingId, s.language, s.script, s.stage, !!s.handoff, s.lead.name ?? "", s.lead.phone ?? "", s.lead.visit_time ?? "", s.lead.budget ?? null, JSON.stringify(s), session.created_at, session.buyer_id ?? null],
    );

    const { rows } = await db.query("SELECT count(*)::int AS n FROM chat_messages WHERE session_id = $1", [session.id]);
    for (let seq = rows[0].n; seq < session.messages.length; seq++) {
      const m = session.messages[seq];
      await db.query(
        "INSERT INTO chat_messages (session_id, seq, role, content, language, script, created_at) VALUES ($1, $2, $3, $4, $5, $6, $7)",
        [session.id, seq, m.role, m.content, m.language ?? null, m.script ?? null, m.at ?? new Date().toISOString()],
      );
    }

    for (const p of products) {
      await db.query(
        `INSERT INTO chat_session_products (session_id, product_id, listing_id, source, agreed_price)
         VALUES ($1, $2, $3, $4, $5)
         ON CONFLICT (session_id, product_id) DO UPDATE SET
           mention_count = chat_session_products.mention_count + 1, last_mentioned_at = now(),
           agreed_price = COALESCE(EXCLUDED.agreed_price, chat_session_products.agreed_price)`,
        [session.id, p.product_id, p.listing_id ?? null, p.source ?? "pack", p.agreed_price ?? null],
      );
    }

    // Counters, recomputed from the rows (so they cannot drift): messages and uploaded products in this chat,
    // and chats per uploaded product (for the listing this chat points at and the ones it discussed).
    await db.query(
      `UPDATE chat_sessions SET
         message_count = (SELECT count(*) FROM chat_messages WHERE session_id = $1),
         listing_count = (SELECT count(DISTINCT listing_id) FROM chat_session_products WHERE session_id = $1 AND listing_id IS NOT NULL)
       WHERE id = $1`,
      [session.id],
    );
    await db.query(
      `UPDATE listings l SET chat_count = (
         SELECT count(*) FROM chat_sessions c
          WHERE c.listing_id = l.id OR EXISTS (SELECT 1 FROM chat_session_products p WHERE p.session_id = c.id AND p.listing_id = l.id)
       )
       WHERE l.id = $2::uuid OR l.id IN (SELECT listing_id FROM chat_session_products WHERE session_id = $1 AND listing_id IS NOT NULL)`,
      [session.id, listingId],
    );
  });
  session.updated_at = new Date().toISOString();
}

/** Newest first; enough for an owner to see who is interested and who wants a call back. `listingId` narrows to chats about one upload. */
export async function listSessions({ listingId = null } = {}) {
  if (listingId && !ID.test(listingId)) return [];
  const { rows } = await query(
    `SELECT c.id, c.pack_id, c.listing_id, c.created_at, c.updated_at, c.message_count, c.listing_count, c.language, c.script, c.stage, c.handoff,
            c.lead_name, c.lead_phone, c.lead_visit_time, c.lead_budget, c.state->'focus' AS focus, c.state->'seller_alerts' AS seller_alerts,
            (SELECT left(content, 120) FROM chat_messages m WHERE m.session_id = c.id AND m.role = 'user' ORDER BY seq DESC LIMIT 1) AS last_customer_message
       FROM chat_sessions c
      WHERE $1::uuid IS NULL
         OR c.listing_id = $1
         OR EXISTS (SELECT 1 FROM chat_session_products p WHERE p.session_id = c.id AND p.listing_id = $1)
      ORDER BY c.updated_at DESC`,
    [listingId],
  );
  return rows.map((r) => ({
    id: r.id,
    pack_id: r.pack_id,
    listing_id: r.listing_id,
    created_at: r.created_at.toISOString(),
    updated_at: r.updated_at.toISOString(),
    messages: r.message_count,
    listing_count: r.listing_count,
    language: r.language,
    script: r.script,
    stage: r.stage,
    handoff: r.handoff,
    lead: { name: r.lead_name, phone: r.lead_phone, visit_time: r.lead_visit_time, budget: r.lead_budget },
    focus: r.focus ?? [],
    seller_alerts: Object.values(r.seller_alerts ?? {}), // offers just under the lowest price, newest data per product
    last_customer_message: r.last_customer_message,
  }));
}

// ---- the seller's view of their buyers ---------------------------------------------------------------------------------

const productIdOf = (listingId) => `L-${listingId.slice(0, 8)}`; // the id catalog.listingToProduct gives an uploaded listing

/**
 * The chats about this seller's listings in which the buyer actually wrote (a chat that only holds the greeting is not a buyer).
 * Each comes with the listing it is mainly about, the price talk so far, and an assessment: how likely the buyer is to buy.
 * `listingId` narrows to one listing; `sessionId` to one chat. Newest activity first.
 */
export async function listBuyers({ userId, listingId = null, sessionId = null, now = Date.now() }) {
  if ((listingId && !ID.test(listingId)) || (sessionId && !ID.test(sessionId))) return [];
  const { rows } = await query(
    `SELECT c.id, c.listing_id, c.created_at, c.updated_at, c.message_count, c.language, c.stage, c.handoff, c.state,
            (SELECT count(*)::int FROM chat_messages m WHERE m.session_id = c.id AND m.role = 'user') AS user_messages,
            (SELECT left(content, 160) FROM chat_messages m WHERE m.session_id = c.id AND m.role = 'user' ORDER BY seq DESC LIMIT 1) AS last_customer_message,
            (SELECT max(created_at) FROM chat_messages m WHERE m.session_id = c.id AND m.role = 'user') AS last_customer_at,
            i.data AS insight_data, i.message_count AS insight_messages, bu.name AS account_name
       FROM chat_sessions c
       LEFT JOIN chat_insights i ON i.session_id = c.id
       LEFT JOIN users bu ON bu.id = c.buyer_id
      WHERE ($3::uuid IS NULL OR c.id = $3)
        AND EXISTS (SELECT 1 FROM chat_messages m WHERE m.session_id = c.id AND m.role = 'user')
        AND NOT COALESCE((c.state->>'preview')::boolean, false) -- the seller trying their own listing
        AND EXISTS (
          SELECT 1 FROM listings l
           WHERE l.user_id = $1 AND ($2::uuid IS NULL OR l.id = $2)
             AND (l.id = c.listing_id OR EXISTS (SELECT 1 FROM chat_session_products p WHERE p.session_id = c.id AND p.listing_id = l.id)))
      ORDER BY COALESCE((SELECT max(created_at) FROM chat_messages m WHERE m.session_id = c.id AND m.role = 'user'), c.updated_at) DESC`,
    [userId, listingId, sessionId],
  );
  if (!rows.length) return [];

  // Which of the seller's listings each chat is about (a chat can mention several).
  const about = await query(
    `SELECT c.id AS session_id, l.id AS listing_id, l.title, l.sale_price, l.data->'images' AS images, p.product_id, p.agreed_price, p.last_mentioned_at
       FROM chat_sessions c
       JOIN listings l ON l.user_id = $1
       LEFT JOIN chat_session_products p ON p.session_id = c.id AND p.listing_id = l.id
      WHERE c.id = ANY($2::uuid[]) AND (c.listing_id = l.id OR p.session_id IS NOT NULL)`,
    [userId, rows.map((r) => r.id)],
  );
  const bySession = new Map();
  for (const a of about.rows) bySession.set(a.session_id, [...(bySession.get(a.session_id) ?? []), a]);

  return rows.map((r) => {
    const mine = bySession.get(r.id) ?? [];
    const pick =
      mine.find((a) => a.listing_id === listingId) ??
      mine.find((a) => a.listing_id === r.listing_id) ??
      [...mine].sort((a, b) => new Date(b.last_mentioned_at ?? 0) - new Date(a.last_mentioned_at ?? 0))[0] ??
      null;
    const productId = pick ? (pick.product_id ?? productIdOf(pick.listing_id)) : null;
    const state = r.state ?? {};
    const lead = state.lead ?? {};
    const estimate = assess({ state, productId, listedPrice: pick?.sale_price ?? null, userMessages: r.user_messages, lastCustomerAt: r.last_customer_at, now });
    const saved = r.insight_data ? { data: r.insight_data, message_count: r.insight_messages } : null;
    return {
      id: r.id,
      listing_id: pick?.listing_id ?? r.listing_id,
      product: pick
        ? { listing_id: pick.listing_id, product_id: productId, title: pick.title, price: pick.sale_price, cover: pickCover(pick.images), agreed_price: state.withdrawn?.[productId] ? null : (pick.agreed_price ?? state.agreed?.[productId] ?? null), others: mine.length - 1 }
        : null,
      created_at: r.created_at.toISOString(),
      updated_at: r.updated_at.toISOString(),
      messages: r.message_count,
      user_messages: r.user_messages,
      language: r.language,
      stage: r.stage,
      handoff: r.handoff,
      // the name the buyer gave in the chat, else the name on their account (the score above only counts what they said)
      lead: { name: lead.name || r.account_name || "", phone: lead.phone ?? "", visit_time: lead.visit_time ?? "", budget: lead.budget ?? null },
      requirements: state.requirements ?? {},
      seller_alerts: Object.values(state.seller_alerts ?? {}),
      last_customer_message: r.last_customer_message,
      last_customer_at: r.last_customer_at ? r.last_customer_at.toISOString() : null,
      assessment: effectiveAssessment(estimate, saved, r.message_count),
      estimate, // the instant estimate, kept beside the AI's so the detail view can show both
    };
  });
}

// ---- the buyer's view of their own chats ---------------------------------------------------------------------------------

/** Who started this chat from the marketplace: a user id, null for an open (anonymous) chat, undefined if there is no such chat. */
export async function buyerOf(sessionId) {
  if (!ID.test(sessionId ?? "")) return undefined;
  const { rows } = await query("SELECT buyer_id FROM chat_sessions WHERE id = $1", [sessionId]);
  return rows[0] ? rows[0].buyer_id : undefined;
}

/** The chat this buyer already has about a listing (the newest), so "Chat with seller" resumes instead of starting over. */
export async function findBuyerChat({ buyerId, listingId }) {
  if (!ID.test(listingId ?? "")) return null;
  const { rows } = await query(
    `SELECT id FROM chat_sessions WHERE buyer_id = $1 AND listing_id = $2 AND NOT COALESCE((state->>'preview')::boolean, false) ORDER BY updated_at DESC LIMIT 1`,
    [buyerId, listingId],
  );
  return rows[0]?.id ?? null;
}

/**
 * The chats this person has started as a buyer, one per product, newest first. Nothing about how likely they are to buy:
 * that is the seller's view. A chat in which the buyer has not written yet is left out of the list (but can still be opened by id).
 */
export async function listMine({ userId, sessionId = null }) {
  if (sessionId && !ID.test(sessionId)) return [];
  const { rows } = await query(
    `SELECT c.id, c.listing_id, c.created_at, c.updated_at, c.message_count, c.state,
            (SELECT count(*)::int FROM chat_messages m WHERE m.session_id = c.id AND m.role = 'user') AS user_messages,
            (SELECT left(content, 160) FROM chat_messages m WHERE m.session_id = c.id ORDER BY seq DESC LIMIT 1) AS last_message,
            (SELECT role FROM chat_messages m WHERE m.session_id = c.id ORDER BY seq DESC LIMIT 1) AS last_role,
            (SELECT created_at FROM chat_messages m WHERE m.session_id = c.id ORDER BY seq DESC LIMIT 1) AS last_at,
            l.title, l.status AS listing_status, l.category_id, l.category_label, l.city, l.sale_price, l.asking_price, l.data->'images' AS images, l.user_id AS seller_id, u.name AS seller_name
       FROM chat_sessions c
       JOIN listings l ON l.id = c.listing_id
       LEFT JOIN users u ON u.id = l.user_id
      WHERE c.buyer_id = $1 AND ($2::uuid IS NULL OR c.id = $2)
        AND NOT COALESCE((c.state->>'preview')::boolean, false)
        AND ($2::uuid IS NOT NULL OR EXISTS (SELECT 1 FROM chat_messages m WHERE m.session_id = c.id AND m.role = 'user'))
      ORDER BY COALESCE((SELECT max(created_at) FROM chat_messages m WHERE m.session_id = c.id), c.updated_at) DESC`,
    [userId, sessionId],
  );
  return rows.map((r) => {
    const productId = productIdOf(r.listing_id);
    const state = r.state ?? {};
    return {
      id: r.id,
      product: {
        listing_id: r.listing_id,
        title: r.title,
        price: r.sale_price ?? parsePrice(r.asking_price),
        cover: pickCover(r.images),
        category: r.category_id,
        category_label: r.category_label,
        city: r.city,
        // what was settled in the chat (the buyer was told this price themselves); never the seller's lowest price
        agreed_price: state.withdrawn?.[productId] ? null : (state.agreed?.[productId] ?? null),
        available: r.listing_status === "ready",
      },
      seller: sellerLabel(r.seller_name),
      created_at: r.created_at.toISOString(),
      messages: r.message_count,
      user_messages: r.user_messages,
      last_message: r.last_message,
      last_role: r.last_role,
      last_at: (r.last_at ?? r.updated_at).toISOString(),
    };
  });
}

/** "Mira Shah" -> "Mira S.": enough to tell sellers apart without putting a full name on a public page. */
export function sellerLabel(name) {
  const w = String(name ?? "").trim().split(/\s+/).filter(Boolean);
  if (!w.length) return "Seller";
  return w.length > 1 ? `${w[0]} ${w[w.length - 1][0].toUpperCase()}.` : w[0];
}

export async function getInsight(sessionId) {
  if (!ID.test(sessionId ?? "")) return null;
  const { rows } = await query("SELECT message_count, data, model, created_at FROM chat_insights WHERE session_id = $1", [sessionId]);
  return rows[0] ? { message_count: rows[0].message_count, data: rows[0].data, model: rows[0].model, created_at: rows[0].created_at.toISOString() } : null;
}

export async function saveInsight(sessionId, messageCount, data, model) {
  await query(
    `INSERT INTO chat_insights (session_id, message_count, data, model) VALUES ($1, $2, $3, $4)
     ON CONFLICT (session_id) DO UPDATE SET message_count = EXCLUDED.message_count, data = EXCLUDED.data, model = EXCLUDED.model, created_at = now()`,
    [sessionId, messageCount, JSON.stringify(data), model ?? null],
  );
}

// One message at a time per chat, so two quick sends cannot overwrite each other's state.
const queues = new Map();
export function serialised(id, task) {
  const run = (queues.get(id) ?? Promise.resolve()).catch(() => {}).then(task);
  const tail = run.catch(() => {});
  queues.set(id, tail);
  tail.then(() => queues.get(id) === tail && queues.delete(id));
  return run;
}
