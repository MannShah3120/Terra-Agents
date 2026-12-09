import { config } from "./config.js";
import { scrapeMarket } from "./marketScrape.js";

/**
 * "Has this kind of item been listed elsewhere?"
 *
 * Providers (MARKET_PROVIDER, comma separated, tried in order; default "scrape"):
 *   scrape  reads public listing pages in a headless browser            -> marketScrape.js
 *   gemini  asks Gemini with Google Search grounding (needs a billed Google AI project)
 *
 * The Gemini provider uses Gemini with Google Search grounding to look for current listings of the same kind of item
 * on resale platforms. Only the extracted attributes (brand, model, year, km, city...) are sent;
 * photos never leave the server in this step. This is NOT a reverse image search.
 *
 * Never throws: any problem becomes { status: "unavailable" | "error" | "disabled" } so a failed
 * market check can not fail the listing.
 */

const ENDPOINT = "https://generativelanguage.googleapis.com/v1beta/models";

export function marketConfig() {
  const key = process.env.GEMINI_API_KEY;
  return {
    enabled: process.env.MARKET_SEARCH !== "0" && !!key,
    providers: (process.env.MARKET_PROVIDER || "scrape").split(",").map((x) => x.trim().toLowerCase()).filter(Boolean),
    key,
    model: process.env.MARKET_SEARCH_MODEL || process.env.GEMINI_MODEL || "gemini-3.5-flash-lite",
    region: process.env.MARKET_REGION || "India",
    timeoutMs: Number(process.env.MARKET_SEARCH_TIMEOUT_MS) || 45000,
  };
}

/** Compact description of the item from the extracted record (public, found, scalar fields only). */
export function describeItem(pack, fields, city) {
  const parts = [];
  for (const [key, f] of Object.entries(fields)) {
    if (!f.found || f.private || f.confidence === "low") continue;
    const v = Array.isArray(f.value) ? f.value.join(", ") : f.value;
    if (v === "" || v === null) continue;
    parts.push(`${f.label}: ${v}${f.unit ? " " + f.unit : ""}`);
  }
  return { category: pack.label, attributes: parts, city: city || null };
}

function prompt(item, region) {
  return `You help a private seller check the market before posting a listing.
Item category: ${item.category}
Item details:
${item.attributes.map((a) => `- ${a}`).join("\n") || "- (few details known)"}
${item.city ? `Seller location: ${item.city}` : ""}
Region: ${region}

Search the web for CURRENT listings of the same kind of used item on resale marketplaces that are relevant for this category and region.
Reply in exactly this format and nothing else:
- up to 8 lines, one per listing you actually found in the search results:  PLATFORM | TITLE | PRICE | KEY DETAILS
  PRICE is the listed asking price in Indian rupees, written as one amount (e.g. Rs 450000), never a range and never a monthly EMI.
  KEY DETAILS should include the manufacture year and kilometres driven (for vehicles) or storage/size/age (for other items) when the listing shows them, plus the city.
  Only include listings for the same make and model as the item above, not other models of the same brand.
- then one final line:  SUMMARY: <1-2 sentences on the typical asking-price range and how common this item is>
If you found no real listings, reply with the single line NONE followed by the SUMMARY line.
Never invent listings, prices or URLs. Only report what the search results show.`;
}

export function parseAnswer(text) {
  const listings = [];
  let summary = "";
  for (const raw of String(text).split("\n")) {
    const line = raw.trim().replace(/^[-*•]\s*/, "");
    if (!line || /^none\b/i.test(line)) continue;
    if (/^summary\s*:/i.test(line)) {
      summary = line.replace(/^summary\s*:\s*/i, "").trim();
      continue;
    }
    const cells = line.split("|").map((c) => c.trim());
    if (cells.length >= 3) listings.push({ platform: cells[0], title: cells[1], price: cells[2], details: cells.slice(3).join(" | ") });
  }
  return { listings: listings.slice(0, 8), summary };
}

export function parseSources(metadata = {}) {
  const seen = new Set();
  const out = [];
  for (const chunk of metadata.groundingChunks ?? []) {
    const w = chunk.web;
    if (!w?.uri || seen.has(w.uri)) continue;
    seen.add(w.uri);
    out.push({ title: w.title || "", url: w.uri });
  }
  return out.slice(0, 10);
}

export async function searchMarket(pack, fields, city, opts = {}) {
  if (config.mock) {
    return { status: "ok", mock: true, summary: "Mock market check.", listings: [95000, 105000, 100000, 110000].map((p, i) => ({ platform: "MockPlatform", title: `Mock listing ${i + 1}`, price: `Rs ${p.toLocaleString("en-IN")}`, details: "Mock city" })), sources: [{ title: "mock", url: "https://example.com" }] };
  }
  if (process.env.MARKET_SEARCH === "0") return { status: "disabled", reason: "Market check is off (MARKET_SEARCH=0)." };

  let best = null; // the most informative non-ok answer, in case no provider succeeds
  for (const provider of marketConfig().providers) {
    let r = null;
    try {
      if (provider === "scrape") r = await scrapeMarket(pack, fields, city, opts.scrape);
      else if (provider === "gemini") r = await searchGemini(pack, fields, city, opts);
    } catch (err) {
      r = { status: "error", reason: err.message };
    }
    if (!r) continue;
    if (r.status === "ok") return r;
    if (!best || (best.status === "disabled" && r.status !== "disabled")) best = r;
  }
  return best ?? { status: "disabled", reason: "No market provider is configured (set MARKET_PROVIDER to scrape or gemini)." };
}

export async function searchGemini(pack, fields, city, { fetchImpl = fetch } = {}) {
  const cfg = marketConfig();
  if (!cfg.enabled) return { status: "disabled", reason: "Gemini market search is off (MARKET_SEARCH=0 or no GEMINI_API_KEY)." };

  const item = describeItem(pack, fields, city);
  const query = prompt(item, cfg.region);
  const base = { searched_at: new Date().toISOString(), region: cfg.region, model: cfg.model };

  try {
    const res = await fetchImpl(`${ENDPOINT}/${cfg.model}:generateContent`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-goog-api-key": cfg.key },
      body: JSON.stringify({
        contents: [{ role: "user", parts: [{ text: query }] }],
        tools: [{ google_search: {} }],
        generationConfig: { temperature: 0.2 },
      }),
      signal: AbortSignal.timeout(cfg.timeoutMs),
    });
    const body = await res.json().catch(() => ({}));

    if (res.status === 429) {
      return { ...base, status: "unavailable", reason: "Google Search grounding quota exceeded for this API key. It usually needs a billed Google AI project." };
    }
    if (!res.ok) return { ...base, status: "error", reason: body.error?.message || `HTTP ${res.status}` };

    const cand = body.candidates?.[0];
    const text = (cand?.content?.parts ?? []).map((p) => p.text ?? "").join("");
    const { listings, summary } = parseAnswer(text);
    return {
      ...base,
      status: "ok",
      attributes_searched: item.attributes,
      summary,
      listings,
      sources: parseSources(cand?.groundingMetadata),
      note: "Summarised by AI from web search results. Verify on the source pages before relying on prices.",
    };
  } catch (err) {
    return { ...base, status: "error", reason: err.name === "TimeoutError" ? "Search timed out." : err.message };
  }
}
