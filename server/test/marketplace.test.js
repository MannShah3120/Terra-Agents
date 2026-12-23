import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import express from "express";

delete process.env.MOCK_LLM;
const { teardown } = await import("./dbEnv.js");

const { authRouter } = await import("../src/auth.js");
const { buyerChatGuard, marketRouter, myChatsRouter } = await import("../src/market.js");
const { loadPacks } = await import("../src/packs.js");
const { loadProductPacks } = await import("../src/sales/catalog.js");
const store = await import("../src/store.js");
const sessions = await import("../src/sales/sessions.js");

loadPacks();
loadProductPacks();

let server, base;
before(async () => {
  const app = express();
  app.use(express.json());
  app.use("/api/auth", authRouter());
  app.use("/api/market", marketRouter());
  app.use("/api/my/chats", myChatsRouter());
  app.use("/api/chat/:id", buyerChatGuard);
  app.get("/api/chat/:id", async (req, res) => res.json({ id: (await sessions.getSession(req.params.id))?.id ?? null }));
  app.use((err, _req, res, _next) => res.status(err.status ?? 500).json({ error: err.message }));
  await new Promise((r) => (server = app.listen(0, r)));
  base = `http://127.0.0.1:${server.address().port}`;
});
after(async () => {
  server?.close();
  await teardown();
});

function client() {
  let cookie = "";
  return async (path, { method = "GET", body } = {}) => {
    const res = await fetch(base + path, { method, headers: { "Content-Type": "application/json", ...(cookie ? { cookie } : {}) }, body: body ? JSON.stringify(body) : undefined });
    for (const c of res.headers.getSetCookie?.() ?? []) cookie = c.split(";")[0];
    return { status: res.status, body: await res.json() };
  };
}

async function signUp(name) {
  const c = client();
  const r = await c("/api/auth/signup", { method: "POST", body: { name, email: `${name.toLowerCase()}@example.com`, password: "password-123" } });
  assert.equal(r.status, 201);
  return { c, id: r.body.user.id };
}

async function list(owner, title, price, { category = "furniture", confirmed = true, status = "ready", extra = {} } = {}) {
  const id = randomUUID();
  await store.createJob(id, owner);
  await store.save(id, {
    id,
    status,
    details_confirmed: confirmed,
    category: { id: category, label: category === "car" ? "Cars" : "Furniture", product_summary: title },
    listing: { title, description: `About the ${title}`, highlights: ["Solid"], city: "Surat" },
    condition: { grade: "good", summary: "Fine", issues: [{ type: "scratch", location: "top", severity: "minor" }] },
    product: { fields: { colour: { label: "Colour", found: true, value: "Teak" }, plate: { label: "Number plate", found: true, value: "GJ05AB1234", private: true } } },
    sale: { asking_price: price, floor_price: Math.round(price * 0.8) },
    images: [{ index: 1, file: "1.jpg", shot_type: "front", usable: true, width: 800, height: 600 }],
    created_at: new Date().toISOString(),
    ...extra,
  });
  return id;
}

test("browse: other sellers' confirmed listings only, filtered by type and words, with nothing private in them", async () => {
  const alice = await signUp("Alice");
  const bob = await signUp("Bob");
  const mine = await list(alice.id, "Alice sofa", 40000);
  const sofa = await list(bob.id, "Bob teak sofa", 30000);
  const car = await list(bob.id, "Bob car", 500000, { category: "car", confirmed: true });
  await list(bob.id, "Bob unconfirmed car", 400000, { category: "car", confirmed: false });
  await list(bob.id, "Bob still processing", 1000, { status: "processing" });

  const seen = (await alice.c("/api/market")).body;
  assert.deepEqual(seen.map((x) => x.id).sort(), [sofa, car].sort(), "not my own, not unconfirmed vehicles, not unfinished ones");
  assert.ok(!seen.some((x) => x.id === mine));
  assert.equal(seen.find((x) => x.id === sofa).seller, "Bob", "a seller shows by name, not by email");
  assert.equal(seen.find((x) => x.id === sofa).price, 30000);
  assert.equal(seen.find((x) => x.id === sofa).cover, "1.jpg");

  assert.deepEqual((await alice.c("/api/market?category=car")).body.map((x) => x.id), [car]);
  assert.deepEqual((await alice.c("/api/market?q=teak")).body.map((x) => x.id), [sofa]);
  assert.deepEqual((await alice.c("/api/market?q=teak%20car")).body, []);
  assert.deepEqual((await bob.c("/api/market")).body.map((x) => x.id), [mine], "each person sees the others' listings");
  assert.equal((await client()("/api/market")).status, 401, "browsing needs an account");
});

test("a product page shows what a buyer may see, never the lowest price or private fields", async () => {
  const carol = await signUp("Carol");
  const dave = await signUp("Dave");
  const id = await list(dave.id, "Dave table", 20000);

  const r = await carol.c(`/api/market/${id}`);
  assert.equal(r.status, 200);
  assert.equal(r.body.description, "About the Dave table");
  assert.deepEqual(r.body.details, [{ label: "Colour", value: "Teak" }], "the private number plate is left out");
  assert.deepEqual(r.body.photos, [`/api/uploads/${id}/1.jpg`]);
  assert.equal(r.body.my_chat, null);
  const text = JSON.stringify(r.body);
  assert.ok(!/floor|GJ05AB1234|lowest/i.test(text), "no floor price, no plate");

  assert.equal((await dave.c(`/api/market/${id}`)).status, 404, "my own listing is not a product to buy");
  assert.equal((await carol.c(`/api/market/${randomUUID()}`)).status, 404);
  assert.equal((await carol.c("/api/market/not-an-id")).status, 404);
});

test("chat with seller: one chat per product, private to the buyer, listed under their chats without any scoring", async () => {
  const erin = await signUp("Erin");
  const frank = await signUp("Frank");
  const gina = await signUp("Gina");
  const desk = await list(frank.id, "Frank desk", 15000);

  assert.equal((await erin.c(`/api/market/${desk}/chat`, { method: "POST" })).status, 201, "starts");
  const first = (await erin.c(`/api/my/chats`)).body;
  assert.deepEqual(first, [], "a chat where the buyer has not written yet is not listed");

  const started = await erin.c(`/api/market/${desk}/chat`, { method: "POST" });
  assert.equal(started.status, 200);
  assert.equal(started.body.resumed, true, "pressing it again returns to the same chat");
  const id = started.body.session_id;
  assert.equal((await erin.c(`/api/market/${desk}`)).body.my_chat, id);

  // the buyer writes
  const s = await sessions.getSession(id);
  s.messages.push({ role: "user", content: "Is it still available?", at: new Date().toISOString() }, { role: "assistant", content: "Yes it is.", at: new Date().toISOString() });
  await sessions.save(s);

  const mine = (await erin.c("/api/my/chats")).body;
  assert.equal(mine.length, 1);
  assert.equal(mine[0].id, id);
  assert.equal(mine[0].product.title, "Frank desk");
  assert.equal(mine[0].product.price, 15000);
  assert.equal(mine[0].seller, "Frank");
  assert.equal(mine[0].last_message, "Yes it is.");
  assert.ok(!("assessment" in mine[0]) && !("lead" in mine[0]) && !("estimate" in mine[0]), "no ranking or summary on the buyer's side");

  const one = (await erin.c(`/api/my/chats/${id}`)).body;
  assert.deepEqual(one.messages.map((m) => m.role), ["assistant", "user", "assistant"]);

  // nobody else can read it or write to it
  assert.equal((await gina.c(`/api/my/chats/${id}`)).status, 404);
  assert.equal((await gina.c(`/api/chat/${id}`)).status, 404);
  assert.equal((await client()(`/api/chat/${id}`)).status, 404, "not even signed out");
  assert.equal((await erin.c(`/api/chat/${id}`)).status, 200);
  assert.deepEqual((await gina.c("/api/my/chats")).body, []);

  // the seller sees the buyer by account name, in their own list of buyers
  const [buyer] = await sessions.listBuyers({ userId: frank.id });
  assert.equal(buyer.id, id);
  assert.equal(buyer.lead.name, "Erin");

  // a seller cannot chat to buy their own listing
  assert.equal((await frank.c(`/api/market/${desk}/chat`, { method: "POST" })).status, 404);
});

test("an open chat (no account) is unchanged: whoever holds the id can use it", async () => {
  const owner = await signUp("Hank");
  const id = await list(owner.id, "Hank lamp", 2000);
  const s = await sessions.createSession("terra-demo", "Hi", { listingId: id, source: "live" });
  await sessions.save(s);
  assert.equal(await sessions.buyerOf(s.id), null);
  assert.equal((await client()(`/api/chat/${s.id}`)).status, 200);
  assert.equal(await sessions.buyerOf(randomUUID()), undefined);
  assert.equal(await sessions.buyerOf("nope"), undefined);
});

test("seller names are shortened", () => {
  assert.equal(sessions.sellerLabel("Mira Shah"), "Mira S.");
  assert.equal(sessions.sellerLabel("  Mira  "), "Mira");
  assert.equal(sessions.sellerLabel("Mira Devi Shah"), "Mira S.");
  assert.equal(sessions.sellerLabel(""), "Seller");
  assert.equal(sessions.sellerLabel(null), "Seller");
});
