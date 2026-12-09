import { config } from "../config.js";
import { normalizeDigits } from "./language.js";

/**
 * Picks the products worth showing the model on this turn, so the prompt stays small however big the catalogue is
 * and the model only ever talks about products that really exist. Small catalogues are passed whole.
 */

const STOP = new Set("a an the is are am i me my we you your to for of in on at it and or with want need looking show tell about any please can do have has what which how much price rate".split(" "));

const tokens = (s) =>
  normalizeDigits(s)
    .toLowerCase()
    .match(/[\p{L}\p{M}\p{N}]+/gu)
    ?.filter((w) => w.length > 1 && !STOP.has(w)) ?? [];

function haystack(p) {
  return [p.name, p.brand, p.category, p.condition, p.summary, ...p.tags, ...p.highlights, ...Object.values(p.specs).map(String)].join(" ");
}

/**
 * @param {object[]} products   normalised products
 * @param {{query?:string, budget?:number|null, focusIds?:string[]}} ctx
 * @returns {{products: object[], matched: boolean}}  `matched` = the query actually pointed at something
 */
export function shortlist(products, { query = "", budget = null, focusIds = [] } = {}) {
  const { fullCatalogMax, shortlistSize } = config.sales;
  if (products.length <= fullCatalogMax) return { products, matched: false };

  const q = new Set(tokens(query));
  const scored = products.map((p) => {
    const hay = new Set(tokens(haystack(p)));
    let score = 0;
    for (const w of q) if (hay.has(w)) score += tokens(p.name).includes(w) ? 3 : 1;
    if (budget) score += p.price <= budget * 1.1 ? 1 : -1;
    if (focusIds.includes(p.id)) score += 5; // keep whatever we are already discussing in view
    if (p.status === "sold") score -= 2;
    return { p, score };
  });
  scored.sort((a, b) => b.score - a.score || a.p.price - b.p.price);

  const matched = scored.some((x) => x.score > 0 && !focusIds.includes(x.p.id));
  if (matched) return { products: scored.slice(0, shortlistSize).map((x) => x.p), matched };

  // Nothing matched (e.g. "hello", or words in another script): show a spread across categories instead of a random few.
  const byCat = new Map();
  for (const { p } of scored) (byCat.get(p.category) ?? byCat.set(p.category, []).get(p.category)).push(p);
  const picks = [];
  while (picks.length < shortlistSize && [...byCat.values()].some((l) => l.length)) for (const l of byCat.values()) if (l.length && picks.length < shortlistSize) picks.push(l.shift());
  const focused = products.filter((p) => focusIds.includes(p.id) && !picks.includes(p));
  return { products: [...focused, ...picks].slice(0, shortlistSize), matched: false };
}

/** One line per category: how many items and the price range. Lets the agent answer "what do you have?" for the whole catalogue. */
export function overview(products) {
  const cats = new Map();
  for (const p of products.filter((x) => x.status !== "sold")) {
    const c = cats.get(p.category || "Other") ?? { n: 0, min: Infinity, max: 0 };
    c.n++;
    c.min = Math.min(c.min, p.price);
    c.max = Math.max(c.max, p.price);
    cats.set(p.category || "Other", c);
  }
  return [...cats.entries()].map(([name, c]) => ({ category: name, items: c.n, price_from: c.min, price_to: c.max }));
}

/**
 * Products the message names outright, by a word that identifies that product alone ("swift", "activa", "thinkpad").
 * Words shared by several products ("honda", "2019") do not count. Lets "what about the Activa for 60k?" move the
 * conversation to the Activa instead of being read as an offer on the car discussed before.
 */
export function namedProducts(products, message) {
  const q = new Set(tokens(message));
  const nameTokens = products.map((p) => new Set(tokens(p.name)));
  return products.filter((p, i) => {
    const mine = [...nameTokens[i]].filter((w) => !/^\d+$/.test(w) && !nameTokens.some((t, j) => j !== i && t.has(w)));
    return mine.some((w) => q.has(w));
  });
}
