import { config } from "./config.js";
import { parsePriceInfo } from "./pricing.js";

/**
 * Market data by reading public listing pages in a headless browser (no search API, no Google).
 *
 * For a category we know a source for, build the page URL from the item's brand / model / city, load it
 * in Chromium (so the page's JavaScript runs), and read the listing cards out of the page text.
 *
 * Sources ("adapters") were checked by hand to render per-listing year, km, city and price:
 *   - BikeWale  two-wheelers
 *   - CarWale   cars
 * OLX and Droom were tested too; they refuse automated browsers (connection reset / 403). We do not try
 * to get around that: a source that blocks us is simply reported as blocked. Categories with no adapter
 * (electronics, furniture, other) say so instead of guessing.
 *
 * Politeness: one or two page loads per source per listing, results cached, images/fonts not downloaded,
 * pages one at a time. Only brand / model / city leave the server (in the URL); photos never do.
 *
 * Never throws: returns { status: "ok" | "unavailable" | "error", ... } like the Gemini provider does.
 */

// ---------------------------------------------------------------------------
// reading listing cards out of page text
// ---------------------------------------------------------------------------

const PRICE_LINE = /^₹\s?\d[\d,]*(?:\.\d+)?(?:\s?(?:Lakh|Lac|Crore|Cr|L|K))?$/i;
const TITLE_LINE = /^(?:19|20)\d\d\s+\S/;

/**
 * Listing cards share one shape on these sites:
 *     2017 Honda Activa Standard (BS IV)            <- title, starts with the year
 *     40,000 km  |  Petrol  |  Korba                <- details
 *     ₹ 35,000                                      <- asking price (a struck-through new price may follow)
 * Everything else on the page (filters, EMI, ads) is ignored because it does not fit that shape.
 */
export function parseCards(text, platform) {
  const lines = String(text ?? "").split("\n").map((l) => l.replace(/\s+/g, " ").trim()).filter(Boolean);
  const out = [];
  for (let i = 0; i + 2 < lines.length; i++) {
    if (!TITLE_LINE.test(lines[i]) || !/\bkm\b/i.test(lines[i + 1]) || lines[i + 1].length > 120) continue;
    let price = null;
    for (let j = i + 2; j <= i + 4 && j < lines.length; j++) {
      if (PRICE_LINE.test(lines[j])) {
        price = lines[j];
        break;
      }
    }
    if (!price || !parsePriceInfo(price).value) continue;
    out.push({ platform, title: lines[i], price, details: lines[i + 1].replace(/\s*\|\s*/g, " | ") });
  }
  return out;
}

// ---------------------------------------------------------------------------
// source adapters
// ---------------------------------------------------------------------------

export const slugify = (s) => String(s ?? "").toLowerCase().replace(/&/g, " and ").replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");

/** "Maruti Suzuki" + "Swift VXi" -> ["maruti-suzuki-swift-vxi", "maruti-suzuki-swift"]  (longest first, at most 3). */
export function modelSlugs(brand, model) {
  const b = slugify(brand);
  const words = String(model ?? "").split(/\s+/).filter(Boolean);
  const out = [];
  for (let n = words.length; n >= 1 && out.length < 3; n--) {
    const s = slugify(`${b} ${words.slice(0, n).join(" ")}`);
    if (b && s && !out.includes(s)) out.push(s);
  }
  return out;
}

/** First word of the city: "Pune, Maharashtra" -> "pune". Empty when unknown. */
export const citySlug = (city) => slugify(String(city ?? "").split(/[,/(]/)[0]);

export const ADAPTERS = [
  {
    id: "bikewale",
    platform: "BikeWale",
    categories: ["two_wheeler"],
    // City page first (more relevant), then all-India when the city has few listings.
    urls: (slug, city) => [city && `https://www.bikewale.com/used/${slug}-bikes-in-${city}/`, `https://www.bikewale.com/used/${slug}-bikes-in-india/`].filter(Boolean),
    landedOn: (url, slug) => new URL(url).pathname.includes(slug),
  },
  {
    id: "carwale",
    platform: "CarWale",
    categories: ["car"],
    // CarWale redirects "-cars-in-<city>" to /used/<city>/<model>/; without a city it picks one itself.
    urls: (slug, city) => [`https://www.carwale.com/used/${slug}-cars-in-${city || "india"}/`],
    landedOn: (url, slug) => new URL(url).pathname.includes(slug),
  },
];

export const adapterFor = (pack) => ADAPTERS.filter((a) => a.categories.includes(pack.id));

// ---------------------------------------------------------------------------
// the browser (one shared Chromium, loaded lazily, pages one at a time)
// ---------------------------------------------------------------------------

let browserPromise = null;
let queue = Promise.resolve();
const cache = new Map(); // url -> { at, page }

async function getBrowser() {
  if (!browserPromise) {
    browserPromise = import("playwright")
      .then(({ chromium }) => chromium.launch({ headless: true }))
      .catch((err) => {
        browserPromise = null;
        throw new Error(`Browser not available (${err.message.split("\n")[0]}). Run "npx playwright install chromium".`);
      });
  }
  return browserPromise;
}

export async function closeBrowser() {
  if (!browserPromise) return;
  const p = browserPromise;
  browserPromise = null;
  try {
    await (await p).close();
  } catch {
    /* already gone */
  }
}
process.once("exit", () => void closeBrowser());

const BLOCK_TEXT = /captcha|access denied|are you (?:a )?(?:human|robot)|unusual traffic|request blocked|verify you are/i;

/** Loads one URL in a fresh page. Resolves { status, url, title, text, blocked }. Serialised: one page at a time. */
export function fetchPage(url, { timeoutMs = 25000 } = {}) {
  const run = async () => {
    const hit = cache.get(url);
    if (hit && Date.now() - hit.at < config.market.cacheMinutes * 60000) return hit.page;

    const browser = await getBrowser();
    const ctx = await browser.newContext({ locale: "en-IN", timezoneId: "Asia/Kolkata", viewport: { width: 1366, height: 900 } });
    try {
      const page = await ctx.newPage();
      await page.route("**/*", (r) => (["image", "media", "font"].includes(r.request().resourceType()) ? r.abort() : r.continue()));
      const res = await page.goto(url, { waitUntil: "domcontentloaded", timeout: timeoutMs });
      await page.waitForTimeout(3000); // let client-side rendering put the cards on the page
      const text = await page.evaluate(() => document.body?.innerText ?? "");
      const status = res?.status() ?? 0;
      const out = { status, url: page.url(), title: await page.title(), text, blocked: [403, 429].includes(status) || (text.length < 3000 && BLOCK_TEXT.test(text)) };
      if (!out.blocked && status === 200) cache.set(url, { at: Date.now(), page: out });
      return out;
    } finally {
      await ctx.close().catch(() => {});
    }
  };
  const result = queue.then(run, run);
  queue = result.catch(() => {});
  return result;
}

// ---------------------------------------------------------------------------
// the provider
// ---------------------------------------------------------------------------

export async function scrapeMarket(pack, fields, city, { fetchPageImpl = fetchPage } = {}) {
  const base = { provider: "scrape", searched_at: new Date().toISOString(), region: "India" };
  const adapters = adapterFor(pack);
  if (!adapters.length) {
    return { ...base, status: "unavailable", reason: `No listing source is set up for "${pack.label}" yet. Sources exist for two-wheelers (BikeWale) and cars (CarWale).` };
  }

  const brand = fields.brand?.found ? fields.brand.value : null;
  const model = fields.model?.found ? fields.model.value : null;
  if (!brand || !model) {
    return { ...base, status: "unavailable", reason: "The brand and model were not identified, so there is no page to look up. Add them and run again." };
  }

  const where = citySlug(city);
  const listings = [];
  const sources = [];
  const notes = [];

  for (const a of adapters) {
    let found = false;
    let pages = 0;
    for (const slug of modelSlugs(brand, model)) {
      if (found || pages >= 4) break;
      for (const url of a.urls(slug, where)) {
        if (pages >= 4) break;
        pages++;
        let page;
        try {
          page = await fetchPageImpl(url);
        } catch (err) {
          notes.push(`${a.platform}: ${err.message}`);
          if (/Browser not available/.test(err.message)) return { ...base, status: "error", reason: err.message };
          continue;
        }
        if (page.blocked) {
          notes.push(`${a.platform} blocked automated access (HTTP ${page.status}); skipped.`);
          break;
        }
        if (page.status !== 200 || !a.landedOn(page.url, slug)) continue; // no such model page; try a shorter model name
        const cards = parseCards(page.text, a.platform);
        if (!cards.length) continue;
        found = true;
        listings.push(...cards);
        sources.push({ title: page.title, url: page.url });
        if (listings.length >= 12) break; // enough; do not load the all-India page when the city has plenty
      }
    }
    if (!found && !notes.some((n) => n.startsWith(a.platform))) notes.push(`${a.platform}: no page found for "${brand} ${model}".`);
  }

  const unique = dedupe(listings).slice(0, 40);
  if (!unique.length) {
    return { ...base, status: "unavailable", reason: notes.join(" ") || "No listings were found.", sources };
  }
  return {
    ...base,
    status: "ok",
    attributes_searched: [`Brand: ${brand}`, `Model: ${model}`, ...(where ? [`City: ${where}`] : [])],
    summary: summarise(unique),
    listings: unique,
    sources,
    notes,
    note: "Read from public listing pages (asking prices, not sale prices). Verify on the source pages before relying on them.",
  };
}

function dedupe(items) {
  const seen = new Set();
  return items.filter((l) => {
    const k = `${l.platform}|${l.title}|${l.price}|${l.details}`.toLowerCase();
    return seen.has(k) ? false : (seen.add(k), true);
  });
}

function summarise(listings) {
  const prices = listings.map((l) => parsePriceInfo(l.price).value).filter(Boolean).sort((a, b) => a - b);
  if (!prices.length) return "";
  const med = prices[prices.length >> 1];
  const inr = (n) => `Rs ${n.toLocaleString("en-IN")}`;
  return `${listings.length} listings read from ${[...new Set(listings.map((l) => l.platform))].join(" and ")}; asking prices from ${inr(prices[0])} to ${inr(prices[prices.length - 1])}, middle about ${inr(med)}.`;
}
