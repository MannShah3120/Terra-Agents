import { config, SHOT_TYPES } from "./config.js";
import { activeModel, callJson } from "./llm.js";
import { imageBlock, prepareImage } from "./images.js";
import { classificationSchema, extractionSchema, getPack, listingSchema, listCategories } from "./packs.js";
import { classifySystem, extractSystem, listingSystem } from "./prompts.js";
import { searchMarket } from "./marketSearch.js";
import { estimatePrice } from "./pricing.js";
import { applySellerDetails } from "./sellerDetails.js";
import * as store from "./store.js";
import { imageUrl } from "./store.js";

/**
 * Listing pipeline (runs once per listing):
 *   1. prepare images  -> resize, fix rotation, strip metadata
 *   2. classify        -> category + shot type of every image   (small image copies)
 *   3. extract         -> category-specific fields + condition   (vision model, pack-driven schema)
 *   4. draft listing   -> title / description / keywords         (text only)
 *      + market check -> price estimate (pricing.js, plain code: comps + the item's year/km/condition)
 * Progress is saved to the database (listings table) after every step so the UI can poll it; photos go to the uploads
 * folder and their paths to listing_images (see store.js).
 */

export async function runPipeline(id, files, input) {
  const t0 = Date.now();
  const usage = [];
  const track = (step, r) => usage.push({ step, model: r.model, elapsed_ms: r.elapsed_ms, attempts: r.attempts });

  let listing = {
    id,
    status: "processing",
    stage: "preparing_images",
    created_at: new Date().toISOString(),
    seller_input: input,
  };
  await store.save(id, listing);
  const update = async (patch) => {
    listing = { ...listing, ...patch };
    await store.save(id, listing);
  };

  try {
    // 1. images ------------------------------------------------------------
    const prepared = [];
    const imageRefs = [];
    for (let i = 0; i < files.length; i++) {
      const p = await prepareImage(files[i].buffer);
      prepared.push(p);
      const rel = await store.saveImage(id, i + 1, p.stored, { width: p.width, height: p.height });
      imageRefs.push({ index: i + 1, file: `${i + 1}.jpg`, path: rel, url: imageUrl(rel), width: p.width, height: p.height });
    }

    // 2. classify ----------------------------------------------------------
    await update({ stage: "identifying_product", images: imageRefs });
    const cls = await callJson({
      step: "classify",
      system: classifySystem(),
      content: [
        ...labelled(prepared.map((p) => p.small)),
        { type: "text", text: sellerText(input) + "\nClassify the item and describe each image." },
      ],
      schema: classificationSchema(),
    });
    track("classify", cls);

    const validCats = new Set(listCategories().map((c) => c.id));
    let categoryId = validCats.has(cls.data.category) ? cls.data.category : "other";
    let overridden = false;
    if (input.category_hint && validCats.has(input.category_hint) && input.category_hint !== categoryId) {
      categoryId = input.category_hint;
      overridden = true;
    }
    const pack = getPack(categoryId);

    const shotByIndex = new Map(cls.data.images.map((x) => [x.index, x]));
    const images = imageRefs.map((r) => {
      const c = shotByIndex.get(r.index);
      return { ...r, shot_type: c && SHOT_TYPES.includes(c.shot_type) ? c.shot_type : "other", usable: c?.usable ?? true, note: c?.note ?? "" };
    });

    await update({
      stage: "extracting_details",
      images,
      category: {
        id: categoryId,
        label: pack.label,
        confidence: overridden ? "user_selected" : cls.data.category_confidence,
        reasoning: cls.data.reasoning,
        product_summary: cls.data.product_summary,
        multiple_products: cls.data.multiple_products,
        detected_as: overridden ? cls.data.category : undefined,
      },
    });

    // 3. extract -----------------------------------------------------------
    const imageNotes = images.map((im) => `Image ${im.index}: ${im.shot_type}${im.usable ? "" : " (poor quality)"}${im.note ? ` - ${im.note}` : ""}`).join("\n");
    const ext = await callJson({
      step: "extract",
      system: extractSystem(pack),
      content: [
        ...labelled(prepared.map((p) => p.large)),
        { type: "text", text: `${sellerText(input)}\nWhat the previous step saw in each image:\n${imageNotes}\n\nExtract the record.` },
      ],
      schema: extractionSchema(pack),
    });
    track("extract", ext);

    const fields = normaliseFields(pack, ext.data.fields, images.length);
    const condition = {
      grade: ext.data.condition.grade,
      summary: ext.data.condition.summary,
      issues: ext.data.condition.issues.filter((x) => x.source_image >= 1 && x.source_image <= images.length),
    };
    const warnings = [...ext.data.warnings];
    if (cls.data.multiple_products) warnings.unshift("The photos seem to show more than one item. Upload each item as a separate listing.");

    const missing = computeMissing(pack, fields, images);
    const product = { attributes: toAttributes(fields), fields };

    // 4. listing draft -----------------------------------------------------
    await update({ stage: "writing_listing", product, condition, warnings, missing });
    const drafted = await draftAndPrice(pack, fields, condition, input, track);

    await update({
      status: "ready",
      stage: "done",
      ...drafted,
      meta: {
        mock: config.mock,
        pack: pack.id,
        model: activeModel(),
        duration_ms: Date.now() - t0,
        usage,
      },
    });
  } catch (err) {
    console.error(`[${id}] pipeline failed:`, err);
    await update({ status: "failed", stage: "failed", error: err.message }).catch((e) => console.error(`[${id}] could not record the failure:`, e));
  }
}

/** Step 4: listing text + market check + price. Never throws on the market/pricing side. */
async function draftAndPrice(pack, fields, condition, input, track) {
  const marketPromise = searchMarket(pack, fields, input.city); // runs alongside the listing draft; never throws
  const lst = await callJson({
    step: "listing",
    system: listingSystem(),
    content: [{ type: "text", text: listingPrompt(pack, fields, condition, input) }],
    schema: listingSchema,
    profile: "descriptive",
  });
  track("listing", lst);
  const market = await marketPromise;
  const pricing = estimatePrice({ pack, fields, condition, input, market }); // never throws
  return { market, pricing, listing: { ...lst.data, asking_price: input.asking_price ?? null, city: input.city ?? null } };
}

/**
 * The seller confirmed or corrected the compulsory details. Their values replace the photo readings,
 * then the missing-info list, listing text, market check and price are redone from the corrected record.
 * startConfirm resolves once the listing has flipped to "processing" (saved); `done` settles when the redraft is finished.
 * confirmDetails waits for all of it.
 */
export async function confirmDetails(id, values) {
  return (await startConfirm(id, values)).done;
}

export async function startConfirm(id, values) {
  const l = await store.get(id);
  const pack = getPack(l.category.id);
  const fields = structuredClone(l.product.fields);
  const conflicts = applySellerDetails(fields, values);
  const warnings = [...l.warnings.filter((w) => !(l.seller_conflicts ?? []).includes(w)), ...conflicts];

  let listing = {
    ...l,
    status: "processing",
    stage: "writing_listing",
    product: { attributes: toAttributes(fields), fields },
    warnings,
    seller_conflicts: conflicts,
    missing: computeMissing(pack, fields, l.images),
    details_confirmed: true,
    redraft_error: undefined,
  };
  await store.save(id, listing);
  return { done: redraft() };

  async function redraft() {
    const usage = [];
    try {
      const drafted = await draftAndPrice(pack, fields, l.condition, l.seller_input, (step, r) => usage.push({ step, model: r.model, elapsed_ms: r.elapsed_ms, attempts: r.attempts }));
      listing = { ...listing, ...drafted, status: "ready", stage: "done", meta: { ...l.meta, usage: [...l.meta.usage, ...usage] } };
    } catch (err) {
      // The confirmed details are saved; keep the previous listing text and say it is out of date.
      console.error(`[${id}] re-draft failed:`, err);
      listing = { ...listing, status: "ready", stage: "done", redraft_error: `Your details were saved, but the listing text and price could not be refreshed: ${err.message}` };
    }
    await store.save(id, listing);
  }
}

// ---------------------------------------------------------------------------

function labelled(buffers) {
  return buffers.flatMap((b, i) => [{ type: "text", text: `Image ${i + 1}:` }, imageBlock(b)]);
}

function sellerText({ notes, city, asking_price }) {
  const lines = [];
  if (notes) lines.push(`Seller notes (from the owner): ${notes}`);
  if (city) lines.push(`Location: ${city}`);
  if (asking_price) lines.push(`Asking price: ${asking_price}`);
  return lines.length ? lines.join("\n") : "No seller notes were provided.";
}

/** Turns the model's per-field output into typed, validated values (null when not found). */
function normaliseFields(pack, raw, imageCount) {
  const out = {};
  for (const f of pack.fields) {
    const r = raw[f.key];
    const usableValue = r?.found && !(f.type === "enum" && r.value === "unknown");
    out[f.key] = {
      label: f.label,
      type: f.type,
      unit: f.unit ?? null,
      private: !!f.private,
      required: !!f.required,
      found: !!usableValue,
      value: usableValue ? r.value : null,
      confidence: usableValue ? r.confidence : null,
      source: usableValue ? r.source : null,
      evidence: usableValue ? r.evidence : r?.evidence || "",
      source_images: (r?.source_images ?? []).filter((n) => Number.isInteger(n) && n >= 1 && n <= imageCount),
    };
  }
  return out;
}

function toAttributes(fields) {
  return Object.fromEntries(Object.entries(fields).map(([k, v]) => [k, v.value]));
}

function computeMissing(pack, fields, images) {
  const required_fields = [];
  const confirm = [];
  for (const f of pack.fields) {
    const v = fields[f.key];
    const question = f.question || `What is the ${f.label.toLowerCase()}?`;
    if (!v.found && f.required) required_fields.push({ key: f.key, label: f.label, reason: "not_found", question });
    else if (v.found && v.confidence === "low") confirm.push({ key: f.key, label: f.label, reason: "low_confidence", question: `We read "${display(v)}" for ${f.label.toLowerCase()} but are not sure. Is that right?` });
  }
  const have = new Set(images.filter((i) => i.usable).map((i) => i.shot_type));
  const photos = pack.photo_checklist.filter((s) => !have.has(s.shot)).map((s) => ({ shot: s.shot, label: s.label, required: !!s.required }));

  const requiredTotal = pack.fields.filter((f) => f.required).length;
  const requiredFilled = pack.fields.filter((f) => f.required && fields[f.key].found).length;
  return {
    required_fields,
    low_confidence: confirm,
    photos,
    completeness: { required_total: requiredTotal, required_filled: requiredFilled, score: requiredTotal ? round(requiredFilled / requiredTotal) : 1 },
    questions_for_seller: [...required_fields, ...confirm].map((x) => x.question),
  };
}

const display = (v) => (Array.isArray(v.value) ? v.value.join(", ") : `${v.value}${v.unit ? " " + v.unit : ""}`);

function listingPrompt(pack, fields, condition, input) {
  const record = {};
  for (const [k, v] of Object.entries(fields)) {
    if (!v.found || v.private) continue;
    record[k] = { label: v.label, value: v.value, unit: v.unit, ...(v.confidence === "low" ? { unverified: true } : {}) };
  }
  return JSON.stringify(
    {
      category: pack.label,
      style: pack.listing,
      record,
      condition: { grade: condition.grade, summary: condition.summary, issues: condition.issues.map((i) => `${i.severity} ${i.type} (${i.location})`) },
      seller_notes: input.notes || null,
      location: input.city || null,
      asking_price: input.asking_price || null,
    },
    null,
    2,
  );
}

const round = (n) => Math.round(n * 10000) / 10000;
