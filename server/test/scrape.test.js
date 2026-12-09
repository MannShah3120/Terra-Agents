import { test } from "node:test";
import assert from "node:assert/strict";

delete process.env.MOCK_LLM;
delete process.env.MARKET_SEARCH;
delete process.env.MARKET_PROVIDER;

const S = await import("../src/marketScrape.js");
const { searchMarket } = await import("../src/marketSearch.js");
const { estimatePrice } = await import("../src/pricing.js");
const { loadPacks, getPack } = await import("../src/packs.js");
loadPacks();

// Text as innerText returns it on BikeWale / CarWale (trimmed from a real page).
const BIKEWALE_TEXT = `
Sort By:
Price - Low to High
2012 Honda Activa Standard
13,702 km  |  Petrol  |  Navi Mumbai
₹ 28,000
Get Seller Details
2017 Honda Activa Standard (BS IV)
40,000 km  |  Petrol  |  Korba
₹ 35,000
Get Seller Details
2014 Honda Activa Standard
32,000 km  |  Petrol  |  Gwalior
₹ 2 Lakh
Get Seller Details
Select Price Range
Rs. 1000 - Rs. 20,000
`;
const CARWALE_TEXT = `
Featured
2022 Maruti Suzuki Grand Vitara Zeta Plus Intelligent Hybrid eCVT [2022-2023]
22,270 km  |  Hybrid (Electric + Petrol)  |  Makarba, Ahmedabad
₹ 12.65 Lakh

Rs. 13.5 Lakh

EMI at
₹22,767
Make Offer
2017 Maruti Suzuki Baleno Delta 1.2
28,375 km  |  Petrol  |  Mulund (W), Mumbai
₹ 4.55 Lakh
EMI at
₹8,189
`;

const f = (value) => ({ found: true, value, confidence: "high" });

test("parseCards reads year / km / price cards and ignores filters, EMI and struck-through prices", () => {
  const c = S.parseCards(BIKEWALE_TEXT, "BikeWale");
  assert.equal(c.length, 3);
  assert.deepEqual(c[0], { platform: "BikeWale", title: "2012 Honda Activa Standard", price: "₹ 28,000", details: "13,702 km | Petrol | Navi Mumbai" });
  const w = S.parseCards(CARWALE_TEXT, "CarWale");
  assert.deepEqual(w.map((x) => x.price), ["₹ 12.65 Lakh", "₹ 4.55 Lakh"], "first price after the details, not the old new-car price or EMI");
  assert.deepEqual(S.parseCards("nothing here\n₹ 5,000", "x"), []);
  assert.deepEqual(S.parseCards(null, "x"), []);
});

test("slugs: model names fall back from specific to general; city is its first word", () => {
  assert.deepEqual(S.modelSlugs("Maruti Suzuki", "Swift VXi"), ["maruti-suzuki-swift-vxi", "maruti-suzuki-swift"]);
  assert.deepEqual(S.modelSlugs("Honda", "Activa"), ["honda-activa"]);
  assert.deepEqual(S.modelSlugs("Mercedes-Benz", "C 200 Avantgarde Edition").length, 3);
  assert.equal(S.citySlug("Pune, Maharashtra"), "pune");
  assert.equal(S.citySlug("Navi Mumbai"), "navi-mumbai");
  assert.equal(S.citySlug(""), "");
});

const pages = (map) => async (url) => {
  const hit = Object.entries(map).find(([k]) => url.includes(k));
  if (!hit) return { status: 404, url, title: "Page Not Found", text: "", blocked: false };
  return typeof hit[1] === "function" ? hit[1](url) : { status: 200, url, title: "Used Honda Activa", text: hit[1], blocked: false };
};

test("scrapeMarket builds the city page, tries a shorter model name when the first has no page, and returns listings + sources", async () => {
  const seen = [];
  const fetchPageImpl = async (url) => {
    seen.push(url);
    return pages({ "honda-activa-bikes-in-pune": BIKEWALE_TEXT, "honda-activa-bikes-in-india": BIKEWALE_TEXT })(url);
  };
  const r = await S.scrapeMarket(getPack("two_wheeler"), { brand: f("Honda"), model: f("Activa 6G") }, "Pune, Maharashtra", { fetchPageImpl });
  assert.equal(r.status, "ok");
  assert.equal(r.provider, "scrape");
  assert.equal(r.listings.length, 3);
  assert.ok(seen[0].includes("honda-activa-6g-bikes-in-pune"), seen[0]);
  assert.ok(seen.some((u) => u.includes("honda-activa-bikes-in-pune")), "fell back to the shorter model name");
  assert.match(r.summary, /3 listings read from BikeWale/);
  assert.equal(r.sources[0].url.includes("bikewale"), true);
});

test("a redirect to some other page (no such model) is not mistaken for the model page", async () => {
  const fetchPageImpl = async () => ({ status: 200, url: "https://www.bikewale.com/used/honda-bikes-in-india/", title: "Used Honda", text: BIKEWALE_TEXT, blocked: false });
  const r = await S.scrapeMarket(getPack("two_wheeler"), { brand: f("Honda"), model: f("Zzz") }, "", { fetchPageImpl });
  assert.equal(r.status, "unavailable");
});

test("blocked sites, browser failures and unsupported categories never throw and say why", async () => {
  const blocked = await S.scrapeMarket(getPack("car"), { brand: f("Maruti Suzuki"), model: f("Swift") }, "Pune", { fetchPageImpl: async (url) => ({ status: 403, url, title: "", text: "", blocked: true }) });
  assert.equal(blocked.status, "unavailable");
  assert.match(blocked.reason, /blocked automated access/);

  const noBrowser = await S.scrapeMarket(getPack("car"), { brand: f("Maruti Suzuki"), model: f("Swift") }, "", { fetchPageImpl: async () => { throw new Error("Browser not available (x)"); } });
  assert.equal(noBrowser.status, "error");

  const timeout = await S.scrapeMarket(getPack("car"), { brand: f("Maruti Suzuki"), model: f("Swift") }, "", { fetchPageImpl: async () => { throw new Error("Timeout 25000ms exceeded"); } });
  assert.equal(timeout.status, "unavailable");

  const noSource = await S.scrapeMarket(getPack("furniture"), { brand: f("IKEA"), model: f("Billy") }, "Pune");
  assert.equal(noSource.status, "unavailable");
  assert.match(noSource.reason, /No listing source/);

  const noModel = await S.scrapeMarket(getPack("car"), { brand: f("Maruti Suzuki"), model: { found: false, value: null } }, "Pune");
  assert.equal(noModel.status, "unavailable");
  assert.match(noModel.reason, /brand and model were not identified/);
});

test("searchMarket uses the scrape provider by default and respects MARKET_SEARCH=0", async () => {
  const fetchPageImpl = pages({ "carwale.com/used/maruti-suzuki-swift-cars-in-pune": CARWALE_TEXT });
  const r = await searchMarket(getPack("car"), { brand: f("Maruti Suzuki"), model: f("Swift") }, "Pune", { scrape: { fetchPageImpl } });
  assert.equal(r.status, "ok");
  assert.equal(r.provider, "scrape");

  process.env.MARKET_SEARCH = "0";
  assert.equal((await searchMarket(getPack("car"), {}, "Pune")).status, "disabled");
  delete process.env.MARKET_SEARCH;
});

test("providers fall through in order; gemini is only used when listed and keyed", async () => {
  process.env.MARKET_PROVIDER = "scrape,gemini";
  delete process.env.GEMINI_API_KEY;
  const r = await searchMarket(getPack("furniture"), { brand: f("IKEA"), model: f("Billy") }, "Pune");
  assert.equal(r.status, "unavailable", "scrape's reason wins over gemini's 'disabled'");
  assert.match(r.reason, /No listing source/);
  delete process.env.MARKET_PROVIDER;
});

test("scraped comps flow through pricing: other models and far-off years are set aside, verdict is given", async () => {
  const noise = "2011 Honda Shine Disc\n40,000 km  |  Petrol  |  Pune\n₹ 20,000\n";
  const cards = (rows) => rows.map(([y, km, p]) => `${y} Honda Activa Standard\n${km} km  |  Petrol  |  Pune\n₹ ${p}\n`).join("");
  const text = cards([[2019, "30,000", "52,000"], [2020, "28,000", "55,000"], [2021, "20,000", "60,000"], [2020, "35,000", "50,000"], [2012, "60,000", "18,000"]]) + noise;
  const fetchPageImpl = pages({ "honda-activa-bikes-in-": text });
  const fields = { brand: f("Honda"), model: f("Activa"), year: f(2020), odometer_km: f(30000) };
  const market = await S.scrapeMarket(getPack("two_wheeler"), fields, "Pune", { fetchPageImpl });
  const r = estimatePrice({ pack: getPack("two_wheeler"), fields, condition: { grade: "good" }, input: { asking_price: "54000" }, market });
  assert.equal(r.status, "ok");
  assert.equal(r.market.comps_used, 4);
  assert.deepEqual(r.excluded.map((e) => e.reason).sort(), ["different_age", "different_model"]);
  assert.equal(r.asking_price.verdict, "in_line");
  assert.ok(r.warnings.some((w) => /public listing pages/.test(w)));
});
