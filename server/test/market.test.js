import { test } from "node:test";
import assert from "node:assert/strict";

process.env.GEMINI_API_KEY = "test-key";
delete process.env.MOCK_LLM;
delete process.env.MARKET_SEARCH;

const { parseAnswer, parseSources, describeItem, searchMarket, searchGemini } = await import("../src/marketSearch.js");
const { loadPacks, getPack } = await import("../src/packs.js");
loadPacks();

const fields = {
  brand: { label: "Brand", found: true, value: "Maruti Suzuki", confidence: "high" },
  odometer_km: { label: "Odometer", found: true, value: 45210, unit: "km", confidence: "high" },
  registration_number: { label: "Registration", found: true, value: "MH12AB1234", private: true, confidence: "high" },
  color: { label: "Colour", found: true, value: "red", confidence: "low" },
  variant: { label: "Variant", found: false, value: null },
};

test("describeItem sends only public, found, non-low-confidence fields", () => {
  const d = describeItem(getPack("car"), fields, "Pune");
  assert.deepEqual(d.attributes, ["Brand: Maruti Suzuki", "Odometer: 45210 km"]);
  assert.ok(!JSON.stringify(d).includes("MH12AB1234"), "private fields must never be sent");
});

test("parseAnswer reads pipe-separated listings and the summary, ignoring chatter", () => {
  const r = parseAnswer("Here you go\n- OLX | Swift VXi 2018 | Rs 4,50,000 | 45,000 km, Pune\n* Cars24 | Swift VXi | Rs 4.7 lakh\nSUMMARY: Typically 4.4-4.8 lakh; common model.");
  assert.equal(r.listings.length, 2);
  assert.deepEqual(r.listings[0], { platform: "OLX", title: "Swift VXi 2018", price: "Rs 4,50,000", details: "45,000 km, Pune" });
  assert.match(r.summary, /4\.4-4\.8 lakh/);
  assert.deepEqual(parseAnswer("NONE\nSUMMARY: Nothing found.").listings, []);
});

test("parseSources de-duplicates grounding chunks", () => {
  const s = parseSources({ groundingChunks: [{ web: { uri: "https://a", title: "olx.in" } }, { web: { uri: "https://a", title: "olx.in" } }, { web: { uri: "https://b", title: "cars24.com" } }, {}] });
  assert.deepEqual(s.map((x) => x.url), ["https://a", "https://b"]);
});

const reply = (status, body) => async () => ({ status, ok: status >= 200 && status < 300, json: async () => body });

test("ok response becomes listings + sources", async () => {
  const r = await searchGemini(getPack("car"), fields, "Pune", {
    fetchImpl: reply(200, { candidates: [{ content: { parts: [{ text: "OLX | Swift | 450000 | x\nSUMMARY: fine" }] }, groundingMetadata: { groundingChunks: [{ web: { uri: "https://x", title: "olx.in" } }] } }] }),
  });
  assert.equal(r.status, "ok");
  assert.equal(r.listings[0].platform, "OLX");
  assert.equal(r.sources[0].title, "olx.in");
});

test("quota errors, API errors and network failures never throw", async () => {
  assert.equal((await searchGemini(getPack("car"), fields, null, { fetchImpl: reply(429, {}) })).status, "unavailable");
  const e = await searchGemini(getPack("car"), fields, null, { fetchImpl: reply(400, { error: { message: "bad" } }) });
  assert.deepEqual([e.status, e.reason], ["error", "bad"]);
  const n = await searchGemini(getPack("car"), fields, null, { fetchImpl: async () => { throw new Error("offline"); } });
  assert.deepEqual([n.status, n.reason], ["error", "offline"]);
});

test("can be switched off", async () => {
  process.env.MARKET_SEARCH = "0";
  assert.equal((await searchMarket(getPack("car"), fields, null)).status, "disabled");
  delete process.env.MARKET_SEARCH;
});
