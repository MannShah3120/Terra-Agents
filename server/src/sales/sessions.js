import { randomUUID } from "node:crypto";
import { query, transaction } from "../db.js";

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

export async function createSession(packId, opening, { listingId = null, focus = [], source = "all" } = {}) {
  const now = new Date().toISOString();
  const session = {
    id: randomUUID(),
    pack_id: packId,
    listing_id: listingId,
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
    "SELECT id, pack_id, listing_id, state, created_at, updated_at FROM chat_sessions WHERE id = $1",
    [id],
  );
  const r = rows[0];
  if (!r) return null;
  const msgs = await query("SELECT role, content, language, script, created_at FROM chat_messages WHERE session_id = $1 ORDER BY seq", [id]);
  return {
    id: r.id,
    pack_id: r.pack_id,
    listing_id: r.listing_id,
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
      `INSERT INTO chat_sessions (id, pack_id, listing_id, language, script, stage, handoff, lead_name, lead_phone, lead_visit_time, lead_budget, state, created_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)
       ON CONFLICT (id) DO UPDATE SET
         listing_id = EXCLUDED.listing_id, language = EXCLUDED.language, script = EXCLUDED.script, stage = EXCLUDED.stage, handoff = EXCLUDED.handoff,
         lead_name = EXCLUDED.lead_name, lead_phone = EXCLUDED.lead_phone, lead_visit_time = EXCLUDED.lead_visit_time,
         lead_budget = EXCLUDED.lead_budget, state = EXCLUDED.state, updated_at = now()`,
      [session.id, session.pack_id, listingId, s.language, s.script, s.stage, !!s.handoff, s.lead.name ?? "", s.lead.phone ?? "", s.lead.visit_time ?? "", s.lead.budget ?? null, JSON.stringify(s), session.created_at],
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

// One message at a time per chat, so two quick sends cannot overwrite each other's state.
const queues = new Map();
export function serialised(id, task) {
  const run = (queues.get(id) ?? Promise.resolve()).catch(() => {}).then(task);
  const tail = run.catch(() => {});
  queues.set(id, tail);
  tail.then(() => queues.get(id) === tail && queues.delete(id));
  return run;
}
