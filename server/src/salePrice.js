import { config } from "./config.js";
import { parsePrice } from "./pricing.js";

/**
 * The seller's price for a listing, set once the photos have been read:
 *   asking price   what buyers are quoted (pre-filled with the market recommendation)
 *   floor          the lowest the seller will accept, as a rupee amount OR a percentage below the asking price (optional)
 * With no floor the chat agent may go at most `config.sales.defaultDiscountPct` below the asking price.
 * The floor is private: it lives in listing.sale / listings.floor_price and is only ever read by catalog.js, which hands it to
 * the negotiation code. It is never put in a prompt or in a customer-facing response.
 */

const MIN_FLOOR_SHARE = 0.5; // a floor more than half off the asking price is almost certainly a typo

/** The price a seller is offered to start from: their own upload-time price, else the market recommendation. */
export function suggestedAsking(l) {
  return l.sale?.asking_price ?? parsePrice(l.seller_input?.asking_price) ?? l.pricing?.tiers?.recommended_listing ?? null;
}

/**
 * @param {{asking_price?:any, floor_mode?:"value"|"percent"|null, floor?:any}} raw   what the seller typed
 * @returns {{ sale: object|null, errors: string[] }}
 */
export function validateSalePrice(raw) {
  const input = raw && typeof raw === "object" && !Array.isArray(raw) ? raw : {};
  const errors = [];

  const asking = parsePrice(input.asking_price);
  if (!asking) errors.push("Enter the asking price as an amount in rupees, for example 450000 or 4.5 lakh.");

  const text = String(input.floor ?? "").trim();
  let floorPrice = null;
  let floorInput = null;
  if (text !== "" && asking) {
    if (input.floor_mode === "percent") {
      const pct = Number(text.replace(/%/g, "").trim());
      if (!Number.isFinite(pct) || pct < 0 || pct > (1 - MIN_FLOOR_SHARE) * 100) errors.push(`The lowest-price percentage must be between 0 and ${(1 - MIN_FLOOR_SHARE) * 100}.`);
      else {
        floorPrice = Math.round(asking * (1 - pct / 100));
        floorInput = { mode: "percent", value: pct };
      }
    } else {
      const value = parsePrice(text);
      if (!value) errors.push("Enter the lowest price you would accept as an amount in rupees.");
      else if (value > asking) errors.push("The lowest price you would accept cannot be above the asking price.");
      else if (value < asking * MIN_FLOOR_SHARE) errors.push("The lowest price you would accept is less than half the asking price. Please check it.");
      else {
        floorPrice = value;
        floorInput = { mode: "value", value };
      }
    }
  }
  if (errors.length) return { sale: null, errors };
  return { sale: { asking_price: asking, floor_price: floorPrice, floor_input: floorInput, set_at: new Date().toISOString() }, errors };
}

/** The lowest price the chat may agree to for a listing: the seller's floor, else the default maximum discount. */
export function effectiveFloor(asking, sale, defaultPct = config.sales.defaultDiscountPct) {
  if (sale?.floor_price != null) return Math.min(asking, sale.floor_price);
  return Math.round(asking * (1 - defaultPct / 100));
}
