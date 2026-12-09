import fs from "node:fs";
import path from "node:path";
import { config } from "./config.js";

/**
 * Plain-file storage, segregated by product category:
 *   data/listings/<category>/<id>/listing.json
 *   data/listings/<category>/<id>/images/1.jpg ...
 * New jobs start in data/listings/_inbox/<id> until the category is known.
 * (Swap for Postgres + object storage later; the interface stays the same.)
 */

const INBOX = "_inbox";
const dirCache = new Map();

fs.mkdirSync(config.dataDir, { recursive: true });

function categoryDirs() {
  return fs.readdirSync(config.dataDir, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name);
}

export function findDir(id) {
  if (!/^[0-9a-f-]{36}$/.test(id)) return null;
  const cached = dirCache.get(id);
  if (cached && fs.existsSync(cached)) return cached;
  for (const cat of categoryDirs()) {
    const dir = path.join(config.dataDir, cat, id);
    if (fs.existsSync(dir)) {
      dirCache.set(id, dir);
      return dir;
    }
  }
  return null;
}

export function createJob(id) {
  const dir = path.join(config.dataDir, INBOX, id);
  fs.mkdirSync(path.join(dir, "images"), { recursive: true });
  dirCache.set(id, dir);
  return dir;
}

export function saveImage(id, index, buffer) {
  fs.writeFileSync(path.join(findDir(id), "images", `${index}.jpg`), buffer);
}

export function save(id, listing) {
  const dir = findDir(id);
  fs.writeFileSync(path.join(dir, "listing.json"), JSON.stringify(listing, null, 2));
}

/**
 * Move a job from the inbox into its category folder.
 * On Windows a rename can fail with EPERM/EBUSY while antivirus or the indexer briefly holds the
 * folder, so retry a few times and finally fall back to copy + delete.
 */
export async function relocate(id, category) {
  const from = findDir(id);
  const to = path.join(config.dataDir, category, id);
  if (from === to) return;
  fs.mkdirSync(path.dirname(to), { recursive: true });

  for (let attempt = 1; attempt <= 5; attempt++) {
    try {
      fs.renameSync(from, to);
      dirCache.set(id, to);
      return;
    } catch (err) {
      if (!["EPERM", "EBUSY", "EACCES"].includes(err.code)) throw err;
      await new Promise((r) => setTimeout(r, 50 * attempt));
    }
  }
  fs.cpSync(from, to, { recursive: true });
  dirCache.set(id, to);
  fs.rm(from, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }, () => {}); // best effort
}

export function get(id) {
  const dir = findDir(id);
  if (!dir) return null;
  const file = path.join(dir, "listing.json");
  return fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, "utf8")) : null;
}

export function imagePath(id, file) {
  const dir = findDir(id);
  if (!dir || !/^\d+\.jpg$/.test(file)) return null;
  const p = path.join(dir, "images", file);
  return fs.existsSync(p) ? p : null;
}

/** Summaries grouped for the UI: newest first. */
export function list() {
  const out = [];
  for (const cat of categoryDirs()) {
    for (const id of fs.readdirSync(path.join(config.dataDir, cat))) {
      const l = get(id);
      if (!l) continue;
      out.push({
        id: l.id,
        status: l.status,
        category: l.category?.id ?? null,
        category_label: l.category?.label ?? null,
        title: l.listing?.title ?? l.category?.product_summary ?? null,
        created_at: l.created_at,
        thumbnail: l.images?.[0]?.file ?? null,
      });
    }
  }
  return out.sort((a, b) => (a.created_at < b.created_at ? 1 : -1));
}
