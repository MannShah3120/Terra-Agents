import { config } from "../config.js";
import { callJson } from "../llm.js";
import { findAmounts, findPhone } from "./amount.js";
import { getProductPack, openingMessage, productCard } from "./catalog.js";
import { detectScript, languageHint, replyLanguageProblem, replyMatchesScript, safeMessage } from "./language.js";
import { negotiate, plausibleOffer } from "./negotiation.js";
import { salesSystem, turnContent, turnSchema } from "./prompts.js";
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
  async function start(packId, { listingId = null } = {}) {
    const pack = await getProductPack(packId);
    if (!pack) return null;
    const opening = openingMessage(pack);
    let focus = null;
    if (listingId) {
      focus = pack.products.find((p) => p.listing_id === listingId);
      if (!focus) throw httpError(404, "That uploaded product is not available in this product pack.");
    }
    const session = await sessions.createSession(packId, opening, { listingId: focus?.listing_id ?? null, focus: focus ? [focus.id] : [] });
    if (focus) await sessions.save(session, { products: [track(focus, null)] });
    return { session, opening, pack };
  }

  function respond(sessionId, rawMessage) {
    return sessions.serialised(sessionId, () => turn(sessionId, rawMessage));
  }

  async function turn(sessionId, rawMessage) {
    const session = await sessions.getSession(sessionId);
    if (!session) throw httpError(404, "Chat not found.");
    const pack = await getProductPack(session.pack_id);
    if (!pack) throw httpError(404, "This product pack is no longer available.");

    const message = String(rawMessage ?? "").replace(/\s+/g, " ").trim().slice(0, config.sales.maxMessageChars);
    if (!message) throw httpError(400, "Type a message first.");
    if (session.messages.length >= config.sales.maxMessagesPerChat) throw httpError(429, "This chat is very long. Please start a new one.");

    const state = structuredClone(session.state);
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
    const amounts = findAmounts(message);
    const focused = named.length > 1 ? null : byId.get(state.focus.at(-1));
    if (amounts.length && focused && focused.status === "available") {
      const offer = amounts.find((a) => plausibleOffer(focused, a));
      if (offer) {
        const d = negotiate(focused, offer, state.rounds[focused.id] ?? 0);
        decisionPrice = d.price;
        if (d.action === "accept") {
          state.agreed[focused.id] = d.price;
          decision = `The customer offered ${price(offer)} for "${focused.name}" and it is ACCEPTED at ${price(d.price)}. Confirm the deal warmly at that price and move to the next step (visit / test ride / contact details). Do not quote any other price.`;
        } else if (d.action === "counter") {
          state.rounds[focused.id] = (state.rounds[focused.id] ?? 0) + 1;
          decision = `The customer offered ${price(offer)} for "${focused.name}" (listed at ${price(focused.price)}). You cannot accept that. Counter at ${price(d.price)}${d.final ? ` and say that is the best you can do` : ""}. Be polite, explain the value briefly, and quote no other price. Do not call the listed price "fixed" or "final" - you are offering a better price.`;
        } else {
          decision = `The customer asked for a lower price on "${focused.name}", but the price is fixed at ${price(d.price)}. Say so kindly, point to the value, and quote no other price.`;
        }
      }
    } else if (amounts.length && !focused) {
      const budget = amounts.find((a) => a >= 5000);
      if (budget) state.lead.budget = budget; // no product under discussion yet: a price is a budget
    }

    // --- what the model gets to see -------------------------------------------------------------------------
    const recent = session.messages.filter((m) => m.role === "user").slice(-3).map((m) => m.content);
    const { products } = shortlist(pack.products, { query: [...recent, message].join(" "), budget: state.lead.budget, focusIds: state.focus });
    const missing = missingQuestions(pack, state);
    const allowedAmounts = allowedPrices({ pack, products, message, decisionPrice });

    const history = session.messages.slice(-config.sales.historyMessages).map((m) => ({ role: m.role, content: m.content }));
    const run = (notes = []) =>
      callWithGuards(
        call,
        { system: salesSystem({ pack, products, overview: overview(pack.products), state, hint, script, decision, missing, notes }), history, content: turnContent(message) },
      );

    // --- generate, then check what code can check -------------------------------------------------------------
    let out = await run();
    let reply = out.data.reply.trim();
    const problems = () => checkReply({ reply, data: out.data, script, hint, state, allowedAmounts });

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
    const mentioned = unique(d.mentioned_product_ids.filter((id) => byId.has(id)));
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
      products: mentioned.map((id) => productCard(byId.get(id), state.agreed[id] ?? null)),
      model: out.model,
    };
  }

  return { start, respond };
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

/** Prices the reply is allowed to contain: everything in the data it was shown, plus the customer's own numbers and the decision. */
function allowedPrices({ pack, products, message, decisionPrice }) {
  const text = JSON.stringify([pack.policies, pack.faqs, pack.business, products.map((p) => [p.specs, p.summary, p.highlights, p.condition, p.drawbacks])]);
  const set = new Set([...findAmounts(text), ...findAmounts(message), ...products.map((p) => p.price)]);
  if (decisionPrice) set.add(decisionPrice);
  return [...set];
}

function checkReply({ reply, data, script, hint, state, allowedAmounts }) {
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
  return found;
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

function mockTurn({ system }) {
  const first = /"id":"([^"]+)","name":"([^"]+)"/.exec(system);
  const script = /Gujarati script/.test(system) ? "gujarati" : /Devanagari/.test(system) ? "devanagari" : "latin";
  const reply = { gujarati: "(ડેમો) નમસ્તે! તમે શું શોધી રહ્યા છો?", devanagari: "(डेमो) नमस्ते! आप क्या ढूँढ रहे हैं?", latin: first ? `(demo) I'd suggest the ${first[2]}. Want the details?` : "(demo) Hi! What are you looking for?" }[script];
  return {
    data: { reply, language: script === "gujarati" ? "gujarati" : script === "devanagari" ? "hindi" : "english", script, switch_requested: false, stage: "discovery", mentioned_product_ids: first ? [first[1]] : [], customer_name: "", requirements: [], visit_time: "", wants_human: false },
    model: "mock",
    elapsed_ms: 0,
    attempts: 1,
  };
}
