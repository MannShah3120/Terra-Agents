import { createHash, randomBytes, randomUUID, scrypt, timingSafeEqual } from "node:crypto";
import { promisify } from "node:util";
import express from "express";
import { query, transaction } from "./db.js";

/**
 * Seller accounts: email + password, and a login that lives in an HttpOnly cookie.
 *
 *   - passwords are stored as scrypt hashes (salted); the plain password is never logged or stored
 *   - the cookie holds a random token; the database holds only its SHA-256, so a leaked table cannot be used to sign in
 *   - SameSite=Lax keeps the cookie off cross-site POSTs; the API only reads JSON / multipart, never plain form posts
 * Buyers do not have accounts: the chat endpoints stay open.
 */

const scryptAsync = promisify(scrypt);
const COOKIE = "terra_session";
const SESSION_DAYS = 30;
const KEY_LEN = 64;

export async function hashPassword(password) {
  const salt = randomBytes(16);
  const key = await scryptAsync(password, salt, KEY_LEN);
  return `scrypt$${salt.toString("base64")}$${key.toString("base64")}`;
}

export async function verifyPassword(password, stored) {
  const [kind, salt, key] = String(stored).split("$");
  if (kind !== "scrypt" || !salt || !key) return false;
  const want = Buffer.from(key, "base64");
  const got = await scryptAsync(password, Buffer.from(salt, "base64"), want.length);
  return got.length === want.length && timingSafeEqual(got, want);
}

// A hash to compare against when the email is unknown, so "no such account" takes as long as "wrong password".
let dummy;
const dummyHash = () => (dummy ??= hashPassword("not-a-real-password"));

// ---- validation ----------------------------------------------------------------------------------------------------

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

export function normaliseEmail(v) {
  return String(v ?? "").trim().toLowerCase();
}

/** Returns { value, fields } where `fields` maps a field name to what is wrong with it (empty when all is well). */
export function validateSignup(body = {}) {
  const fields = {};
  const name = String(body.name ?? "").replace(/\s+/g, " ").trim();
  const email = normaliseEmail(body.email);
  const password = typeof body.password === "string" ? body.password : "";
  if (!name) fields.name = "Enter your name.";
  else if (name.length > 80) fields.name = "Use 80 characters or fewer.";
  if (!email) fields.email = "Enter your email address.";
  else if (email.length > 254 || !EMAIL.test(email)) fields.email = "That doesn't look like an email address.";
  if (password.length < 8) fields.password = "Use at least 8 characters.";
  else if (password.length > 200) fields.password = "Use 200 characters or fewer.";
  return { value: { name, email, password }, fields };
}

// ---- cookie and sessions -------------------------------------------------------------------------------------------

const sha256 = (s) => createHash("sha256").update(s).digest("hex");

function readCookie(req, name) {
  const header = req.headers.cookie;
  if (!header) return null;
  for (const part of header.split(";")) {
    const i = part.indexOf("=");
    if (i > 0 && part.slice(0, i).trim() === name) {
      try {
        return decodeURIComponent(part.slice(i + 1).trim());
      } catch {
        return null;
      }
    }
  }
  return null;
}

function setCookie(req, res, value, maxAgeSeconds) {
  const secure = req.secure || req.headers["x-forwarded-proto"] === "https";
  res.append("Set-Cookie", `${COOKIE}=${encodeURIComponent(value)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAgeSeconds}${secure ? "; Secure" : ""}`);
}

async function startSession(req, res, userId) {
  const token = randomBytes(32).toString("base64url");
  await query("INSERT INTO user_sessions (token_hash, user_id, expires_at) VALUES ($1, $2, now() + make_interval(days => $3))", [sha256(token), userId, SESSION_DAYS]);
  query("DELETE FROM user_sessions WHERE expires_at < now()").catch(() => {}); // housekeeping; never blocks a login
  setCookie(req, res, token, SESSION_DAYS * 86400);
}

const publicUser = (u) => ({ id: u.id, name: u.name, email: u.email });

/** The signed-in seller for this request, or null. */
export async function currentUser(req) {
  const token = readCookie(req, COOKIE);
  if (!token) return null;
  const { rows } = await query(
    `SELECT u.id, u.name, u.email FROM user_sessions s JOIN users u ON u.id = s.user_id WHERE s.token_hash = $1 AND s.expires_at > now()`,
    [sha256(token)],
  );
  return rows[0] ?? null;
}

/** Express middleware: 401 unless signed in; otherwise puts the seller on req.user. */
export async function requireUser(req, res, next) {
  try {
    const user = await currentUser(req);
    if (!user) return res.status(401).json({ error: "Please sign in." });
    req.user = user;
    next();
  } catch (err) {
    next(err);
  }
}

// ---- sign-in attempts: a few per address per window, so a password cannot be guessed at speed ----------------------

const attempts = new Map(); // "ip|email" -> { n, resetAt }
const WINDOW_MS = 15 * 60 * 1000;
const MAX_FAILS = 10;

function throttled(key) {
  const a = attempts.get(key);
  if (a && a.resetAt < Date.now()) attempts.delete(key);
  return (attempts.get(key)?.n ?? 0) >= MAX_FAILS;
}
function failed(key) {
  const a = attempts.get(key);
  if (!a || a.resetAt < Date.now()) attempts.set(key, { n: 1, resetAt: Date.now() + WINDOW_MS });
  else a.n++;
  if (attempts.size > 5000) for (const [k, v] of attempts) if (v.resetAt < Date.now()) attempts.delete(k);
}

// ---- routes --------------------------------------------------------------------------------------------------------

export function authRouter() {
  const router = express.Router();
  const wrap = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);

  router.post("/signup", wrap(async (req, res) => {
    const { value, fields } = validateSignup(req.body);
    if (Object.keys(fields).length) return res.status(400).json({ error: Object.values(fields)[0], fields });

    const passwordHash = await hashPassword(value.password);
    const id = randomUUID();
    let user;
    try {
      user = await transaction(async (db) => {
        await db.query("SELECT pg_advisory_xact_lock(727275)"); // two first sign-ups at once must not both take over the old listings
        const { rows } = await db.query("INSERT INTO users (id, name, email, password_hash) VALUES ($1, $2, $3, $4) RETURNING id, name, email", [id, value.name, value.email, passwordHash]);
        const first = (await db.query("SELECT count(*)::int AS n FROM users")).rows[0].n === 1;
        // Listings made before accounts existed belong to whoever creates the first account.
        if (first) await db.query("UPDATE listings SET user_id = $1 WHERE user_id IS NULL", [id]);
        return rows[0];
      });
    } catch (err) {
      if (err.code === "23505") return res.status(409).json({ error: "An account with this email already exists. Sign in instead.", fields: { email: "An account with this email already exists." } });
      throw err;
    }
    await startSession(req, res, user.id);
    res.status(201).json({ user: publicUser(user) });
  }));

  router.post("/login", wrap(async (req, res) => {
    const email = normaliseEmail(req.body?.email);
    const password = typeof req.body?.password === "string" ? req.body.password : "";
    const key = `${req.ip}|${email}`;
    if (throttled(key)) return res.status(429).json({ error: "Too many attempts. Wait a few minutes and try again." });

    const { rows } = await query("SELECT id, name, email, password_hash FROM users WHERE email = $1", [email]);
    const user = rows[0];
    const ok = password.length > 0 && password.length <= 200 && (await verifyPassword(password, user?.password_hash ?? (await dummyHash()))) && !!user;
    if (!ok) {
      failed(key);
      return res.status(401).json({ error: "Incorrect email or password." });
    }
    attempts.delete(key);
    await startSession(req, res, user.id);
    res.json({ user: publicUser(user) });
  }));

  router.post("/logout", wrap(async (req, res) => {
    const token = readCookie(req, COOKIE);
    if (token) await query("DELETE FROM user_sessions WHERE token_hash = $1", [sha256(token)]);
    setCookie(req, res, "", 0);
    res.json({ ok: true });
  }));

  // Not a 401 when signed out: the page asks this on every load and a signed-out visitor is a normal case.
  router.get("/me", wrap(async (req, res) => {
    const user = await currentUser(req);
    res.json({ user: user ? publicUser(user) : null });
  }));

  return router;
}
