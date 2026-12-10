import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import sharp from "sharp";

// Must come before the app modules are imported: it points them at a private Postgres schema and a temp uploads folder.
process.env.MOCK_LLM = "1";
const { tmp, teardown } = await import("./dbEnv.js");

const { loadPacks, getPack, extractionSchema, classificationSchema, listCategories } = await import("../src/packs.js");
const { runPipeline, confirmDetails, startConfirm } = await import("../src/pipeline.js");
const { sellerFields, validateSellerDetails, applySellerDetails } = await import("../src/sellerDetails.js");
const store = await import("../src/store.js");
const { query } = await import("../src/db.js");
const { randomUUID } = await import("node:crypto");

before(() => loadPacks());
after(() => teardown());

test("packs inherit fields and photo checklists from their parents", () => {
  const car = getPack("car");
  const keys = car.fields.map((f) => f.key);
  for (const k of ["brand", "model", "odometer_km", "fuel_type", "transmission", "body_type"]) assert.ok(keys.includes(k), `car is missing ${k}`);
  assert.ok(car.photo_checklist.some((s) => s.shot === "dashboard_odometer"), "car should require an odometer photo");
  assert.ok(!getPack("furniture").fields.some((f) => f.key === "odometer_km"));
});

test("abstract packs are not offered as categories; unknown ids fall back to 'other'", () => {
  const ids = listCategories().map((c) => c.id);
  assert.ok(!ids.includes("vehicle") && !ids.includes("_base"));
  assert.equal(getPack("does-not-exist").id, "other");
});

test("schemas are strict objects with no unions (structured-output friendly)", () => {
  const walk = (s, where) => {
    assert.ok(!s.anyOf && !s.oneOf && !Array.isArray(s.type), `union at ${where}`);
    if (s.type === "object") {
      assert.equal(s.additionalProperties, false, `additionalProperties at ${where}`);
      assert.deepEqual([...s.required].sort(), Object.keys(s.properties).sort(), `required mismatch at ${where}`);
      for (const [k, v] of Object.entries(s.properties)) walk(v, `${where}.${k}`);
    }
    if (s.type === "array") walk(s.items, `${where}[]`);
  };
  walk(classificationSchema(), "classification");
  for (const c of listCategories()) walk(extractionSchema(getPack(c.id)), c.id);
});

test("vehicle packs make odometer, fuel, plate and year compulsory for the seller; cars add transmission", () => {
  const keys = (id) => sellerFields(getPack(id)).map((f) => f.key);
  for (const k of ["odometer_km", "fuel_type", "registration_number", "year"]) assert.ok(keys("car").includes(k), `car should require ${k}`);
  assert.ok(keys("car").includes("transmission"));
  assert.ok(keys("two_wheeler").includes("odometer_km") && !keys("two_wheeler").includes("transmission"));
  assert.deepEqual(keys("furniture"), []);
  assert.equal(sellerFields(getPack("car")).find((f) => f.key === "transmission").options.find((o) => o.value === "amt").label, "AMT");
});

test("seller details are validated and normalised", () => {
  const car = getPack("car");
  const good = { odometer_km: "45,200", fuel_type: "petrol", transmission: "manual", registration_number: "mh 12-ab 1234", year: "2019" };
  const ok = validateSellerDetails(car, good);
  assert.deepEqual(ok.errors, []);
  assert.deepEqual(ok.values, { odometer_km: 45200, fuel_type: "petrol", transmission: "manual", registration_number: "MH12AB1234", year: 2019 });

  const empty = validateSellerDetails(car, {});
  assert.equal(empty.errors.length, 5, "every compulsory field is reported");

  const bad = validateSellerDetails(car, { ...good, odometer_km: "abc", fuel_type: "steam", registration_number: "12", year: "1800" });
  assert.equal(bad.errors.length, 4);
  assert.equal(validateSellerDetails(car, { ...good, odometer_km: "-5" }).errors.length, 1);
  assert.deepEqual(validateSellerDetails(getPack("furniture"), undefined), { values: {}, errors: [] });
});

test("seller values override photo readings and conflicts are flagged", () => {
  const f = (value) => ({ label: "Odometer reading", type: "number", unit: "km", found: value != null, value, confidence: "high", source: "image", evidence: "read from dash", source_images: [1] });
  const fields = { odometer_km: f(45210), fuel_type: { label: "Fuel type", type: "enum", found: false, value: null, source_images: [] } };

  assert.deepEqual(applySellerDetails(fields, { odometer_km: 45200, fuel_type: "petrol" }), [], "within 2% is not a conflict");
  assert.equal(fields.odometer_km.value, 45200);
  assert.equal(fields.odometer_km.source, "seller");
  assert.equal(fields.fuel_type.found, true);

  const w = applySellerDetails({ odometer_km: f(98000) }, { odometer_km: 45200 });
  assert.equal(w.length, 1);
  assert.match(w[0], /98000 km.*45200 km/);
});

test("confirming details replaces the photo readings, clears questions and refreshes the listing", async () => {
  const img = await sharp({ create: { width: 640, height: 480, channels: 3, background: "#888" } }).jpeg().toBuffer();
  const id = randomUUID();
  await store.createJob(id);
  await runPipeline(id, [{ buffer: img }], { notes: "", city: "Pune", asking_price: null, category_hint: "car" });
  assert.equal((await store.get(id)).status, "ready");
  assert.ok(!(await store.get(id)).details_confirmed, "nothing is confirmed straight after extraction");

  const details = { odometer_km: 45200, fuel_type: "diesel", transmission: "amt", registration_number: "MH12AB1234", year: 2019 };
  const started = await startConfirm(id, details);
  assert.equal((await store.get(id)).status, "processing", "flips to processing before the slow part");
  await started.done;

  const l = await store.get(id);
  assert.equal(l.status, "ready", l.error);
  assert.equal(l.details_confirmed, true);
  for (const [k, v] of Object.entries(details)) {
    assert.equal(l.product.attributes[k], v, k);
    assert.equal(l.product.fields[k].source, "seller", k);
  }
  assert.ok(!l.missing.required_fields.some((x) => details[x.key] !== undefined), "confirmed fields are never asked again");
  assert.ok(l.meta.usage.filter((u) => u.step === "listing").length === 2, "listing was re-drafted");

  // Correcting again keeps the original photo reading, and replaces (not stacks) the conflict warnings.
  await confirmDetails(id, { ...details, odometer_km: 51000 });
  await confirmDetails(id, { ...details, odometer_km: 52000 });
  const again = await store.get(id);
  assert.equal(again.product.attributes.odometer_km, 52000);
  assert.ok(again.seller_conflicts.length > 0, "mock photo readings differ from the entered values");
  for (const c of again.seller_conflicts) assert.equal(again.warnings.filter((w) => w === c).length, 1, "each conflict appears once");
  assert.match(again.seller_conflicts.find((c) => c.startsWith("Odometer reading:")), /seller entered "52000 km"/);
});

test("mock pipeline produces a segregated, complete listing record", async () => {
  const img = await sharp({ create: { width: 640, height: 480, channels: 3, background: "#888" } }).jpeg().toBuffer();
  const id = randomUUID();
  await store.createJob(id);
  await runPipeline(id, [{ buffer: img }, { buffer: img }], { notes: "n", city: "Pune", asking_price: "1000", category_hint: "furniture" });

  const l = await store.get(id);
  assert.equal(l.status, "ready", l.error);
  assert.equal(l.category.id, "furniture");
  assert.equal(l.category.confidence, "user_selected");

  // The record, its category and photo count are in Postgres; the photos are files whose paths are in listing_images.
  const row = (await query("SELECT status, category_id, image_count, chat_count, title FROM listings WHERE id = $1", [id])).rows[0];
  assert.deepEqual({ ...row }, { status: "ready", category_id: "furniture", image_count: 2, chat_count: 0, title: l.listing.title });
  const imgs = (await query("SELECT position, file_name, file_path, width, height, shot_type FROM listing_images WHERE listing_id = $1 ORDER BY position", [id])).rows;
  assert.deepEqual(imgs.map((i) => i.file_path), [`${id}/1.jpg`, `${id}/2.jpg`]);
  assert.ok(imgs.every((i) => i.width > 0 && i.height > 0 && i.shot_type), "dimensions and the classified shot type are recorded");
  assert.ok(fs.existsSync(path.join(tmp, "uploads", id, "2.jpg")));
  assert.deepEqual(l.images.map((i) => i.path), [`${id}/1.jpg`, `${id}/2.jpg`]);
  assert.equal(l.images[0].url, `/api/uploads/${id}/1.jpg`);
  assert.equal(await store.imagePath(id, "1.jpg"), path.join(tmp, "uploads", id, "1.jpg"));
  assert.equal(await store.imagePath(id, "9.jpg"), null);
  assert.ok((await store.list()).some((s) => s.id === id && s.category === "furniture" && s.image_count === 2 && s.thumbnail === "1.jpg"));
  assert.ok(l.product.fields.furniture_type && l.product.attributes.furniture_type !== undefined);
  assert.ok(l.listing.title && l.meta.usage.length === 3);
  assert.ok(["ok", "insufficient_data", "error"].includes(l.pricing.status), "pricing is always recorded");
  assert.equal(l.pricing.status, "ok", l.pricing.reason);
  assert.ok(l.pricing.tiers.recommended_listing > 0 && l.pricing.asking_price.value === 1000);
});
