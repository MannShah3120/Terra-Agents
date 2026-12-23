import { config } from "../config.js";
import { callJson } from "../llm.js";
import { findAmounts, findPhone } from "./amount.js";
import { getProductPack, openingMessage, productCard, SOURCES } from "./catalog.js";
import { detectScript, languageHint, normalizeDigits, replyLanguageProblem, replyMatchesScript, safeMessage } from "./language.js";
import { negotiate, nearMiss, plausibleOffer } from "./negotiation.js";
import { offerSchema, offerSystem, salesSystem, turnContent, turnSchema } from "./prompts.js";
import { namedProducts, overview, shortlist } from "./search.js";
import * as sessions from "./sessions.js";

/**
 * One customer message in, one reply out.
 *
 * The model writes the words; code owns everything that must be right:
 *   - the script of the reply (checked against the characters, one corrective retry)
 *   - prices (the customer's offer is read and decided in code; the reply may only quote prices that exist in the data)
 *   - the phone number (read from the message, not from the model)
 *   - what the customer's screen may see (product cards never carry the floor price)
 */

const price = (n) => `₹${n.toLocaleString("en-IN")}`;
const unique = (a) => [...new Set(a)];

export function createSalesAgent({ call = callJson } = {}) {
  /**
   * Starts a chat with the pack's opening line already in the transcript.
   * With `listingId` the chat is about that uploaded product: it is linked to it (chat_sessions.listing_id) and is the
   * product under discussion from the first message. Returns null for an unknown pack and throws 404 for an unknown listing.
   */
  async function start(packId, { listingId = null, source = "all", buyerId = null } = {}) {
    if (!SOURCES.includes(source)) throw httpError(400, "Unknown product source. Use demo or live.");
    if (listingId) source = "live"; // an uploaded product is a live one
    const pack = await getProductPack(packId, { source });
    if (!pack) return null;
    if (source === "live" && !pack.sells_listings) throw httpError(400, "This product pack does not sell uploaded listings.");
    const opening = openingMessage(pack);
    let focus = null;
    if (listingId) {
      focus = pack.products.find((p) => p.listing_id === listingId);
      if (!focus) throw httpError(404, "That uploaded product is not available in this product pack.");
    }
    const session = await sessions.createSession(packId, opening, { listingId: focus?.listing_id ?? null, focus: focus ? [focus.id] : [], source, buyerId });
    if (focus) await sessions.save(session, { products: [track(focus, null)] });
    return { session, opening, pack };
  }

  function respond(sessionId, rawMessage) {
    return sessions.serialised(sessionId, () => turn(sessionId, rawMessage));
  }

  async function turn(sessionId, rawMessage) {
    const session = await sessions.getSession(sessionId);
    if (!session) throw httpError(404, "Chat not found.");
    const pack = await getProductPack(session.pack_id, { source: session.state.source ?? "all" });
    if (!pack) throw httpError(404, "This product pack is no longer available.");

    const message = String(rawMessage ?? "").replace(/\s+/g, " ").trim().slice(0, config.sales.maxMessageChars);
    if (!message) throw httpError(400, "Type a message first.");
    if (session.messages.length >= config.sales.maxMessagesPerChat) throw httpError(429, "This chat is very long. Please start a new one.");

    const state = structuredClone(session.state);
    state.lowballs ??= {}; // product id -> how many far-too-low offers the customer made
    const script = detectScript(message, state.script ?? "latin");
    const hint = languageHint(message, state.language);
    const byId = new Map(pack.products.map((p) => [p.id, p]));

    // --- facts read in code ----------------------------------------------------------------------------------
    const phone = findPhone(message);
    if (phone) state.lead.phone = phone;

    // A product the customer names in this message becomes the one under discussion; two named at once is ambiguous.
    const named = namedProducts(pack.products, message);
    if (named.length === 1) state.focus = unique([...state.focus.filter((id) => id !== named[0].id), named[0].id]);

    let decision = null;
    let decisionPrice = null;
    let accepted = false; // the customer took a price in this very message
    let amounts = findAmounts(message);
    const focused = named.length > 1 ? null : byId.get(state.focus.at(-1));
    // A price written in a way the parser does not know ("9lap"): the model reads it, and code checks the result against the message.
    if (!amounts.length && focused?.status === "available" && focused.negotiable) {
      const offer = await readOffer(call, { message, product: focused, phone });
      if (offer) amounts = [offer];
    }
    if (amounts.length && focused && focused.status === "available") {
      const offer = amounts.find((a) => plausibleOffer(focused, a));
      if (offer) {
        const round = state.rounds[focused.id] ?? 0;
        const d = negotiate(focused, offer, round, { agreed: state.agreed[focused.id] ?? null });
        decisionPrice = d.price;
        if (d.action === "accept") {
          accepted = true;
          state.agreed[focused.id] = d.price;
          clearDoubts(state, focused.id); // they are taking the price: whatever they said before about walking away or reopening is over
          delete state.seller_alerts?.[focused.id]; // settled: nothing left for the seller to decide
        }
        if (d.action === "stand" || d.action === "counter") state.rounds[focused.id] = round + 1;
        // A first offer far too low is simply declined. A customer who keeps coming back with one is serious about bargaining,
        // so from the second time on the seller starts to move down the ladder like with any other offer (still never below the floor).
        if (d.action === "lowball") {
          const times = (state.lowballs[focused.id] = (state.lowballs[focused.id] ?? 0) + 1);
          if (times >= 2) state.rounds[focused.id] = round + 1;
        }
        // Remembered between messages: what the customer last offered and the price we stand at, so a reply that just
        // restates it ("so, do you agree?") is not mistaken for an invented price.
        (state.negotiation ??= {})[focused.id] = { offer, price: d.price };
        // The customer is holding at a price just under the seller's lowest: the seller is told, so they can decide for themselves.
        // Code decides this (it alone knows the floor); the model only gets to word what it may say about it.
        const near = d.action === "counter" && d.final && nearMiss(focused, offer);
        if (near) {
          const at = new Date().toISOString();
          const before = state.seller_alerts?.[focused.id];
          (state.seller_alerts ??= {})[focused.id] = { product_id: focused.id, product_name: focused.name, listing_id: focused.listing_id, offer, listed: focused.price, we_hold: d.price, first_at: before?.first_at ?? at, at };
        }
        decision = negotiationNote(d, { offer, product: focused, near });
      }
    } else if (amounts.length && !focused) {
      const budget = amounts.find((a) => a >= 5000);
      if (budget) state.lead.budget = budget; // no product under discussion yet: a price is a budget
    }

    // --- what the model gets to see -------------------------------------------------------------------------
    const recent = session.messages.filter((m) => m.role === "user").slice(-3).map((m) => m.content);
    const { products } = shortlist(pack.products, { query: [...recent, message].join(" "), budget: state.lead.budget, focusIds: state.focus });
    const missing = missingQuestions(pack, state);
    const allowedAmounts = allowedPrices({ pack, products, message: [...recent, message].join(" "), decisionPrice, state });
    const priceStatus = priceStatusOf(focused, state);

    const history = session.messages.slice(-config.sales.historyMessages).map((m) => ({ role: m.role, content: m.content }));
    const run = (notes = []) =>
      callWithGuards(
        call,
        { system: salesSystem({ pack, products, overview: overview(pack.products), state, hint, script, decision, missing, notes, priceStatus }), history, content: turnContent(message) },
      );

    // --- generate, then check what code can check -------------------------------------------------------------
    let out = await run();
    let reply = out.data.reply.trim();
    const problems = () => checkReply({ reply, data: out.data, script, hint, state, allowedAmounts, negotiating: !!focused?.negotiable });

    let found = problems();
    if (found.length) {
      console.warn(`[sales:${session.id}] reply rejected: ${found.map((p) => p.code).join(", ")}`);
      out = await run(found.map((p) => p.note));
      reply = out.data.reply.trim();
      found = problems();
    }

    let degraded = false;
    if (found.some((p) => p.fatal)) {
      // Would rather say "let me confirm" than quote a price that is not in the data.
      reply = safeMessage("confirm", out.data.language, script);
      state.handoff = true;
      degraded = true;
    }

    // --- update what we know ----------------------------------------------------------------------------------
    const d = out.data;
    state.language = d.switch_requested ? d.language : hint.confident && hint.language ? hint.language : d.language;
    state.script = d.switch_requested ? d.script : script;
    state.stage = state.handoff && degraded ? "handoff" : d.stage;
    if (d.customer_name.trim()) state.lead.name = d.customer_name.trim().slice(0, 60);
    if (d.visit_time.trim()) state.lead.visit_time = d.visit_time.trim().slice(0, 80);
    const allowedKeys = new Set(pack.qualifying_questions.map((q) => q.key));
    for (const r of d.requirements) if (allowedKeys.has(r.key) && r.value.trim()) state.requirements[r.key] = r.value.trim().slice(0, 200);
    if (d.wants_human) {
      state.handoff = true;
      if (!degraded) state.stage = "handoff";
    }
    if (focused) recordStance(state, focused.id, d.buyer_stance, { fresh: accepted });
    const mentioned = unique(d.mentioned_product_ids.filter((id) => byId.has(id)));
    // Photos: the model decides whether the customer asked for them; code decides which product and that it really has photos.
    const photoProduct = d.wants_photos ? byId.get(mentioned.length === 1 ? mentioned[0] : state.focus.at(-1)) : null;
    const gallery = photoProduct?.images.length ? { product_id: photoProduct.id, name: photoProduct.name, price: photoProduct.price, images: photoProduct.images } : null;
    if (mentioned.length) state.focus = unique([...state.focus.filter((id) => !mentioned.includes(id)), ...mentioned]).slice(-5);

    const now = new Date().toISOString();
    session.messages.push({ role: "user", content: message, at: now }, { role: "assistant", content: reply, at: now, language: state.language, script: d.script });
    session.state = state;
    // Products this turn touched: the one the customer named, the one a price was settled for, and the ones the reply talked about.
    const touched = unique([...(named.length === 1 ? [named[0].id] : []), ...(decisionPrice && focused ? [focused.id] : []), ...mentioned]);
    await sessions.save(session, { products: touched.map((id) => track(byId.get(id), state.agreed[id] ?? null)) });

    return {
      session_id: session.id,
      reply,
      language: state.language,
      script: d.script,
      stage: state.stage,
      handoff: state.handoff,
      degraded,
      lead: { ...state.lead },
      products: mentioned.filter((id) => id !== gallery?.product_id).map((id) => productCard(byId.get(id), state.agreed[id] ?? null)), // the gallery already shows its own product
      gallery,
      model: out.model,
    };
  }

  return { start, respond };
}

/**
 * The price in a message the amount parser found nothing in. Only asked when a number-like thing is there at all, and the
 * answer is used only if it is believable for the product and its digits really are in the message (so it cannot be invented).
 */
async function readOffer(call, { message, product, phone }) {
  const digits = normalizeDigits(message).replace(phone ? /[\d\s+-]{10,}/ : /$^/, " ");
  if (!/\d/.test(digits)) return null;
  try {
    const out = await call({ step: "offer", system: offerSystem(product), history: [], content: turnContent(message), schema: offerSchema, profile: "structured", maxTokens: 200 });
    const n = Math.round(Number(out.data?.offer_rupees));
    if (!Number.isFinite(n) || !plausibleOffer(product, n)) return null;
    const significant = String(n).replace(/0+$/, "");
    return normalizeDigits(message).replace(/[,.\s]/g, "").includes(significant) ? n : null;
  } catch (err) {
    console.warn("[sales] could not read an offer:", err.message);
    return null;
  }
}

function clearDoubts(state, id) {
  delete state.withdrawn?.[id];
  delete state.reopened?.[id];
}

/**
 * What the customer's latest message says about the deal, kept per product so the seller's view can tell a price that still
 * stands from one the buyer has walked back from. The agreed price itself is left alone: the agent keeps holding it.
 * A fresh acceptance this turn wins over the model's reading of the same message.
 */
export function recordStance(state, id, stance, { fresh = false } = {}) {
  if (fresh) return;
  if (stance === "walking_away") (state.withdrawn ??= {})[id] = true;
  else if (stance === "pushing_on_price") {
    if (state.agreed?.[id] != null) (state.reopened ??= {})[id] = true;
  } else clearDoubts(state, id); // engaged again: they are back in the conversation
}

/** What chat_session_products records about a product. */
const track = (p, agreed) => ({ product_id: p.id, listing_id: p.listing_id, source: p.source, agreed_price: agreed });

/** Qualifying questions from the pack that the customer has not answered yet. */
export function missingQuestions(pack, state) {
  return pack.qualifying_questions.filter((q) => {
    if (!q.required) return false;
    if (state.requirements[q.key]) return false;
    if (q.key === "budget" && state.lead.budget) return false;
    if (q.key === "looking_for" && state.focus.length) return false;
    return true;
  });
}

/** Whether it is time to talk about visiting / contact details: only once the price for the product under discussion is settled. */
export function priceStatusOf(product, state) {
  if (!product) return "no product under discussion";
  const agreed = state.agreed[product.id];
  if (agreed != null) return `AGREED at ${price(agreed)} for "${product.name}". The price is settled: you may now suggest the next step (visit, test ride, token) and collect contact details.`;
  if (product.status !== "available") return `"${product.name}" is ${product.status}: nothing to close on this one.`;
  if (!product.negotiable) return `FIXED at ${price(product.price)} for "${product.name}". If the customer says they want it, you may suggest the next step; otherwise keep helping and do not push a visit.`;
  const so = state.negotiation?.[product.id];
  const passedOn = state.seller_alerts?.[product.id] ? ` The customer's offer of ${price(state.seller_alerts[product.id].offer)} has been passed on to the seller, who will decide; you may ask for their phone number so the seller can get back to them, but do not promise the seller will agree.` : "";
  return `NOT SETTLED for "${product.name}". Do not suggest a visit, showroom, test ride, call or contact details yet, unless the customer asks about them. Never describe the price as fixed, final or non-negotiable: it is not fixed.${so ? ` So far the customer offered ${price(so.offer)} and your current price to them is ${price(so.price)}. If they reply without a new number ("that is my final offer", "do you agree?"), do not change your position: restate ${price(so.price)} kindly and confidently (you may quote it). If they are sticking to ${price(so.offer)}, do not ask them to confirm it and do not hint that you might move: acknowledge their position in a few friendly words and defend ${price(so.price)} in the way you judge best for this customer, using only DATA. Do not repeat what you already said earlier in the chat. Do not bring up a visit, test drive or showroom, and you do not have to end with a question. Never say "let me confirm with the team" for this.` : ""}${passedOn}`;
}

/** Prices the reply is allowed to contain: everything in the data it was shown, plus the customer's own numbers and the decision. */
function allowedPrices({ pack, products, message, decisionPrice, state }) {
  const text = JSON.stringify([pack.policies, pack.faqs, pack.business, products.map((p) => [p.specs, p.summary, p.highlights, p.condition, p.drawbacks])]);
  const set = new Set([...findAmounts(text), ...findAmounts(message), ...products.map((p) => p.price)]);
  if (decisionPrice) set.add(decisionPrice);
  // Prices already discussed in this chat: the customer's earlier offers, our standing prices, and any agreed price.
  for (const n of Object.values(state.negotiation ?? {})) {
    set.add(n.offer);
    set.add(n.price);
  }
  for (const a of Object.values(state.agreed ?? {})) set.add(a);
  return [...set];
}

function checkReply({ reply, data, script, hint, state, allowedAmounts, negotiating = false }) {
  const found = [];
  if (!reply) found.push({ code: "empty", fatal: true, note: "Your last reply was empty. Reply to the customer." });

  const expected = data.switch_requested ? data.script : script;
  if (reply && !replyMatchesScript(reply, expected)) {
    found.push({ code: "script", note: `Your reply was not written in the right script. Write it entirely in ${expected === "latin" ? "English (Latin) letters" : expected === "gujarati" ? "Gujarati script" : "Devanagari script"}, keeping brand and model names as they are.` });
  }

  // The customer's language, as far as code can tell, unless they asked to switch (then the model's choice stands).
  const wantLanguage = data.switch_requested ? data.language : hint.language ?? state.language;
  const languageProblem = reply && replyMatchesScript(reply, expected) ? replyLanguageProblem(reply, wantLanguage, expected) : null;
  if (languageProblem) found.push({ code: "language", note: `Your reply is not in the customer's language: ${languageProblem}. Keep it natural and short, and keep brand names and numbers as they are.` });

  const stray = findAmounts(reply).filter((a) => !allowedAmounts.some((ok) => Math.abs(ok - a) <= ok * 0.005));
  if (stray.length) {
    found.push({ code: "price", fatal: true, note: `You quoted ${stray.map(price).join(", ")}, which is not in the data or the negotiation decision. Quote only prices that appear in DATA (or the decision). If you do not have the price, say you will confirm it with the team.` });
  }

  // How much room the seller has is theirs to know. A percentage in a reply about a negotiable product is a discount figure.
  if (negotiating && PERCENT.test(reply)) {
    found.push({ code: "percent", fatal: true, note: "Your reply mentioned a percentage. Never mention percentages or how much discount there is; talk about the value of the item and, only when the NEGOTIATION DECISION gives one, the price in rupees." });
  }
  return found;
}

const PERCENT = /\d\s*%|\bper\s?cent|\bpercent|प्रतिशत|ટકા|फ़ीसदी|फीसदी/iu;

/**
 * The binding instruction for this turn when the customer has named a price. The agent is told what to do, never why the
 * seller can or cannot go lower: it does not know the floor and must not hint at how much room there is.
 */
function negotiationNote(d, { offer, product, near = false }) {
  const name = `"${product.name}"`;
  const listed = price(product.price);
  const passOn = "Their offer is close, so say you will pass it on to the seller, who will look at it and get back to them, and ask for their phone number so the seller can reach them. Do not promise the seller will agree, and do not say what the seller's limit is.";
  const never = "Never mention a percentage, a minimum, 'room', a limit, or how much discount there could be.";
  switch (d.action) {
    case "accept":
      return `The customer offered ${price(offer)} for ${name} and it is ACCEPTED at ${price(d.price)}. Confirm the deal warmly at that price and move to the next step (visit / test ride / contact details). Do not quote any other price. Do not say what the price used to be or how far off the offer was. ${never}`;
    case "stand":
      return `The customer offered ${price(offer)} for ${name}, listed at ${listed}. Do NOT lower the price yet and do not offer any other number. Acknowledge the offer kindly, then give one or two real reasons the item is worth the listed price, taken only from DATA (condition, highlights, history, what is included), in terms of what matters to this customer. Close in whatever way suits this customer and this moment (not about visiting, and a closing question is optional), and do not end on the same kind of question as your previous replies. Do not call the price "fixed" or "final", and do not say a lower price is or is not possible. ${never} Do not be pushy: one gentle point, not a speech.`;
    case "counter":
      if (d.repeat) return `The customer is still asking for less than ${price(d.price)} for ${name}. You have already told them ${price(d.price)} is the best you can do, so do not change it and do not repeat the sales pitch. Say kindly that you understand, that ${price(d.price)} is as far as you can go, and leave the door open: they are welcome to come back if they change their mind. Do not push, and do not bring up visiting.${near ? ` ${passOn}` : ""} ${never}`;
      if (d.final) return `The customer offered ${price(offer)} for ${name} (listed at ${listed}). You are not able to take that price just yet. The very best you can do is ${price(d.price)}: say so warmly, once, as the lowest you can go, and give a short reason it is a fair price (from DATA only). ${near ? passOn : "Then simply ask whether that works for them; do not bring up visiting yet."} Quote no other price. ${never}`;
      return `The customer offered ${price(offer)} for ${name} (listed at ${listed}). You are not able to take that price just yet, but you can meet them part of the way: ${price(d.price)}. Present it as something you are doing for them, not as a routine discount, add one brief reason the item is worth it (from DATA only), and ask whether that works for them. Quote no other price. Do not call the listed price "fixed" or "final", and do not call ${price(d.price)} your best, lowest or final price or say you cannot go lower: it is just where you can meet them now. ${never}`;
    case "lowball":
      return `The customer offered ${price(offer)} for ${name}, which is well below where this item is priced, so you are not able to take it, but you still want to sell THIS item to this customer. Stay at ${price(d.price)} for now. Sound warm, humble and keen, never blunt or hard (no "firm", "cannot", "final"): thank them for the offer, do not say it is "too low", "too far", "not workable" or "not possible", and do not lecture them on the price. In one or two friendly sentences show why this item is worth it for them (from DATA only: condition, highlights, what is included, warranty or services), then choose, from how this customer has been talking, the next move that best keeps them engaged and heading toward a deal on this item. Do not bring up a visit, test drive or showroom, and you do not have to end with a question. Do NOT suggest other products or "other options", do not suggest they look elsewhere, and do not give up on this item. Quote no other price. ${never}`;
    case "settled":
      return `A price of ${price(d.price)} for ${name} was already agreed in this chat, and the customer now offers ${price(offer)}. Politely stay with the agreed ${price(d.price)} and move to the next step. Quote no other price. ${never}`;
    default:
      return `The customer asked for a lower price on ${name}, but the price is fixed at ${price(d.price)}. Say so kindly, point to the value, and quote no other price.`;
  }
}

/** `callJson` with the model's own mistakes surfaced as a thrown, user-presentable error. */
async function callWithGuards(call, { system, history, content }) {
  try {
    return await call({ step: "chat", system, history, content, schema: turnSchema, profile: "descriptive", maxTokens: config.sales.maxTokens });
  } catch (err) {
    console.error("[sales] model call failed:", err.message);
    throw httpError(502, "The assistant could not answer just now. Please try again in a moment.");
  }
}

export function httpError(status, message) {
  return Object.assign(new Error(message), { status });
}

export const salesAgent = createSalesAgent({ call: (args) => (config.mock ? mockTurn(args) : callJson(args)) });

// ---- mock mode: a plausible fixed reply, no network ----------------------------------------------------------------

function mockTurn({ system, schema }) {
  if (schema === offerSchema) return { data: { offer_rupees: 0 }, model: "mock", elapsed_ms: 0, attempts: 1 };
  const first = /"id":"([^"]+)","name":"([^"]+)"/.exec(system);
  const script = /Gujarati script/.test(system) ? "gujarati" : /Devanagari/.test(system) ? "devanagari" : "latin";
  const reply = { gujarati: "(ડેમો) નમસ્તે! તમે શું શોધી રહ્યા છો?", devanagari: "(डेमो) नमस्ते! आप क्या ढूँढ रहे हैं?", latin: first ? `(demo) I'd suggest the ${first[2]}. Want the details?` : "(demo) Hi! What are you looking for?" }[script];
  return {
    data: { reply, language: script === "gujarati" ? "gujarati" : script === "devanagari" ? "hindi" : "english", script, switch_requested: false, stage: "discovery", mentioned_product_ids: first ? [first[1]] : [], customer_name: "", requirements: [], visit_time: "", wants_human: false, wants_photos: false, buyer_stance: "engaged" },
    model: "mock",
    elapsed_ms: 0,
    attempts: 1,
  };
}
