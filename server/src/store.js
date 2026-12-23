import fs from "node:fs";
import path from "node:path";
import { config } from "./config.js";
import { pickCover } from "./cover.js";
import { query, transaction } from "./db.js";
import { parsePrice } from "./pricing.js";

/**
 * Listing storage (Postgres + a folder of photos):
 *   listings          one row per upload; `data` holds the full pipeline record, columns hold what we filter / count by
 *   listing_images    one row per photo: its path (relative to the uploads folder) and what it shows
 *   <uploads>/<listing id>/1.jpg ...   the photo files, served at /api/uploads/<listing id>/1.jpg
 * Every function is async. The record you `save` is the same JSON document the pipeline has always produced.
 */

const ID = /^[0-9a-f-]{36}$/;
const relPath = (id, index) => `${id}/${index}.jpg`; // always forward slashes: it is also part of the URL
export const imageUrl = (rel) => `/api/uploads/${rel}`;

/** Registers a new upload (status "processing") for a seller and makes its photo folder. */
export async function createJob(id, userId = null) {
  await fs.promises.mkdir(path.join(config.uploadsDir, id), { recursive: true });
  await query("INSERT INTO listings (id, user_id) VALUES ($1, $2) ON CONFLICT (id) DO NOTHING", [id, userId]);
}

/** The seller who owns a listing: their user id, null for a listing made before accounts existed, undefined if there is no such listing. */
export async function ownerOf(id) {
  if (!ID.test(id ?? "")) return undefined;
  const { rows } = await query("SELECT user_id FROM listings WHERE id = $1", [id]);
  return rows[0] ? rows[0].user_id : undefined;
}

/** Writes photo number `index` (1-based) to disk and records its path. Returns the relative path. */
export async function saveImage(id, index, buffer, { width = null, height = null } = {}) {
  const rel = relPath(id, index);
  const abs = path.join(config.uploadsDir, rel);
  await fs.promises.mkdir(path.dirname(abs), { recursive: true });
  await fs.promises.writeFile(abs, buffer);
  await transaction(async (db) => {
    await db.query(
      `INSERT INTO listing_images (listing_id, position, file_name, file_path, width, height, size_bytes)
       VALUES ($1, $2, $3, $4, $5, $6, $7)
       ON CONFLICT (listing_id, position) DO UPDATE
         SET file_name = EXCLUDED.file_name, file_path = EXCLUDED.file_path, width = EXCLUDED.width, height = EXCLUDED.height, size_bytes = EXCLUDED.size_bytes`,
      [id, index, `${index}.jpg`, rel, width, height, buffer.length],
    );
    await db.query("UPDATE listings SET image_count = (SELECT count(*) FROM listing_images WHERE listing_id = $1) WHERE id = $1", [id]);
  });
  return rel;
}

/** Saves the whole record, and mirrors the bits we query on into columns (and the photo notes into listing_images). */
export async function save(id, listing) {
  const title = listing.listing?.title ?? listing.category?.product_summary ?? null;
  await transaction(async (db) => {
    await db.query(
      `INSERT INTO listings (id, status, stage, category_id, category_label, title, city, asking_price, seller_notes, details_confirmed, error, sale_price, floor_price, data, created_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, COALESCE($15::timestamptz, now()))
       ON CONFLICT (id) DO UPDATE SET
         status = EXCLUDED.status, stage = EXCLUDED.stage, category_id = EXCLUDED.category_id, category_label = EXCLUDED.category_label,
         title = EXCLUDED.title, city = EXCLUDED.city, asking_price = EXCLUDED.asking_price, seller_notes = EXCLUDED.seller_notes,
         details_confirmed = EXCLUDED.details_confirmed, error = EXCLUDED.error,
         sale_price = EXCLUDED.sale_price, floor_price = EXCLUDED.floor_price, data = EXCLUDED.data, updated_at = now()`,
      [
        id,
        listing.status ?? "processing",
        listing.stage ?? null,
        listing.category?.id ?? null,
        listing.category?.label ?? null,
        title,
        listing.seller_input?.city || null,
        listing.seller_input?.asking_price ?? null,
        listing.seller_input?.notes || null,
        listing.details_confirmed === true,
        listing.error ?? null,
        listing.sale?.asking_price ?? null,
        listing.sale?.floor_price ?? null,
        JSON.stringify(listing),
        listing.created_at ?? null,
      ],
    );
    for (const im of listing.images ?? []) {
      await db.query(
        `UPDATE listing_images SET width = COALESCE($3, width), height = COALESCE($4, height), shot_type = $5, usable = $6, note = $7
         WHERE listing_id = $1 AND position = $2`,
        [id, im.index, im.width ?? null, im.height ?? null, im.shot_type ?? null, im.usable ?? null, im.note ?? null],
      );
    }
  });
}

export async function get(id) {
  if (!ID.test(id ?? "")) return null;
  const { rows } = await query("SELECT data FROM listings WHERE id = $1", [id]);
  const data = rows[0]?.data;
  return data && Object.keys(data).length ? data : null; // a row with no record yet is a job that has not saved anything
}

/** The counters kept beside the record: photos uploaded and chats that discussed it. */
export async function counts(id) {
  if (!ID.test(id ?? "")) return null;
  const { rows } = await query("SELECT image_count, chat_count FROM listings WHERE id = $1", [id]);
  return rows[0] ?? null;
}

/** Absolute path of one photo on disk, or null. */
export async function imagePath(id, file) {
  if (!ID.test(id ?? "") || !/^\d+\.jpg$/.test(file ?? "")) return null;
  const { rows } = await query("SELECT file_path FROM listing_images WHERE listing_id = $1 AND file_name = $2", [id, file]);
  if (!rows[0]) return null;
  const abs = path.join(config.uploadsDir, rows[0].file_path);
  return fs.existsSync(abs) ? abs : null;
}

/**
 * Summaries for the UI: newest first. With `userId`, only that seller's listings.
 * `cover` is the best photo (see cover.js), `price` what buyers are quoted, `buyer_count` the chats where a buyer actually wrote.
 */
export async function list({ userId = null } = {}) {
  const { rows } = await query(
    `SELECT l.id, l.status, l.category_id AS category, l.category_label, l.title, l.created_at, l.image_count, l.chat_count,
            l.sale_price, l.asking_price, l.data->'images' AS images,
            (SELECT file_name FROM listing_images i WHERE i.listing_id = l.id ORDER BY position LIMIT 1) AS thumbnail,
            (SELECT count(*)::int FROM chat_sessions c
              WHERE (c.listing_id = l.id OR EXISTS (SELECT 1 FROM chat_session_products p WHERE p.session_id = c.id AND p.listing_id = l.id))
                AND EXISTS (SELECT 1 FROM chat_messages m WHERE m.session_id = c.id AND m.role = 'user')
                AND NOT COALESCE((c.state->>'preview')::boolean, false)) AS buyer_count
       FROM listings l
      WHERE l.data <> '{}'::jsonb AND ($1::uuid IS NULL OR l.user_id = $1)
      ORDER BY l.created_at DESC`,
    [userId],
  );
  return rows.map(({ images, sale_price, asking_price, ...r }) => ({
    ...r,
    created_at: r.created_at.toISOString(),
    cover: pickCover(images) ?? r.thumbnail,
    price: sale_price ?? parsePrice(asking_price),
  }));
}

/**
 * Deletes a listing, its photo rows (cascade) and its photo folder. Chats about it are kept; they just no longer point at it.
 * Returns false when there is no such listing.
 */
export async function remove(id) {
  if (!ID.test(id ?? "")) return false;
  const { rowCount } = await query("DELETE FROM listings WHERE id = $1", [id]);
  if (!rowCount) return false;
  await fs.promises.rm(path.join(config.uploadsDir, id), { recursive: true, force: true }).catch((e) => console.error(`[${id}] could not remove photos:`, e));
  return true;
}

/** Full records of every finished listing: what the sales agent may sell. */
export async function listReady() {
  const { rows } = await query("SELECT data FROM listings WHERE status = 'ready' ORDER BY created_at");
  return rows.map((r) => r.data);
}
