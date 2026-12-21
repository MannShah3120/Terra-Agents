import { parsePrice } from "../pricing.js";
import { normalizeDigits } from "./language.js";

/**
 * Reading money and phone numbers out of customer messages, in code, so prices and contact details never depend on
 * the model getting a number right. Handles "4.5 lakh", "450000", "4,50,000", "85k", "૪ લાખ", "४ लाख", "5 hajar".
 */

// Unit words in Gujarati / Hindi script and common spellings in English letters -> a unit parsePrice() understands.
const UNIT_WORDS = [
  [/(?:કરોડ|करोड़|करोड|karod|crore)s?/giu, "crore"],
  [/(?:લાખ|लाख|lakh|lakhs|lac|lacs|lpa)/giu, "lakh"],
  [/(?:હજાર|हज़ार|हजार|hajar|hazar|hazaar|thousand)/giu, "thousand"],
];

const TOKEN = /(\d[\d,]*(?:\.\d+)?)\s*(crore|lakh|thousand|cr|k|l)?(?![a-z\d])/gi;
const KM_AFTER = /^\s*(?:km|kms|kilomet|kilometer|kilometre)/i;
const CURRENCY_BEFORE = /(?:₹|rs\.?|inr|rupees?)\s*$/i;

const PHONE_LIKE = /(?<!\d)(?:\+?91[\s-]?|0)?[6-9]\d{4}[\s-]?\d{5}(?!\d)/g;

function prepare(text) {
  let s = normalizeDigits(text).replace(PHONE_LIKE, " ");
  for (const [re, unit] of UNIT_WORDS) s = s.replace(re, ` ${unit} `);
  return s;
}

/**
 * Every plausible rupee amount in the text, in order. Years, kilometres and phone numbers are skipped.
 * A bare number needs to be at least 1,000 (or carry a lakh / k / crore unit) to count as money.
 */
export function findAmounts(text, nowYear = new Date().getFullYear()) {
  const s = prepare(text);
  const out = [];
  for (const m of s.matchAll(TOKEN)) {
    const digits = m[1].replace(/[,.]/g, "");
    const unit = m[2]?.toLowerCase();
    const after = s.slice(m.index + m[0].length);
    const before = s.slice(0, m.index);
    if (KM_AFTER.test(after)) continue;
    if (!unit && digits.length >= 10) continue; // a phone number
    const marked = CURRENCY_BEFORE.test(before) || /^\s*(?:₹|rs\b|rupees?)/i.test(after);
    const n = Number(m[1].replace(/,/g, ""));
    if (!unit && !marked && Number.isInteger(n) && n >= 1985 && n <= nowYear + 1) continue; // a model year
    const value = parsePrice(unit ? `${m[1]} ${unit}` : m[1]);
    if (!value || (!unit && value < 1000)) continue;
    out.push(value);
  }
  return out;
}

export const findAmount = (text, nowYear) => findAmounts(text, nowYear)[0] ?? null;

/** An Indian mobile number (10 digits starting 6-9, optional +91 / 0), or null. */
export function findPhone(text) {
  const m = normalizeDigits(text).match(/(?<!\d)(?:\+?91[\s-]?|0)?([6-9]\d{4})[\s-]?(\d{5})(?!\d)/);
  return m ? m[1] + m[2] : null;
}
