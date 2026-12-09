/**
 * Pricing step: "what is this item worth, given what similar items are listed for?"
 *
 * Input : the extracted record (brand, model, year, km, condition) + the market check's listings.
 * Output: a price range, three price tiers, a verdict on the seller's asking price, and the comps
 *         and adjustments the numbers came from.
 *
 * Deliberately NOT an LLM call. The LLM is good at reading photos and searching the web; the price
 * itself is arithmetic on those results, so it is deterministic, explainable and testable:
 *   1. parse     comp prices / year / km out of the market text ("Rs 4.7 lakh", "45k km")
 *   2. filter    drop unreadable, foreign-currency, duplicate, wrong-model and outlier comps
 *   3. adjust    normalise each comp to THIS item (age, km), weight comps that match it better
 *   4. estimate  weighted median + quartiles, then apply the item's condition
 *   5. judge     tiers, confidence, and where the seller's asking price sits
 *
 * Never throws: any problem becomes { status: "insufficient_data" | "error" } so pricing can not
 * fail a listing.
 *
 * All comps are ASKING prices (that is what listings show). Real sale prices are usually a little
 * lower, which is why `expected_sale` applies `asking_discount`.
 */

export const DEFAULTS = {
  currency: "INR",
  min_comps: 3,
  // Multiplier on the market level, which is assumed to describe an item in "good" condition.
  condition: { excellent: 1.05, good: 1.0, fair: 0.88, poor: 0.7, unknown: 1.0 },
  asking_discount: 0.05, // typical gap between asking and final sale price
  depreciation_per_year: 0, // fraction of price lost per year of age (packs override)
  per_10k_km: 0, // fraction of price lost per 10,000 km driven (packs override)
  max_adjust: 0.35, // never move one comp by more than this when normalising it
};

const LAKH = 1e5;
const CRORE = 1e7;

// ---------------------------------------------------------------------------
// 1. parsing
// ---------------------------------------------------------------------------

const UNIT = { crore: CRORE, crores: CRORE, cr: CRORE, lakh: LAKH, lakhs: LAKH, lac: LAKH, lacs: LAKH, l: LAKH, thousand: 1e3, k: 1e3 };
const NUMBER = /(\d[\d,]*(?:\.\d+)?)\s*(crores?|cr|lakhs?|lacs?|thousand|k|l)?(?![a-z])/gi;
const FOREIGN_CURRENCY = /(\$|€|£|\busd\b|\beur\b|\bgbp\b|\baed\b|\bsar\b)/i;

/**
 * "Rs 4,50,000" -> 450000, "4.7 lakh" -> 470000, "85k" -> 85000, "4.4-4.8 lakh" -> 460000.
 * Returns null when there is no readable amount; { foreign: true } sets a flag for other currencies
 * via parsePriceInfo(). Plain numbers are taken as rupees.
 */
export function parsePrice(text) {
  return parsePriceInfo(text).value;
}

export function parsePriceInfo(text) {
  const s = String(text ?? "");
  if (FOREIGN_CURRENCY.test(s)) return { value: null, foreign: true };

  const found = [...s.matchAll(NUMBER)].map((m) => ({ n: Number(m[1].replace(/,/g, "")), unit: m[2]?.toLowerCase(), index: m.index, end: m.index + m[0].length }));
  if (!found.length || found.some((f) => !Number.isFinite(f.n))) return { value: null, foreign: false };

  // "4.4-4.8 lakh": the unit written once at the end applies to both ends of a range.
  const isRange = found.length >= 2 && /^\s*(?:-|–|—|to)\s*$/i.test(s.slice(found[0].end, found[1].index));
  const mult = (f, fallback) => (f.unit ? UNIT[f.unit] : fallback) ?? 1;
  let value;
  if (isRange) {
    const shared = found[1].unit ? UNIT[found[1].unit] : 1;
    const a = found[0].n * mult(found[0], shared);
    const b = found[1].n * mult(found[1], 1);
    value = b > 0 && a / b > 0.5 && a / b < 2 ? (a + b) / 2 : a; // ignore nonsense ranges
  } else {
    value = found[0].n * mult(found[0], 1);
  }
  return { value: Number.isFinite(value) && value > 0 ? Math.round(value) : null, foreign: false };
}

/** "45,000 km", "45k kms", "45000 kilometres" -> 45000 */
export function parseKm(text) {
  const m = String(text ?? "").match(/(\d[\d,]*(?:\.\d+)?)\s*(k)?\s*(?:km|kms|kilomet)/i);
  if (!m) return null;
  const n = Number(m[1].replace(/,/g, "")) * (m[2] ? 1000 : 1);
  return Number.isFinite(n) && n >= 0 ? Math.round(n) : null;
}

/** First plausible model year in the text (1985 .. next year). */
export function parseYear(text, nowYear = new Date().getFullYear()) {
  for (const m of String(text ?? "").matchAll(/\b(19[89]\d|20\d\d)\b/g)) {
    const y = Number(m[1]);
    if (y >= 1985 && y <= nowYear + 1) return y;
  }
  return null;
}

/** Market-check listing -> numeric comp. */
export function toComp(l, nowYear) {
  const info = parsePriceInfo(l.price);
  const text = `${l.title ?? ""} ${l.details ?? ""}`;
  return {
    platform: l.platform || "",
    title: l.title || "",
    price_text: String(l.price ?? ""),
    price: info.value,
    foreign: info.foreign,
    year: parseYear(l.title, nowYear) ?? parseYear(l.details, nowYear),
    km: parseKm(text),
    text,
  };
}

// ---------------------------------------------------------------------------
// 2. filtering
// ---------------------------------------------------------------------------

const tokens = (s) => String(s ?? "").toLowerCase().match(/[a-z0-9]+/g) ?? [];

/** Does the comp talk about the same model? Needs at least half of the model's words. */
export function matchesModel(compText, modelText) {
  const want = tokens(modelText).filter((t) => t.length >= 2);
  if (!want.length) return true;
  const have = new Set(tokens(compText));
  const hits = want.filter((t) => have.has(t)).length;
  return hits / want.length >= 0.5;
}

const median = (xs) => {
  const s = [...xs].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};

/**
 * Splits comps into { used, excluded[{...comp, reason}] }.
 * `modelText` (optional) is the subject's model; comps that clearly describe another model go.
 * `subjectYear` (optional): comps more than `maxYearGap` years away are set aside, but only when at least
 * 3 closer comps remain (otherwise a few far-away comps are better than none; the age adjustment handles them).
 */
export function filterComps(comps, { modelText, subjectYear = null, maxYearGap = 4 } = {}) {
  const excluded = [];
  const drop = (c, reason) => excluded.push({ platform: c.platform, title: c.title, price_text: c.price_text, reason });

  let pool = [];
  const seen = new Set();
  for (const c of comps) {
    if (c.foreign) drop(c, "other_currency");
    else if (!c.price || c.price < 100) drop(c, "no_readable_price");
    else if (modelText && !matchesModel(c.text, modelText)) drop(c, "different_model");
    else {
      const key = `${c.platform}|${c.title}|${c.price}`.toLowerCase();
      if (seen.has(key)) drop(c, "duplicate");
      else {
        seen.add(key);
        pool.push(c);
      }
    }
  }

  if (subjectYear) {
    const near = pool.filter((c) => !c.year || Math.abs(c.year - subjectYear) <= maxYearGap);
    if (near.length >= 3 && near.length < pool.length) {
      pool.filter((c) => !near.includes(c)).forEach((c) => drop(c, "different_age"));
      pool = near;
    }
  }

  let widelySpread = false;
  if (pool.length >= 3) {
    const med = median(pool.map((c) => c.price));
    const keep = pool.filter((c) => c.price >= med * 0.35 && c.price <= med * 2.8);
    pool.filter((c) => !keep.includes(c)).forEach((c) => drop(c, "price_far_from_median"));
    pool = keep;
  }
  if (pool.length >= 5) {
    const med = median(pool.map((c) => c.price));
    const mad = median(pool.map((c) => Math.abs(c.price - med)));
    if (mad > 0) {
      const keep = pool.filter((c) => Math.abs(c.price - med) <= 3.5 * 1.4826 * mad);
      // If that would throw away a big share, the market is mixed (variants, conditions) rather than
      // containing a few bad comps: keep everything and let the confidence reflect the spread.
      if (keep.length >= pool.length * 0.6) {
        pool.filter((c) => !keep.includes(c)).forEach((c) => drop(c, "statistical_outlier"));
        pool = keep;
      } else widelySpread = true;
    }
  }
  return { used: pool, excluded, widelySpread };
}

// ---------------------------------------------------------------------------
// 3. adjusting comps to this item
// ---------------------------------------------------------------------------

const clamp = (x, lo, hi) => Math.min(hi, Math.max(lo, x));

/**
 * Normalises one comp to the subject. Returns { adjusted, weight, notes[] }.
 * A comp that shares more known facts (year, km) with the subject gets more weight.
 */
export function adjustComp(c, subject, cfg) {
  let factor = 1;
  let known = 0;
  let possible = 0;
  const notes = [];

  if (cfg.depreciation_per_year > 0 && subject.year) {
    possible++;
    if (c.year) {
      known++;
      const years = subject.year - c.year;
      if (years !== 0) {
        factor *= 1 + years * cfg.depreciation_per_year;
        notes.push(`${Math.abs(years)} year${Math.abs(years) === 1 ? "" : "s"} ${years > 0 ? "newer" : "older"} than the comp`);
      }
    }
  }
  if (cfg.per_10k_km > 0 && subject.km != null) {
    possible++;
    if (c.km != null) {
      known++;
      const diff = c.km - subject.km; // comp drove more => subject is worth more
      if (Math.abs(diff) >= 1000) {
        factor *= 1 + (diff / 10000) * cfg.per_10k_km;
        notes.push(`${diff > 0 ? "fewer" : "more"} km than the comp (${Math.abs(diff).toLocaleString("en-IN")})`);
      }
    }
  }
  factor = clamp(factor, 1 - cfg.max_adjust, 1 + cfg.max_adjust);
  const weight = possible ? 0.5 + 0.5 * (known / possible) : 1;
  return { adjusted: c.price * factor, weight, factor, notes };
}

// ---------------------------------------------------------------------------
// 4. statistics
// ---------------------------------------------------------------------------

/** Weighted quantile with linear interpolation (equal weights == the usual median / quartiles). */
export function weightedQuantile(points, q) {
  const pts = [...points].sort((a, b) => a.value - b.value);
  if (pts.length === 1) return pts[0].value;
  const total = pts.reduce((s, p) => s + p.weight, 0);
  let cum = 0;
  const pos = pts.map((p) => ((cum += p.weight) - p.weight / 2) / total);
  if (q <= pos[0]) return pts[0].value;
  if (q >= pos[pos.length - 1]) return pts[pts.length - 1].value;
  for (let i = 1; i < pts.length; i++) {
    if (q <= pos[i]) {
      const t = (q - pos[i - 1]) / (pos[i] - pos[i - 1]);
      return pts[i - 1].value + t * (pts[i].value - pts[i - 1].value);
    }
  }
  return pts[pts.length - 1].value;
}

/** 450,731 -> 450,000 ; 84,230 -> 84,000 ; 1,234 -> 1,250 (steps of 0.5 in the second digit: always within ~5%). */
export function roundNice(x) {
  if (!Number.isFinite(x) || x <= 0) return 0;
  const step = Math.max(5, 0.5 * 10 ** (Math.floor(Math.log10(x)) - 1));
  return Math.round(x / step) * step;
}

// ---------------------------------------------------------------------------
// 5. the estimate
// ---------------------------------------------------------------------------

const num = (v) => (typeof v === "number" && Number.isFinite(v) ? v : null);

/** Subject facts used for adjustment. Ignores implausible values (a model misreading "1" as a year). */
export function subjectFrom(fields, nowYear = new Date().getFullYear()) {
  const f = (k) => (fields?.[k]?.found ? fields[k] : null);
  const year = num(f("year")?.value);
  const km = num(f("odometer_km")?.value);
  return {
    brand: f("brand")?.value ?? null,
    model: f("model")?.value ?? null,
    modelConfidence: f("model")?.confidence ?? null,
    year: year && year >= 1985 && year <= nowYear + 1 ? year : null,
    km: km != null && km >= 0 && km < 2_000_000 ? km : null,
    variant: f("variant")?.value ?? null,
  };
}

export function packPricing(pack) {
  const p = pack?.pricing ?? {};
  return { ...DEFAULTS, ...p, condition: { ...DEFAULTS.condition, ...(p.condition ?? {}) } };
}

export function estimatePrice({ pack, fields, condition, input, market, now = new Date() }) {
  const base = { currency: DEFAULTS.currency, estimated_at: now.toISOString() };
  try {
    return compute({ pack, fields, condition, input, market, nowYear: now.getFullYear(), base });
  } catch (err) {
    console.error("pricing failed:", err);
    return { ...base, status: "error", reason: `Pricing failed: ${err.message}` };
  }
}

function compute({ pack, fields, condition, input, market, nowYear, base }) {
  const cfg = packPricing(pack);
  base.currency = cfg.currency;

  if (!market || market.status !== "ok") {
    return { ...base, status: "insufficient_data", reason: market?.reason ? `No market data: ${market.reason}` : "No market check was run, so there is nothing to price against." };
  }

  const subject = subjectFrom(fields, nowYear);
  const rawComps = (market.listings ?? []).filter((l) => l && typeof l === "object").map((l) => toComp(l, nowYear));
  // Model matching only when we trust what the model read; otherwise it could throw away good comps.
  const modelText = subject.model && subject.modelConfidence !== "low" ? subject.model : null;
  const { used, excluded, widelySpread } = filterComps(rawComps, { modelText, subjectYear: subject.year });

  if (used.length === 0) {
    return { ...base, status: "insufficient_data", reason: rawComps.length ? "None of the listings found could be used (no readable price, other currency, or a different model)." : "No similar listings were found online.", excluded };
  }

  const adjusted = used.map((c) => ({ c, ...adjustComp(c, subject, cfg) }));
  const pts = adjusted.map((a) => ({ value: a.adjusted, weight: a.weight }));

  const grade = condition?.grade && cfg.condition[condition.grade] != null ? condition.grade : "unknown";
  const condMult = cfg.condition[grade];

  const med = weightedQuantile(pts, 0.5) * condMult;
  let p25 = weightedQuantile(pts, 0.25) * condMult;
  let p75 = weightedQuantile(pts, 0.75) * condMult;
  // With few comps the quartiles collapse; never claim a tighter range than the data justifies.
  const minSpread = used.length >= 5 ? 0.05 : used.length >= 3 ? 0.08 : 0.15;
  p25 = Math.min(p25, med * (1 - minSpread));
  p75 = Math.max(p75, med * (1 + minSpread));

  const tiers = {
    quick_sale: roundNice(p25 * (1 - cfg.asking_discount)),
    expected_sale: roundNice(med * (1 - cfg.asking_discount)),
    recommended_listing: roundNice(med),
    stretch: roundNice(p75),
  };
  const range = { low: roundNice(p25), high: roundNice(p75) };

  // ---- confidence -------------------------------------------------------
  const warnings = [];
  const factors = [];
  const spread = (p75 - p25) / med;
  // points: 3 = high, 2 = medium, 0-1 = low. More comps earn more; each doubt takes one away.
  let score = used.length >= 5 ? 3 : used.length >= 3 ? 2 : used.length >= 2 ? 1 : 0;
  if (spread > 0.3 || widelySpread) {
    score -= 1;
    warnings.push("Prices of similar listings vary a lot (variants, condition or location differ). Treat the range as a rough guide.");
  }
  if (used.length < cfg.min_comps) warnings.push(`Only ${used.length} comparable listing${used.length === 1 ? "" : "s"} found, so the range is wide.`);
  if (grade === "unknown") {
    score -= 1;
    warnings.push("Condition could not be judged from the photos, so no condition adjustment was made.");
  }
  if ((cfg.depreciation_per_year > 0 && !subject.year) || (cfg.per_10k_km > 0 && subject.km == null)) {
    score -= 1;
    warnings.push(`${!subject.year && cfg.depreciation_per_year > 0 ? "Year" : "Odometer reading"} is unknown, so comps were not adjusted for ${!subject.year && cfg.depreciation_per_year > 0 ? "age" : "usage"}. Adding it will make the estimate more accurate.`);
  }
  let maxScore = 3;
  if (!market.sources?.length) maxScore = 2; // no source pages to verify against: never "high"
  if (!subject.model || subject.modelConfidence === "low") {
    maxScore = Math.min(maxScore, 1);
    warnings.push("The exact model was not clearly identified, so some listings may be for a different model.");
  }
  if (subject.variant == null && pack?.fields?.some((f) => f.key === "variant")) warnings.push("Variant / trim is unknown; it can move the price noticeably.");
  const final = Math.min(score, maxScore);
  const confidence = final >= 3 ? "high" : final === 2 ? "medium" : "low";
  if (market.mock) warnings.unshift("Mock data: these numbers are not real.");
  warnings.push(market.provider === "scrape" ? "Based on asking prices read from public listing pages, not on completed sales. Verify on the source pages." : "Based on asking prices found by an AI web search, not on completed sales. Verify on the source pages.");

  // ---- factors (why this number) ---------------------------------------
  factors.push(`${used.length} comparable listing${used.length === 1 ? "" : "s"} used${excluded.length ? `, ${excluded.length} set aside` : ""}; middle asking price ${fmt(roundNice(med / condMult))}.`);
  const adjusted_n = adjusted.filter((a) => a.notes.length).length;
  if (adjusted_n) factors.push(`${adjusted_n} of them adjusted for ${[cfg.depreciation_per_year > 0 && subject.year && "age", cfg.per_10k_km > 0 && subject.km != null && "kilometres"].filter(Boolean).join(" and ")} against this item.`);
  if (condMult !== 1) factors.push(`Condition "${grade}" ${condMult > 1 ? "adds" : "takes off"} ${Math.abs(Math.round((condMult - 1) * 100))}% versus a typical listing.`);
  factors.push(`Sale price is usually about ${Math.round(cfg.asking_discount * 100)}% under the asking price.`);

  // ---- the seller's asking price ---------------------------------------
  const asking = judgeAsking(input?.asking_price, { med, low: range.low, high: range.high });

  return {
    ...base,
    status: "ok",
    confidence,
    range,
    tiers,
    asking_price: asking,
    market: {
      comps_used: used.length,
      comps_excluded: excluded.length,
      median_asking: roundNice(med / condMult),
      spread_pct: Math.round(spread * 100),
    },
    subject: { brand: subject.brand, model: subject.model, year: subject.year, km: subject.km, condition: grade },
    comps: adjusted.map((a) => ({
      platform: a.c.platform,
      title: a.c.title,
      price: a.c.price,
      year: a.c.year,
      km: a.c.km,
      adjusted_price: roundNice(a.adjusted),
      weight: Math.round(a.weight * 100) / 100,
      adjustments: a.notes,
    })),
    excluded,
    factors,
    warnings,
  };
}

/** Where does the seller's asking price sit against the market range? */
export function judgeAsking(raw, { med, low, high }) {
  if (raw == null || String(raw).trim() === "") return null;
  const info = parsePriceInfo(raw);
  if (!info.value) return { text: String(raw), value: null, verdict: "unreadable", advice: "We could not read the asking price as an amount in rupees, so it was not compared." };

  const value = info.value;
  const vs = Math.round((value / med - 1) * 100);
  let verdict;
  let advice;
  if (value < low) {
    verdict = value < med * 0.8 ? "well_below_market" : "below_market";
    advice = verdict === "well_below_market" ? "Well below similar listings. You would likely sell very quickly, but may be leaving money on the table." : "A little below similar listings. Good for a quick sale.";
  } else if (value > high) {
    verdict = value > med * 1.25 ? "well_above_market" : "above_market";
    advice = verdict === "well_above_market" ? "Well above similar listings. Expect few enquiries unless something sets this item apart." : "Slightly above similar listings. Fine if you can wait for a buyer or leave room to negotiate.";
  } else {
    verdict = "in_line";
    advice = "In line with similar listings.";
  }
  return { text: String(raw), value, vs_market_pct: vs, verdict, advice };
}

const fmt = (n) => `Rs ${Math.round(n).toLocaleString("en-IN")}`;
