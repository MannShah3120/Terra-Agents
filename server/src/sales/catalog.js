import fs from "node:fs";
import path from "node:path";
import { config } from "../config.js";
import { getPack } from "../packs.js";
import { parsePrice } from "../pricing.js";
import { effectiveFloor } from "../salePrice.js";
import { sellerFields } from "../sellerDetails.js";
import * as store from "../store.js";

/**
 * Product packs: everything the sales agent knows about ONE business, supplied as data.
 *
 *   server/product_packs/<id>.json
 *     business, persona, greeting, policies, faqs, qualifying_questions, listing_defaults, products[]
 *
 * The agent code has no product knowledge of its own, so a new business or a new catalogue is a new JSON file.
 * (Not to be confused with the category packs in server/packs, which describe how to read photos of an item.)
 * A pack with "include_listings": true also sells every confirmed listing made with the photo flow.
 */

const raw = new Map();

export function loadProductPacks(dir = config.productPacksDir) {
  raw.clear();
  if (!fs.existsSync(dir)) return [];
  for (const file of fs.readdirSync(dir)) {
    if (!file.endsWith(".json")) continue;
    const pack = JSON.parse(fs.readFileSync(path.join(dir, file), "utf8"));
    validate(pack, file);
    raw.set(pack.id, pack);
  }
  return listProductPacks();
}

export function listProductPacks() {
  return [...raw.values()].map((p) => ({
    id: p.id,
    label: p.label ?? p.business.name,
    business: p.business.name,
    products: p.products?.length ?? 0,
    include_listings: !!p.include_listings,
    sample: !!p.sample,
  }));
}

/** What the chat's "products" picker offers: for each pack its demo products and (if it sells uploads) its live listings, with counts. */
export async function listProductSources() {
  const out = [];
  for (const p of raw.values()) {
    const sources = [];
    const live = p.include_listings ? (await liveProducts(p)).length : 0;
    // Order matters: the first one is what the chat picker opens on. Real listings first, so sample items never answer by default.
    // Every turn re-reads the catalogue, so a product listed mid-chat is found too.
    if (p.include_listings) sources.push({ source: "live", label: "Live listings", products: live });
    if (p.include_listings && p.products.length) sources.push({ source: "all", label: "All products", products: p.products.length + live });
    if (p.products.length || !p.include_listings) sources.push({ source: "demo", label: "Demo products", products: p.products.length });
    out.push({ id: p.id, label: p.label ?? p.business.name, business: p.business.name, include_listings: !!p.include_listings, sample: !!p.sample, sources });
  }
  return out;
}

function validate(p, file) {
  const fail = (msg) => {
    throw new Error(`Product pack ${file}: ${msg}`);
  };
  if (!/^[a-z0-9][a-z0-9_-]*$/i.test(p.id ?? "")) fail("needs an id (letters, digits, - or _)");
  if (!p.business?.name) fail("business.name is required");
  if (!Array.isArray(p.products)) fail("products must be an array");
  const seen = new Set();
  for (const x of p.products) {
    if (!x.id || !x.name) fail("every product needs an id and a name");
    if (seen.has(x.id)) fail(`duplicate product id "${x.id}"`);
    seen.add(x.id);
    if (!(Number(x.price) > 0)) fail(`product ${x.id} needs a price above 0`);
    if (x.negotiable && x.min_price === undefined && x.max_discount_pct === undefined) fail(`product ${x.id} is negotiable, so it needs min_price or max_discount_pct`);
    if (x.min_price !== undefined && !(Number(x.min_price) > 0 && Number(x.min_price) <= Number(x.price))) fail(`product ${x.id}: min_price must be above 0 and not above price`);
    if (x.max_discount_pct !== undefined && !(x.max_discount_pct >= 0 && x.max_discount_pct < 100)) fail(`product ${x.id}: max_discount_pct must be 0-99`);
    if (x.status && !["available", "reserved", "sold"].includes(x.status)) fail(`product ${x.id}: status must be available, reserved or sold`);
  }
  for (const q of p.qualifying_questions ?? []) if (!/^[a-z][a-z0-9_]*$/.test(q.key ?? "") || !q.ask) fail("each qualifying question needs a snake_case key and an ask");
}

const floorOf = (x) => {
  const price = Number(x.price);
  if (!x.negotiable) return price;
  if (x.min_price !== undefined) return Number(x.min_price);
  return Math.round(price * (1 - x.max_discount_pct / 100));
};

/** The shape the agent works with. `floor` is private: it must never reach a prompt or an API response. */
function normalise(x, source) {
  return {
    id: String(x.id),
    name: x.name,
    category: x.category ?? "",
    brand: x.brand ?? "",
    price: Number(x.price),
    negotiable: !!x.negotiable,
    floor: floorOf(x),
    status: x.status ?? "available",
    condition: x.condition ?? "",
    summary: x.summary ?? "",
    highlights: x.highlights ?? [],
    drawbacks: x.drawbacks ?? [],
    specs: x.specs ?? {},
    tags: x.tags ?? [],
    location: x.location ?? "",
    images: x.images ?? [],
    source,
    listing_id: x.listing_id ?? null, // set for uploaded listings: the row in the listings table this product is
  };
}

/**
 * The photos of an uploaded listing, in the order a buyer should see them. For a car the front always comes first (it is what the
 * buyer sees on the card), then the other outside views, the inside and the mechanical shots, and the paper-like shots (a spec
 * sheet, a screenshot, a description) last. Other categories keep the order they were uploaded in. Never mutates the listing.
 */
const CAR_PHOTO_ORDER = ["front", "front_three_quarter", "rear_three_quarter", "left_side", "right_side", "rear", "top", "interior", "dashboard_odometer", "engine", "wheels_tyres"];
const LAST_PHOTOS = ["document", "detail", "other"]; // spec sheets, screenshots, close-ups of paperwork or text

export function orderedPhotos(l, max = 12) {
  const all = l.images ?? [];
  const good = all.filter((im) => im.usable !== false); // photos flagged as blurry or unreadable are not shown to buyers...
  const photos = good.length ? good : all; // ...unless there is nothing else
  const rank = (im) => {
    const shot = im.shot_type ?? "other";
    if (LAST_PHOTOS.includes(shot)) return 1000;
    const i = CAR_PHOTO_ORDER.indexOf(shot);
    return i >= 0 ? i : 500; // other shots sit between the known ones and the paperwork
  };
  const sorted = l.category?.id === "car" ? photos.map((im, i) => [im, i]).sort((a, b) => rank(a[0]) - rank(b[0]) || a[1] - b[1]).map(([im]) => im) : photos;
  return sorted.slice(0, max).map((im) => im.url ?? `/api/uploads/${l.id}/${im.file}`);
}

/** A confirmed listing from the photo flow, as a product. Private fields (e.g. number plate) are left out. */
export function listingToProduct(l, defaults = {}) {
  // The price the seller set after the photos were read; before that, what they typed at upload, else the market recommendation.
  const price = l.sale?.asking_price ?? parsePrice(l.listing?.asking_price) ?? l.pricing?.tiers?.recommended_listing ?? null;
  if (!price) return null;
  // The lowest the chat may go: the seller's own floor, else the default maximum discount (never above the asking price).
  const floor = effectiveFloor(price, l.sale, defaults.max_discount_pct);

  const specs = {};
  for (const f of Object.values(l.product?.fields ?? {})) {
    if (!f.found || f.private || f.value === null || f.value === "") continue;
    specs[f.label] = Array.isArray(f.value) ? f.value.join(", ") : `${f.value}${f.unit ? " " + f.unit : ""}`;
  }
  return normalise(
    {
      id: `L-${l.id.slice(0, 8)}`,
      name: l.listing?.title ?? l.category?.product_summary ?? "Item",
      category: l.category?.label ?? "",
      brand: l.product?.attributes?.brand ?? "",
      price,
      negotiable: floor < price,
      min_price: floor,
      condition: l.condition?.grade && l.condition.grade !== "unknown" ? `${l.condition.grade}${l.condition.summary ? " - " + l.condition.summary : ""}` : "",
      summary: l.listing?.description ?? "",
      highlights: l.listing?.highlights ?? [],
      drawbacks: (l.condition?.issues ?? []).map((i) => `${i.type} (${i.location})`),
      specs,
      tags: l.listing?.keywords ?? [],
      location: l.listing?.city ?? "",
      images: orderedPhotos(l),
      listing_id: l.id,
    },
    "listing",
  );
}

/** Whether a finished listing may be sold: vehicles need the seller to have confirmed the compulsory details first. */
export function isConfirmed(l) {
  if (!l.category) return false;
  const needsConfirm = sellerFields(getPack(l.category.id)).length > 0;
  return !needsConfirm || l.details_confirmed === true;
}

async function confirmedListings() {
  return (await store.listReady()).filter(isConfirmed);
}

/** The pack ready for the agent: static products plus (optionally) the confirmed listings. */
/** Which products a chat is about: the pack's own sample products ("demo"), the uploaded listings ("live"), or both ("all"). */
export const SOURCES = ["demo", "live", "all"];

const liveProducts = async (p) => (await confirmedListings()).map((l) => listingToProduct(l, p.listing_defaults)).filter(Boolean);

export async function getProductPack(id, { source = "all" } = {}) {
  const p = raw.get(id);
  if (!p) return null;
  const products = source === "live" ? [] : p.products.map((x) => normalise(x, "pack"));
  if (p.include_listings && source !== "demo") {
    const have = new Set(products.map((x) => x.id));
    for (const x of await liveProducts(p)) if (!have.has(x.id)) products.push(x);
  }
  return {
    id: p.id,
    label: p.label ?? p.business.name,
    business: p.business,
    persona: { name: "Riya", role: "sales advisor", ...(p.persona ?? {}) },
    greeting: p.greeting ?? null,
    policies: p.policies ?? {},
    faqs: p.faqs ?? [],
    qualifying_questions: p.qualifying_questions ?? [],
    handoff: p.handoff ?? {},
    sells_listings: !!p.include_listings,
    products,
  };
}

export function openingMessage(pack) {
  return pack.greeting ?? `Hi! I'm ${pack.persona.name} from ${pack.business.name}. Tell me what you're looking for and I'll help you find the right one.`;
}

/** What the customer's screen is allowed to know about a product (no floor price). */
export function productCard(x, agreedPrice = null) {
  return {
    id: x.id,
    name: x.name,
    category: x.category,
    price: x.price,
    agreed_price: agreedPrice,
    status: x.status,
    condition: x.condition,
    highlights: x.highlights.slice(0, 3),
    image: x.images[0] ?? null,
    images: x.images,
  };
}
