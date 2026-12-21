/**
 * Price negotiation is decided here, in code, never by the model.
 *
 * The seller sets an asking price and (optionally) a floor, the lowest they will accept. The floor is never put in the prompt,
 * so the model cannot leak it. When a customer names a price, `negotiate()` returns a binding decision that the prompt passes
 * on; the model only words it.
 *
 * A good salesperson does not drop the price the moment someone asks, so the price moves down a ladder, one step per round
 * the customer pushes, and the first rounds are spent on the value of the item instead:
 *
 *   round 1  stand      keep the asking price, make the case for it (no number moves)
 *   round 2  counter    give up a good part of the room, as a one-time gesture
 *   round 3  counter    give up most of it
 *   round 4+ counter    the floor, said to be the best price
 *
 * An offer that reaches the price of the current round is accepted at the offer (the customer never pays more than they
 * offered, and a better offer than the ladder is not talked down). An offer far below the floor is not a negotiation at all
 * ("lowball"): the price stays where it is and the round does not advance.
 */

import { config } from "../config.js";

const LADDER = [0, 0.4, 0.75, 1]; // share of the (asking - floor) room given away in round 1, 2, 3, 4+

/** How far below the floor an offer can be and still count as "near": a share of the asking price (config.sales.nearMissPct). */
export const nearBand = (product) => Math.round((product.price * config.sales.nearMissPct) / 100);

/** Round a price UP to a tidy figure so counters look like what a person would say (never below the floor). */
export function tidyUp(x) {
  const unit = x >= 100000 ? 1000 : x >= 10000 ? 500 : x >= 1000 ? 50 : 10;
  return Math.ceil(x / unit) * unit;
}

/** The price the seller stands at in round number `round` (0 = the customer's first offer). */
export function ladderPrice(product, round = 0) {
  const { price: list, floor } = product;
  const step = LADDER[Math.min(round, LADDER.length - 1)];
  if (step >= 1) return Math.min(list, floor);
  return Math.min(list, Math.max(floor, tidyUp(list - step * (list - floor))));
}

/**
 * @param {{price:number, floor:number, negotiable:boolean}} product
 * @param {number} offer   what the customer proposed, in rupees
 * @param {number} round   how many times the customer has already been answered with a stand / counter on this product
 * @param {{agreed?: number|null}} [opts]   a price already settled for this product in this chat
 * @returns {{action:"accept"|"counter"|"stand"|"lowball"|"settled"|"hold", price:number, final:boolean, repeat?:boolean}}
 *   accept   the offer is taken (at `price`)          counter  we move to `price` (`final`: that is as low as we go)
 *   stand    keep the asking price and make the case  lowball  far too low: keep `price`, do not count a round
 *   settled  a price was already agreed: `price`      hold     the price is fixed, nothing to negotiate
 */
export function negotiate(product, offer, round = 0, { agreed = null } = {}) {
  const list = product.price;
  if (!product.negotiable || !(product.floor < list)) return { action: "hold", price: list, final: true };

  if (agreed != null) {
    if (offer >= agreed) return { action: "accept", price: agreed, final: true };
    return { action: "settled", price: agreed, final: true };
  }
  if (offer >= list) return { action: "accept", price: list, final: true };

  const current = ladderPrice(product, round);
  if (offer >= current) return { action: "accept", price: offer, final: true };
  if (offer < product.floor - nearBand(product)) return { action: "lowball", price: current, final: current <= product.floor };
  if (round === 0) return { action: "stand", price: list, final: false };

  const final = current <= product.floor;
  return { action: "counter", price: current, final, repeat: final && round >= LADDER.length };
}

/**
 * An offer just under the lowest price: not acceptable by itself, but close enough that the seller may want to decide
 * for themselves. (Further below it is a lowball and is simply declined; at or above the floor it is within the ladder.)
 */
export function nearMiss(product, offer) {
  if (!product.negotiable || !(product.floor < product.price)) return false;
  return offer < product.floor && offer >= product.floor - nearBand(product);
}

/** A price is only treated as an offer when it is in a believable range for the product. */
export function plausibleOffer(product, amount) {
  return amount >= product.price * 0.3 && amount <= product.price * 1.5;
}
