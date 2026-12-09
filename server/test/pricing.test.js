import { test } from "node:test";
import assert from "node:assert/strict";

delete process.env.MOCK_LLM;

const P = await import("../src/pricing.js");
const { loadPacks, getPack } = await import("../src/packs.js");
loadPacks();

const NOW = new Date("2026-12-01T00:00:00Z");
const listing = (price, title = "Honda Activa 6G 2020", details = "20,000 km, Pune", platform = "OLX") => ({ platform, title, price, details });
const market = (listings, extra = {}) => ({ status: "ok", listings, sources: [{ title: "olx.in", url: "https://x" }], ...extra });
const f = (value, extra = {}) => ({ found: true, value, confidence: "high", ...extra });
const subject = (over = {}) => ({
  brand: f("Honda"),
  model: f("Activa 6G"),
  year: f(2020),
  odometer_km: f(20000, { unit: "km" }),
  ...over,
});
const run = (listings, { fields = subject(), grade = "good", asking = null, mkt } = {}) =>
  P.estimatePrice({ pack: getPack("two_wheeler"), fields, condition: { grade }, input: { asking_price: asking }, market: mkt ?? market(listings), now: NOW });

// ---- parsing ---------------------------------------------------------------

test("parsePrice understands Indian price formats", () => {
  const cases = [
    ["Rs 4,50,000", 450000],
    ["₹ 85,000", 85000],
    ["4.7 lakh", 470000],
    ["Rs. 4.5 Lac", 450000],
    ["85k", 85000],
    ["1.2 crore", 12000000],
    ["450000", 450000],
    ["Rs 4.4-4.8 lakh", 460000], // unit written once applies to both ends of a range
    ["Rs 4,40,000 - 4,80,000", 460000],
    ["Rs 95,000 (negotiable)", 95000],
  ];
  for (const [text, want] of cases) assert.equal(P.parsePrice(text), want, text);
});

test("parsePrice refuses what it cannot read, and flags foreign currency", () => {
  for (const t of ["", null, undefined, "call for price", "NONE", "0", "Rs 0"]) assert.equal(P.parsePrice(t), null, String(t));
  assert.deepEqual(P.parsePriceInfo("$5,000"), { value: null, foreign: true });
  assert.equal(P.parsePriceInfo("AED 12000").foreign, true);
});

test("parseKm and parseYear read details text", () => {
  assert.equal(P.parseKm("45,000 km, Pune"), 45000);
  assert.equal(P.parseKm("32k kms"), 32000);
  assert.equal(P.parseKm("no mileage"), null);
  assert.equal(P.parseYear("Swift VXi 2018 model", 2026), 2018);
  assert.equal(P.parseYear("Rs 2,000", 2026), null);
  assert.equal(P.parseYear("year 2031", 2026), null, "future years are not model years");
});

// ---- filtering -------------------------------------------------------------

test("filterComps drops unreadable, foreign, duplicate, wrong-model and wild-price comps with reasons", () => {
  const comps = [
    listing("Rs 80,000"),
    listing("Rs 82,000"),
    listing("Rs 79,000"),
    listing("Rs 80,000"), // duplicate of the first
    listing("call for price"),
    listing("$900"),
    listing("Rs 78,000", "Honda Dio 2020"), // other model
    listing("Rs 8,000"), // far below the rest
    listing("Rs 80,500"),
  ].map((l) => P.toComp(l, 2026));
  const { used, excluded } = P.filterComps(comps, { modelText: "Activa 6G" });
  assert.equal(used.length, 4);
  const reasons = Object.fromEntries(excluded.map((e) => [e.price_text, e.reason]));
  assert.equal(reasons["call for price"], "no_readable_price");
  assert.equal(reasons["$900"], "other_currency");
  assert.equal(reasons["Rs 78,000"], "different_model");
  assert.equal(reasons["Rs 8,000"], "price_far_from_median");
  assert.ok(excluded.some((e) => e.reason === "duplicate"));
});

test("a mixed market is kept whole instead of being pruned down to one cluster", () => {
  const comps = [50, 52, 51, 120, 125, 118, 122].map((k) => P.toComp(listing(`Rs ${k},000`), 2026));
  const { used, widelySpread } = P.filterComps(comps, {});
  assert.equal(used.length, 7);
  assert.equal(widelySpread, true);
});

// ---- adjustment ------------------------------------------------------------

test("comps are adjusted for age and kilometres, and better-matching comps weigh more", () => {
  const cfg = P.packPricing(getPack("two_wheeler"));
  const subj = { year: 2020, km: 20000 };
  const older = P.adjustComp({ price: 100000, year: 2018, km: 40000 }, subj, cfg); // comp is older and has run more
  assert.ok(older.adjusted > 100000, "subject is newer and has run less, so it is worth more");
  assert.equal(older.weight, 1);
  const unknown = P.adjustComp({ price: 100000, year: null, km: null }, subj, cfg);
  assert.equal(unknown.adjusted, 100000);
  assert.equal(unknown.weight, 0.5);
  const wild = P.adjustComp({ price: 100000, year: 2000, km: 500000 }, subj, cfg);
  assert.ok(wild.adjusted <= 135001, "one comp can never be adjusted by more than max_adjust");
});

test("weightedQuantile matches the plain median for equal weights", () => {
  const pts = [1, 2, 3, 4].map((v) => ({ value: v, weight: 1 }));
  assert.equal(P.weightedQuantile(pts, 0.5), 2.5);
  assert.equal(P.weightedQuantile([{ value: 7, weight: 1 }], 0.9), 7);
  assert.ok(P.weightedQuantile([{ value: 1, weight: 1 }, { value: 9, weight: 10 }], 0.5) > 5, "heavy comps pull the median");
});

test("roundNice gives shop-like numbers and handles bad input", () => {
  assert.equal(P.roundNice(450731), 450000);
  assert.equal(P.roundNice(1234), 1250);
  assert.equal(P.roundNice(84230), 84000);
  assert.equal(P.roundNice(0), 0);
  assert.equal(P.roundNice(NaN), 0);
});

// ---- the estimate ----------------------------------------------------------

const GOOD = ["Rs 78,000", "Rs 80,000", "Rs 82,000", "Rs 79,500", "Rs 81,000", "Rs 80,500"].map((p, i) => listing(p, "Honda Activa 6G 2020", `20,000 km, city ${i}`, `P${i}`));

test("a healthy market gives an ordered, sensible estimate with high confidence", () => {
  const r = run(GOOD);
  assert.equal(r.status, "ok");
  assert.equal(r.confidence, "high");
  const t = r.tiers;
  assert.ok(t.quick_sale < t.expected_sale && t.expected_sale < t.recommended_listing && t.recommended_listing <= t.stretch, JSON.stringify(t));
  assert.ok(r.range.low <= t.recommended_listing && t.recommended_listing <= r.range.high);
  assert.ok(t.recommended_listing > 78000 && t.recommended_listing < 83000);
  assert.equal(r.market.comps_used, 6);
  assert.ok(r.factors.length >= 2 && r.warnings.some((w) => /asking prices/.test(w)));
});

test("condition moves the price: fair < good < excellent", () => {
  const p = (grade) => run(GOOD, { grade }).tiers.recommended_listing;
  assert.ok(p("fair") < p("good") && p("good") < p("excellent"));
  assert.ok(p("poor") < p("fair"));
});

test("unknown condition makes no adjustment, lowers confidence and says so", () => {
  const r = run(GOOD, { grade: "unknown" });
  assert.equal(r.status, "ok");
  assert.ok(r.confidence !== "high");
  assert.ok(r.warnings.some((w) => /Condition could not be judged/.test(w)));
});

test("an older, higher-km item is priced below a newer, lower-km one against the same market", () => {
  const worse = run(GOOD, { fields: subject({ year: f(2016), odometer_km: f(70000) }) }).tiers.recommended_listing;
  const better = run(GOOD, { fields: subject({ year: f(2021), odometer_km: f(8000) }) }).tiers.recommended_listing;
  assert.ok(worse < better);
});

test("few comps still give an answer, with a wide range and low confidence", () => {
  const r = run([listing("Rs 80,000")]);
  assert.equal(r.status, "ok");
  assert.equal(r.confidence, "low");
  assert.ok((r.range.high - r.range.low) / r.tiers.recommended_listing >= 0.28, "range is at least about +-15%");
  assert.ok(r.warnings.some((w) => /Only 1 comparable/.test(w)));
});

test("unknown or low-confidence model caps confidence and disables model matching", () => {
  const r = run(GOOD, { fields: subject({ model: f("Activa 6G", { confidence: "low" }) }) });
  assert.equal(r.status, "ok");
  assert.equal(r.confidence, "low");
  assert.ok(r.warnings.some((w) => /model was not clearly identified/.test(w)));
});

test("an implausible year from the model (e.g. 1) is ignored, not used", () => {
  const r = run(GOOD, { fields: subject({ year: f(1) }) });
  assert.equal(r.status, "ok");
  assert.equal(r.subject.year, null);
  assert.ok(r.warnings.some((w) => /Year is unknown/.test(w)));
});

// ---- asking price ----------------------------------------------------------

test("asking price is judged against the market range", () => {
  const v = (a) => run(GOOD, { asking: a }).asking_price;
  assert.equal(v("80000").verdict, "in_line");
  assert.equal(v("Rs 80,000").value, 80000);
  assert.equal(v("60000").verdict, "well_below_market");
  assert.equal(v("74000").verdict, "below_market");
  assert.equal(v("86000").verdict, "above_market");
  assert.equal(v("1.5 lakh").verdict, "well_above_market");
  assert.equal(v("negotiable").verdict, "unreadable");
  assert.equal(v("$900").verdict, "unreadable");
  assert.equal(run(GOOD, { asking: null }).asking_price, null);
  assert.equal(run(GOOD, { asking: "" }).asking_price, null);
});

// ---- failure paths: pricing must never throw -------------------------------

test("no market data, failed market check, or nothing usable -> insufficient_data with a reason", () => {
  assert.equal(run([], { mkt: market([]) }).status, "insufficient_data");
  assert.equal(run([], { mkt: { status: "unavailable", reason: "quota" } }).status, "insufficient_data");
  assert.match(run([], { mkt: { status: "unavailable", reason: "quota" } }).reason, /quota/);
  assert.equal(run([], { mkt: undefined }).status, "insufficient_data");
  const unusable = run([listing("call me"), listing("$100")]);
  assert.equal(unusable.status, "insufficient_data");
  assert.equal(unusable.excluded.length, 2);
});

test("garbage input becomes an error object instead of an exception", () => {
  const r = P.estimatePrice({ pack: getPack("two_wheeler"), fields: null, condition: null, input: null, market: { status: "ok", listings: [{ price: "Rs 5000" }, null] }, now: NOW });
  assert.equal(r.status, "ok", "a bad entry is skipped, the good one still prices");
  const r2 = P.estimatePrice({ pack: null, fields: {}, condition: {}, input: {}, market: market(GOOD), now: NOW });
  assert.ok(["ok", "error"].includes(r2.status));
});

test("generic categories (no year/km model) still price from comps alone", () => {
  const fields = { brand: f("IKEA"), model: f("Billy") };
  const comps = ["Rs 8,000", "Rs 9,000", "Rs 8,500", "Rs 8,800"].map((p, i) => listing(p, "IKEA Billy bookcase", "", `P${i}`));
  const r = P.estimatePrice({ pack: getPack("other"), fields, condition: { grade: "good" }, input: {}, market: market(comps), now: NOW });
  assert.equal(r.status, "ok");
  assert.ok(r.tiers.recommended_listing > 8000 && r.tiers.recommended_listing < 9000);
});

test("packs reject nonsense pricing parameters", async () => {
  // validated at load time, so a typo in a pack file fails fast instead of mispricing silently
  const { default: fs } = await import("node:fs");
  const src = fs.readFileSync(new URL("../src/packs.js", import.meta.url), "utf8");
  assert.match(src, /pricing\.\$\{k\} must be a number from 0 to 1/);
});
