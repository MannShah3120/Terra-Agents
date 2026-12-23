import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import express from "express";

// Must come before the app modules are imported: it points them at a private Postgres schema.
delete process.env.MOCK_LLM;
const { teardown } = await import("./dbEnv.js");

const { query } = await import("../src/db.js");
const { authRouter, requireUser, hashPassword, verifyPassword, validateSignup } = await import("../src/auth.js");
const { pickCover } = await import("../src/cover.js");
const { assess, dealState, toneOf, tidyInsight, generateInsight, insightSchema, STATUSES } = await import("../src/sales/leads.js");
const store = await import("../src/store.js");
const sessions = await import("../src/sales/sessions.js");

after(() => teardown());

// ---- cover photo -----------------------------------------------------------------------------------------------------

test("the cover is the best-looking usable photo, not the first upload", () => {
  const images = [
    { index: 1, file: "1.jpg", shot_type: "document", usable: true, width: 4000, height: 3000 },
    { index: 2, file: "2.jpg", shot_type: "dashboard_odometer", usable: true, width: 1000, height: 800 },
    { index: 3, file: "3.jpg", shot_type: "front_three_quarter", usable: false, width: 4000, height: 3000 },
    { index: 4, file: "4.jpg", shot_type: "front", usable: true, width: 800, height: 600 },
    { index: 5, file: "5.jpg", shot_type: "front", usable: true, width: 1600, height: 1200 },
  ];
  assert.equal(pickCover(images), "5.jpg", "usable beats unusable, a front view beats paperwork, bigger wins a tie");
  assert.equal(pickCover(images.filter((i) => i.index === 3)), "3.jpg", "an unusable photo is still better than none");
  assert.equal(pickCover([]), null);
  assert.equal(pickCover(undefined), null);
});

// ---- passwords and sign-up validation --------------------------------------------------------------------------------

test("passwords are salted scrypt hashes and verify only with the right password", async () => {
  const a = await hashPassword("correct horse");
  const b = await hashPassword("correct horse");
  assert.match(a, /^scrypt\$/);
  assert.notEqual(a, b, "a fresh salt each time");
  assert.ok(await verifyPassword("correct horse", a));
  assert.ok(!(await verifyPassword("correct horsf", a)));
  assert.ok(!(await verifyPassword("anything", "not a hash")));
});

test("sign-up validation names the field that is wrong", () => {
  assert.deepEqual(validateSignup({ name: "  Mira   Shah ", email: " Mira@Example.COM ", password: "longenough" }), {
    value: { name: "Mira Shah", email: "mira@example.com", password: "longenough" },
    fields: {},
  });
  const bad = validateSignup({ name: "", email: "nope", password: "short" });
  assert.deepEqual(Object.keys(bad.fields).sort(), ["email", "name", "password"]);
  assert.ok(validateSignup({ name: "A", email: "a@b.co", password: "x".repeat(201) }).fields.password);
});

// ---- the account routes, over HTTP -----------------------------------------------------------------------------------

let server, base;
before(async () => {
  const app = express();
  app.use(express.json());
  app.use("/api/auth", authRouter());
  app.get("/api/private", requireUser, (req, res) => res.json({ user: req.user.email }));
  app.use((err, _req, res, _next) => res.status(500).json({ error: err.message }));
  await new Promise((r) => (server = app.listen(0, r)));
  base = `http://127.0.0.1:${server.address().port}`;
});
after(() => server?.close());

// A tiny cookie jar: the browser does this for the real app.
function client() {
  let cookie = "";
  return async (path, { method = "GET", body } = {}) => {
    const res = await fetch(base + path, { method, headers: { "Content-Type": "application/json", ...(cookie ? { cookie } : {}) }, body: body ? JSON.stringify(body) : undefined });
    const set = res.headers.getSetCookie?.() ?? [];
    for (const c of set) cookie = c.startsWith("terra_session=;") || /Max-Age=0/i.test(c) ? "" : c.split(";")[0];
    return { status: res.status, body: await res.json(), setCookie: set };
  };
}

test("accounts: the first sign-up inherits listings made before accounts existed, later ones start empty", async () => {
  const old = randomUUID();
  await store.createJob(old); // no owner: made before accounts
  await query("UPDATE listings SET data = '{\"status\":\"ready\"}'::jsonb, status = 'ready', title = 'Old bike' WHERE id = $1", [old]);

  const alice = client();
  const signup = await alice("/api/auth/signup", { method: "POST", body: { name: "Alice", email: "Alice@Example.com", password: "password-one" } });
  assert.equal(signup.status, 201);
  assert.equal(signup.body.user.email, "alice@example.com");
  assert.match(signup.setCookie[0], /HttpOnly/);
  assert.match(signup.setCookie[0], /SameSite=Lax/);
  assert.equal(await store.ownerOf(old), signup.body.user.id, "the first account takes the old listings");

  const bob = client();
  const second = await bob("/api/auth/signup", { method: "POST", body: { name: "Bob", email: "bob@example.com", password: "password-two" } });
  assert.equal(second.status, 201);
  assert.equal((await store.list({ userId: second.body.user.id })).length, 0, "a later account does not get them");
  assert.equal((await store.list({ userId: signup.body.user.id })).length, 1);
  assert.equal(await store.ownerOf(randomUUID()), undefined, "unknown listing");
  assert.equal(await store.ownerOf("not-a-uuid"), undefined);

  const stored = (await query("SELECT password_hash FROM users WHERE email = 'alice@example.com'")).rows[0].password_hash;
  assert.ok(!stored.includes("password-one"), "the password itself is never stored");
  const token = signup.setCookie[0].split(";")[0].split("=")[1];
  assert.equal((await query("SELECT count(*)::int AS n FROM user_sessions WHERE token_hash = $1", [token])).rows[0].n, 0, "nor the raw cookie token");
});

test("accounts: duplicate email, wrong password, sign-in, and sign-out", async () => {
  const dup = await client()("/api/auth/signup", { method: "POST", body: { name: "Al", email: "ALICE@example.com", password: "password-three" } });
  assert.equal(dup.status, 409);
  assert.ok(dup.body.fields.email);

  const invalid = await client()("/api/auth/signup", { method: "POST", body: { name: "", email: "x", password: "1" } });
  assert.equal(invalid.status, 400);
  assert.ok(invalid.body.fields.name && invalid.body.fields.email && invalid.body.fields.password);

  const me = client();
  assert.deepEqual((await me("/api/auth/me")).body, { user: null }, "signed out is not an error");
  assert.equal((await me("/api/private")).status, 401);

  const wrong = await me("/api/auth/login", { method: "POST", body: { email: "alice@example.com", password: "nope-nope" } });
  assert.equal(wrong.status, 401);
  const ghost = await me("/api/auth/login", { method: "POST", body: { email: "nobody@example.com", password: "nope-nope" } });
  assert.equal(ghost.status, 401);
  assert.equal(ghost.body.error, wrong.body.error, "an unknown email and a wrong password look the same");

  const ok = await me("/api/auth/login", { method: "POST", body: { email: " Alice@Example.com ", password: "password-one" } });
  assert.equal(ok.status, 200);
  assert.equal((await me("/api/private")).body.user, "alice@example.com");
  assert.equal((await me("/api/auth/me")).body.user.name, "Alice");

  assert.equal((await me("/api/auth/logout", { method: "POST" })).status, 200);
  assert.equal((await me("/api/private")).status, 401, "the session is gone on the server, not just in the browser");
});

test("accounts: repeated wrong passwords are throttled", async () => {
  const c = client();
  let last;
  for (let i = 0; i < 12; i++) last = await c("/api/auth/login", { method: "POST", body: { email: "throttle@example.com", password: "wrong-wrong" } });
  assert.equal(last.status, 429);
});

// ---- buyer scoring ---------------------------------------------------------------------------------------------------

test("the colour follows the percentage", () => {
  assert.equal(toneOf(100), "green");
  assert.equal(toneOf(65), "green");
  assert.equal(toneOf(64), "yellow");
  assert.equal(toneOf(35), "yellow");
  assert.equal(toneOf(34), "red");
  assert.equal(toneOf(0), "red");
});

const now = Date.parse("2026-12-20T12:00:00Z");
const ago = (days) => new Date(now - days * 86400000).toISOString();
const PID = "L-abc12345";

test("estimate: a browser is red, a haggler yellow, a buyer with a visit and a phone number green", () => {
  const browsing = assess({ state: { lead: {}, focus: [] }, productId: PID, listedPrice: 100000, userMessages: 1, lastCustomerAt: ago(0), now });
  assert.equal(browsing.status, "exploring");
  assert.equal(browsing.tone, "red");

  const haggling = assess({ state: { lead: { name: "Ravi" }, focus: [PID], negotiation: { [PID]: { offer: 80000, price: 95000 } } }, productId: PID, listedPrice: 100000, userMessages: 4, lastCustomerAt: ago(0), now });
  assert.equal(haggling.status, "negotiating");
  assert.equal(haggling.tone, "yellow");

  const ready = assess({ state: { lead: { name: "Ravi", phone: "9876543210", visit_time: "Saturday 11am" }, focus: [PID], negotiation: { [PID]: { offer: 96000, price: 96000 } } }, productId: PID, listedPrice: 100000, userMessages: 7, lastCustomerAt: ago(0), now });
  assert.equal(ready.status, "visit_planned");
  assert.equal(ready.tone, "green");
  assert.ok(ready.likelihood <= 97 && ready.reasons.length > 3);
});

test("estimate: an agreed price is green and near-certain; a near miss is flagged; silence cools a lead", () => {
  const agreed = assess({ state: { lead: {}, focus: [PID], agreed: { [PID]: 95000 } }, productId: PID, listedPrice: 100000, userMessages: 2, lastCustomerAt: ago(1), now });
  assert.equal(agreed.status, "deal_agreed");
  assert.ok(agreed.likelihood >= 93 && agreed.tone === "green");
  assert.match(agreed.reasons[0].text, /95,000/);

  const near = assess({ state: { lead: { phone: "9876543210" }, focus: [PID], negotiation: { [PID]: { offer: 91000, price: 92000 } }, seller_alerts: { [PID]: { offer: 91000 } } }, productId: PID, listedPrice: 100000, userMessages: 5, lastCustomerAt: ago(0), now });
  assert.equal(near.status, "close_offer");

  const base = { state: { lead: { phone: "9876543210" }, focus: [PID] }, productId: PID, listedPrice: 100000, userMessages: 5, now };
  const fresh = assess({ ...base, lastCustomerAt: ago(0) });
  const cold = assess({ ...base, lastCustomerAt: ago(9) });
  assert.ok(cold.likelihood < fresh.likelihood);
  assert.equal(cold.status, "gone_quiet");
  assert.ok(cold.reasons.some((r) => /9 days/.test(r.text)));

  const lowball = assess({ state: { lead: {}, focus: [PID], negotiation: { [PID]: { offer: 40000, price: 100000 } } }, productId: PID, listedPrice: 100000, userMessages: 2, lastCustomerAt: ago(0), now });
  assert.ok(lowball.reasons.some((r) => r.effect === "down" && /far below/.test(r.text)));
});

test("estimate: an agreed price the buyer walked back from is not a deal", () => {
  const args = { productId: PID, listedPrice: 100000, userMessages: 6, lastCustomerAt: ago(0), now };
  const lead = { lead: {}, focus: [PID], agreed: { [PID]: 95000 }, negotiation: { [PID]: { offer: 95000, price: 95000 } } };

  const reopened = assess({ ...args, state: { ...lead, reopened: { [PID]: true } } });
  assert.equal(reopened.status, "negotiating");
  assert.ok(reopened.likelihood < 93);

  const out = assess({ ...args, state: { ...lead, reopened: { [PID]: true }, withdrawn: { [PID]: true } } });
  assert.equal(out.status, "not_interested");
  assert.equal(out.tone, "red");
  assert.match(out.reasons[0].text, /out.*95,000/);

  // a withdrawn flag on a chat with no agreement still shows as not interested
  assert.equal(assess({ ...args, state: { lead: {}, focus: [PID], withdrawn: { [PID]: true } } }).status, "not_interested");
  // a stale reopened flag without an agreement means nothing
  assert.equal(dealState({ reopened: { [PID]: true } }, PID).reopened, false);
});

test("a chat with no product and no state does not break the estimate", () => {
  const a = assess({ state: {}, productId: null, userMessages: 0 });
  assert.ok(a.likelihood >= 3 && a.likelihood <= 97);
});

// ---- the AI reading --------------------------------------------------------------------------------------------------

test("the AI's reading is tidied, and code owns what a model may not decide", () => {
  const raw = { summary: "  A   buyer. ", buyer_wants: ["  SUV ", "", "x".repeat(500)], concerns: [], price_talk: "", next_steps: ["a", "b", "c", "d"], status: "deal_agreed", likelihood: 140.4, why: ["ok"] };
  const loose = tidyInsight(raw);
  assert.equal(loose.likelihood, 100);
  assert.equal(loose.status, "close_offer", "the model cannot declare a deal the chat never settled");
  assert.equal(loose.summary, "A buyer.");
  assert.equal(loose.buyer_wants.length, 2);
  assert.equal(loose.buyer_wants[1].length, 220);
  assert.equal(loose.next_steps.length, 3);

  // an agreed price no longer overrides the model: its own reading stands
  const reading = tidyInsight({ ...raw, status: "interested", likelihood: 20 }, { firm: true });
  assert.deepEqual([reading.status, reading.likelihood], ["interested", 20]);
  assert.equal(tidyInsight({ ...raw, status: "deal_agreed", likelihood: 92 }, { firm: true }).status, "deal_agreed");
  // ...except that a deal the buyer walked back from is never reported as agreed
  assert.equal(tidyInsight({ ...raw, status: "deal_agreed", likelihood: 92 }, { firm: false, withdrawn: true }).status, "not_interested");
  assert.equal(tidyInsight({ ...raw, status: "made-up" }).status, "exploring");
  assert.deepEqual(Object.keys(STATUSES).includes("deal_agreed"), true);
});

test("generateInsight sends the transcript and the facts, never the lowest price, and returns the tidied reading", async () => {
  let seen;
  const call = async (args) => {
    seen = args;
    return { model: "fake", data: { summary: "Wants a family SUV.", buyer_wants: ["Diesel"], concerns: ["Price"], price_talk: "Offered 8 lakh.", next_steps: ["Call them"], status: "negotiating", likelihood: 58, why: ["Made an offer"] } };
  };
  const state = { lead: { name: "Ravi", phone: "9876543210" }, negotiation: { [PID]: { offer: 800000, price: 880000 } }, agreed: {}, floor_price_do_not_send: 1 };
  const out = await generateInsight({
    messages: [{ role: "assistant", content: "Hi!" }, { role: "user", content: "mujhe diesel SUV chahiye, 8 lakh?" }],
    product: { title: "2017 Creta", price: 900000 },
    state,
    productId: PID,
    assessment: assess({ state, productId: PID, listedPrice: 900000, userMessages: 1 }),
    call,
  });
  assert.equal(out.insight.likelihood, 58);
  assert.equal(out.model, "fake");
  assert.equal(seen.schema, insightSchema);
  assert.match(seen.content, /Buyer: mujhe diesel SUV/);
  assert.match(seen.content, /Asking price: ₹9,00,000/);
  assert.match(seen.content, /latest offer: ₹8,00,000/);
  assert.doesNotMatch(seen.content + seen.system, /floor|lowest price/i);
});

test("generateInsight tells the model when an agreed price was walked back, and does not force 90% on its answer", async () => {
  let seen;
  const call = async (args) => {
    seen = args;
    return { model: "fake", data: { summary: "Agreed then left.", buyer_wants: [], concerns: ["Price"], price_talk: "Agreed 11 lakh, asked for less, then left.", next_steps: [], status: "deal_agreed", likelihood: 8, why: ["Said they are out"] } };
  };
  const state = { lead: {}, agreed: { [PID]: 1100000 }, reopened: { [PID]: true }, withdrawn: { [PID]: true } };
  const out = await generateInsight({
    messages: [{ role: "user", content: "reduce it" }, { role: "user", content: "i am out then good bye" }],
    product: { title: "2021 MG Hector", price: 1100000 },
    state,
    productId: PID,
    assessment: assess({ state, productId: PID, listedPrice: 1100000, userMessages: 2 }),
    call,
  });
  assert.match(seen.content, /agreed in the chat, but the buyer then said they are out/);
  assert.equal(out.insight.likelihood, 8, "the model's number is kept");
  assert.equal(out.insight.status, "not_interested", "and it cannot call a walked-away deal agreed");
});

// ---- the seller's buyers, from the database --------------------------------------------------------------------------

test("a seller sees only the buyers of their own listings, each with a status and a percentage", async () => {
  const mine = (await query("SELECT id FROM users WHERE email = 'alice@example.com'")).rows[0].id;
  const theirs = (await query("SELECT id FROM users WHERE email = 'bob@example.com'")).rows[0].id;

  const makeListing = async (owner, title, price) => {
    const id = randomUUID();
    await store.createJob(id, owner);
    await store.save(id, {
      status: "ready",
      category: { id: "furniture", label: "Furniture", product_summary: title },
      listing: { title },
      sale: { asking_price: price },
      images: [
        { index: 1, file: "1.jpg", shot_type: "detail", usable: true, width: 800, height: 600 },
        { index: 2, file: "2.jpg", shot_type: "front", usable: true, width: 800, height: 600 },
      ],
      created_at: new Date().toISOString(),
    });
    return id;
  };
  const sofa = await makeListing(mine, "Teak sofa", 40000);
  const desk = await makeListing(theirs, "Oak desk", 15000);

  const chat = async (listingId, texts, { agreed = null, phone = "" } = {}) => {
    const pid = `L-${listingId.slice(0, 8)}`;
    const s = await sessions.createSession("terra-demo", "Hello!", { listingId, focus: [pid], source: "live" });
    s.state.lead.phone = phone;
    if (agreed) s.state.agreed[pid] = agreed;
    for (const t of texts) s.messages.push({ role: "user", content: t, at: new Date().toISOString() }, { role: "assistant", content: "ok", at: new Date().toISOString() });
    await sessions.save(s, { products: [{ product_id: pid, listing_id: listingId, source: "listing", agreed_price: agreed }] });
    return s;
  };

  const serious = await chat(sofa, ["is the sofa still available?", "I will give 38000", "ok done"], { agreed: 38000, phone: "9876543210" });
  const idle = await chat(sofa, []); // opened the chat, never wrote: not a buyer
  const other = await chat(desk, ["how old is the desk"]);
  const tryout = await chat(sofa, ["testing my own listing"]);
  const t = await sessions.getSession(tryout.id);
  t.state.preview = true; // the seller pressing "Try the buyer chat"
  await sessions.save(t);

  const buyers = await sessions.listBuyers({ userId: mine });
  assert.deepEqual(buyers.map((b) => b.id), [serious.id], "only chats where the buyer wrote, only my listings, not my own test chats");
  const b = buyers[0];
  assert.equal(b.product.title, "Teak sofa");
  assert.equal(b.product.cover, "2.jpg");
  assert.equal(b.assessment.status, "deal_agreed");
  assert.equal(b.assessment.tone, "green");
  assert.equal(b.assessment.source, "signals");
  assert.equal(b.lead.phone, "9876543210");
  assert.equal(b.user_messages, 3);

  assert.deepEqual((await sessions.listBuyers({ userId: mine, listingId: desk })).map((x) => x.id), [], "not someone else's listing");
  assert.deepEqual((await sessions.listBuyers({ userId: theirs })).map((x) => x.id), [other.id]);
  assert.deepEqual((await sessions.listBuyers({ userId: mine, sessionId: other.id })).length, 0);
  assert.deepEqual(await sessions.listBuyers({ userId: mine, listingId: "garbage" }), []);

  const cards = await store.list({ userId: mine });
  const card = cards.find((c) => c.id === sofa);
  assert.equal(card.cover, "2.jpg");
  assert.equal(card.price, 40000);
  assert.equal(card.buyer_count, 1, "the idle chat does not count as a buyer");
  assert.ok(!cards.some((c) => c.id === desk));

  // After the AI has read the chat, its reading is what the card shows; new messages mark it out of date.
  await sessions.saveInsight(serious.id, serious.messages.length, tidyInsight({ summary: "s", buyer_wants: [], concerns: [], price_talk: "", next_steps: [], status: "negotiating", likelihood: 40, why: ["because"] }, { agreed: false }), "fake");
  let after1 = (await sessions.listBuyers({ userId: mine }))[0];
  assert.equal(after1.assessment.source, "ai");
  assert.equal(after1.assessment.likelihood, 40);
  assert.equal(after1.assessment.stale, false);
  assert.equal(after1.estimate.source, "signals", "the estimate stays available beside it");

  const s2 = await sessions.getSession(serious.id);
  s2.messages.push({ role: "user", content: "any update?", at: new Date().toISOString() });
  await sessions.save(s2);
  after1 = (await sessions.listBuyers({ userId: mine }))[0];
  assert.equal(after1.assessment.stale, true);
  assert.equal((await sessions.getInsight(serious.id)).data.likelihood, 40);
  assert.equal(await sessions.getInsight("nope"), null);
});

test("deleting a listing removes it, its photos and its folder, and keeps the chats that were about it", async () => {
  const id = randomUUID();
  await store.createJob(id);
  await store.saveImage(id, 1, Buffer.from("jpg"));
  await store.save(id, { status: "ready", category: null, images: [] });
  const sess = (await query("INSERT INTO chat_sessions (listing_id) VALUES ($1) RETURNING id", [id])).rows[0].id;
  const dir = (await import("node:path")).join((await import("../src/config.js")).config.uploadsDir, id);
  assert.ok((await import("node:fs")).existsSync(dir));

  assert.equal(await store.remove(id), true);
  assert.equal(await store.get(id), null);
  assert.equal((await query("SELECT count(*)::int AS n FROM listing_images WHERE listing_id = $1", [id])).rows[0].n, 0);
  assert.ok(!(await import("node:fs")).existsSync(dir), "the photo folder is gone");
  assert.equal((await query("SELECT listing_id FROM chat_sessions WHERE id = $1", [sess])).rows[0].listing_id, null, "the chat stays");
  assert.equal(await store.remove(id), false, "already gone");
  assert.equal(await store.remove("not-a-uuid"), false);
});
