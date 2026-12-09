import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { config } from "../config.js";

/**
 * Saved conversations: data/chats/<id>.json (swap for a database later; the functions stay the same).
 * `state` is what the agent has learned so far, so it keeps the thread even after old messages scroll out of the prompt.
 */

const ID = /^[0-9a-f-]{36}$/;
const file = (id) => path.join(config.chatsDir, `${id}.json`);

export function createSession(packId, opening) {
  const now = new Date().toISOString();
  const session = {
    id: randomUUID(),
    pack_id: packId,
    created_at: now,
    updated_at: now,
    messages: opening ? [{ role: "assistant", content: opening, at: now }] : [],
    state: {
      language: null, // english | hindi | hinglish | gujarati | gujlish
      script: null, // latin | gujarati | devanagari
      stage: "greeting",
      lead: { name: "", phone: "", visit_time: "", budget: null },
      requirements: {}, // answers to the pack's qualifying questions
      focus: [], // product ids under discussion, most recent last
      rounds: {}, // product id -> how many times the customer has been countered
      agreed: {}, // product id -> price both sides settled on
      handoff: false, // the customer needs a person (or the agent could not give a verified answer)
    },
  };
  save(session);
  return session;
}

export function getSession(id) {
  if (!ID.test(id ?? "")) return null;
  const f = file(id);
  return fs.existsSync(f) ? JSON.parse(fs.readFileSync(f, "utf8")) : null;
}

export function save(session) {
  fs.mkdirSync(config.chatsDir, { recursive: true });
  session.updated_at = new Date().toISOString();
  const json = JSON.stringify(session, null, 2);
  const tmp = `${file(session.id)}.tmp`;
  fs.writeFileSync(tmp, json);
  // Write-then-rename so a crash never leaves a half-written chat. On Windows antivirus / the indexer can hold the
  // file for a moment (EPERM / EBUSY), so retry briefly and finally write in place.
  for (let attempt = 1; attempt <= 5; attempt++) {
    try {
      fs.renameSync(tmp, file(session.id));
      return;
    } catch (err) {
      if (!["EPERM", "EBUSY", "EACCES"].includes(err.code)) throw err;
      sleepSync(20 * attempt);
    }
  }
  fs.writeFileSync(file(session.id), json);
  fs.rmSync(tmp, { force: true });
}

const sleepSync = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

/** Newest first; enough for an owner to see who is interested and who wants a call back. */
export function listSessions() {
  if (!fs.existsSync(config.chatsDir)) return [];
  const out = [];
  for (const f of fs.readdirSync(config.chatsDir)) {
    if (!f.endsWith(".json")) continue;
    const s = getSession(f.slice(0, -5));
    if (!s) continue;
    const last = s.messages.filter((m) => m.role === "user").at(-1);
    out.push({
      id: s.id,
      pack_id: s.pack_id,
      created_at: s.created_at,
      updated_at: s.updated_at,
      messages: s.messages.length,
      language: s.state.language,
      script: s.state.script,
      stage: s.state.stage,
      handoff: s.state.handoff,
      lead: s.state.lead,
      focus: s.state.focus,
      last_customer_message: last?.content?.slice(0, 120) ?? null,
    });
  }
  return out.sort((a, b) => (a.updated_at < b.updated_at ? 1 : -1));
}

// One message at a time per chat, so two quick sends cannot overwrite each other's state.
const queues = new Map();
export function serialised(id, task) {
  const run = (queues.get(id) ?? Promise.resolve()).catch(() => {}).then(task);
  const tail = run.catch(() => {});
  queues.set(id, tail);
  tail.then(() => queues.get(id) === tail && queues.delete(id));
  return run;
}
