/**
 * Price negotiation is decided here, in code, never by the model.
 *
 * The business sets a list price and a floor (the lowest it will accept). The floor is never put in the prompt, so the
 * model cannot leak it. When a customer names a price, `negotiate()` returns a binding decision that the prompt passes
 * on ("counter at X"); the model only words it. Each round below the floor concedes a bit more, ending at the floor.
 */

const STEPS = [0.4, 0.7, 1]; // share of the (list - floor) gap given away in round 1, 2, 3+

/** Round a price UP to a tidy figure so counters look like what a person would say (never below the floor). */
export function tidyUp(x) {
  const unit = x >= 100000 ? 1000 : x >= 10000 ? 500 : x >= 1000 ? 50 : 10;
  return Math.ceil(x / unit) * unit;
}

/**
 * @param {{price:number, floor:number, negotiable:boolean}} product
 * @param {number} offer   what the customer proposed, in rupees
 * @param {number} round   how many times the customer has already been countered on this product
 * @returns {{action:"accept"|"counter"|"hold", price:number, final:boolean}}
 */
export function negotiate(product, offer, round = 0) {
  const list = product.price;
  if (!product.negotiable || !(product.floor < list)) return { action: "hold", price: list, final: true };
  if (offer >= list) return { action: "accept", price: list, final: true };
  if (offer >= product.floor) return { action: "accept", price: offer, final: true };

  const step = STEPS[Math.min(round, STEPS.length - 1)];
  const counter = Math.min(list, Math.max(product.floor, tidyUp(list - step * (list - product.floor))));
  return { action: "counter", price: counter, final: counter <= product.floor };
}

/** A price is only treated as an offer when it is in a believable range for the product. */
export function plausibleOffer(product, amount) {
  return amount >= product.price * 0.3 && amount <= product.price * 1.5;
}
