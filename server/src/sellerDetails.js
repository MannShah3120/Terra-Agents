/**
 * Seller-confirmed details.
 *
 * A pack field with "seller_required": true is compulsory (e.g. odometer, fuel type, transmission and
 * number plate for a car). It is first read from the photos; the seller then reviews it, can change it,
 * and must fill it in before the listing counts as confirmed. The seller's value wins, and a warning is
 * raised when it clearly disagrees with what the photos showed.
 */

const MAX_ODOMETER_KM = 2_000_000;
const FIRST_YEAR = 1950;

/** The compulsory fields for this pack, in a shape the client can render. */
export function sellerFields(pack) {
  return pack.fields
    .filter((f) => f.seller_required)
    .map((f) => ({
      key: f.key,
      label: f.label,
      type: f.type,
      unit: f.unit ?? null,
      private: !!f.private,
      options: f.type === "enum" ? f.options.map((value) => ({ value, label: f.option_labels?.[value] ?? humanise(value) })) : null,
    }));
}

/**
 * Validates and normalises what the seller sent against the pack.
 * Returns { values, errors } - errors is a list of messages fit to show to the seller.
 */
export function validateSellerDetails(pack, raw) {
  const input = raw && typeof raw === "object" && !Array.isArray(raw) ? raw : {};
  const values = {};
  const errors = [];

  for (const f of pack.fields.filter((x) => x.seller_required)) {
    const v = input[f.key];
    if (v === undefined || v === null || String(v).trim() === "") {
      errors.push(`${f.label} is required.`);
      continue;
    }
    const checked = check(f, v);
    if (checked.error) errors.push(checked.error);
    else values[f.key] = checked.value;
  }
  return { values, errors };
}

function check(f, v) {
  switch (f.type) {
    case "number": {
      const n = Number(String(v).replace(/[,\s]/g, ""));
      if (!Number.isFinite(n)) return { error: `${f.label} must be a number.` };
      if (f.key === "odometer_km" && (n < 0 || n > MAX_ODOMETER_KM)) return { error: `${f.label} must be between 0 and ${MAX_ODOMETER_KM.toLocaleString("en-IN")} km.` };
      if (f.key === "year") {
        const max = new Date().getFullYear() + 1;
        if (!Number.isInteger(n) || n < FIRST_YEAR || n > max) return { error: `${f.label} must be a year between ${FIRST_YEAR} and ${max}.` };
      }
      if (n < 0) return { error: `${f.label} cannot be negative.` };
      return { value: n };
    }
    case "enum": {
      const s = String(v).trim();
      return f.options.includes(s) ? { value: s } : { error: `${f.label}: "${s.slice(0, 40)}" is not one of the allowed options.` };
    }
    case "boolean":
      return { value: v === true || v === "true" };
    default: {
      let s = String(v).trim().slice(0, 100);
      if (f.key === "registration_number") {
        s = s.toUpperCase().replace(/[\s-]+/g, "");
        if (!/^[A-Z0-9]{6,12}$/.test(s)) return { error: `${f.label} looks wrong. Enter the number plate as printed, e.g. MH12AB1234.` };
      }
      return { value: s };
    }
  }
}

/**
 * Applies the seller's confirmed values on top of the photo-extracted fields (mutates `fields`).
 * The first photo reading is kept as `photo_reading` so later edits are still compared with what the
 * photos showed. Returns warnings for fields where the two disagree.
 */
export function applySellerDetails(fields, values) {
  const conflicts = [];
  for (const [key, entered] of Object.entries(values)) {
    const f = fields[key];
    if (!f) continue;
    const reading = f.source === "seller" ? f.photo_reading ?? null : f.found ? { value: f.value, confidence: f.confidence, evidence: f.evidence } : null;
    const conflict = reading !== null && !same(key, f, reading.value, entered);
    const photo = reading && shown(f, reading.value);

    if (conflict) conflicts.push(`${f.label}: the photos suggest "${photo}" but the seller entered "${shown(f, entered)}". Please double-check.`);

    fields[key] = {
      ...f,
      found: true,
      value: entered,
      confidence: conflict ? "medium" : "high",
      source: "seller",
      evidence: conflict ? `Entered by the seller. Photos suggest "${photo}".` : reading ? "Confirmed by the seller; matches the photos." : "Entered by the seller.",
      photo_reading: reading,
    };
  }
  return conflicts;
}

function same(key, f, a, b) {
  if (f.type === "number") {
    const tolerance = key === "odometer_km" ? 0.02 : 0; // a photo of the dash may be a different day to the form
    return Math.abs(a - b) <= Math.max(Math.abs(a), Math.abs(b)) * tolerance;
  }
  const norm = (x) => String(x).toLowerCase().replace(/[^a-z0-9]/g, "");
  return norm(a) === norm(b);
}

const shown = (f, v) => `${v}${f.unit ? " " + f.unit : ""}`;
const humanise = (s) => s.replaceAll("_", " ").replace(/^./, (c) => c.toUpperCase());
