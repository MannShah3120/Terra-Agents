import fs from "node:fs";
import path from "node:path";
import pg from "pg";
import { config } from "./config.js";

/**
 * Postgres access. One pool for the process; the schema is created by the SQL files in server/db/migrations,
 * applied in name order and recorded in schema_migrations, so starting the server on an empty database just works.
 * Connection: DATABASE_URL, or the standard PG* variables (PGHOST, PGUSER, PGPASSWORD, PGDATABASE, PGPORT).
 */

const schema = config.db.schema;
if (!/^[a-z_][a-z0-9_]*$/i.test(schema)) throw new Error(`DB_SCHEMA "${schema}" is not a valid schema name`);

// numeric -> JS number (prices and budgets are small), bigint -> number (counts / ids)
pg.types.setTypeParser(1700, (v) => (v === null ? null : Number(v)));
pg.types.setTypeParser(20, (v) => (v === null ? null : Number(v)));

export const pool = new pg.Pool({
  connectionString: config.db.url,
  max: 10,
  // Every connection works inside our schema, so the SQL files never name it.
  options: `-c search_path=${schema}`,
});
pool.on("error", (err) => console.error("[db] idle client error:", err.message));

export const query = (text, params) => pool.query(text, params);

/** Runs `fn(client)` in a transaction; commits when it returns, rolls back when it throws. */
export async function transaction(fn) {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const result = await fn(client);
    await client.query("COMMIT");
    return result;
  } catch (err) {
    await client.query("ROLLBACK").catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}

let migrated = null;

/** Creates the schema if needed and applies any migration not yet applied. Safe to call more than once and from several processes. */
export function migrate() {
  migrated ??= run().catch((err) => {
    migrated = null; // let a later call retry (e.g. the database was still starting)
    throw err;
  });
  return migrated;
}

async function run() {
  const client = await pool.connect();
  try {
    await client.query(`CREATE SCHEMA IF NOT EXISTS "${schema}"`);
    // One migrator at a time: a second server starting against the same database waits here.
    await client.query("SELECT pg_advisory_lock(727274)");
    try {
      await client.query("CREATE TABLE IF NOT EXISTS schema_migrations (name text PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT now())");
      const done = new Set((await client.query("SELECT name FROM schema_migrations")).rows.map((r) => r.name));
      const files = fs.readdirSync(config.db.migrationsDir).filter((f) => f.endsWith(".sql")).sort();
      for (const file of files) {
        if (done.has(file)) continue;
        const sql = fs.readFileSync(path.join(config.db.migrationsDir, file), "utf8");
        await client.query("BEGIN");
        try {
          await client.query(sql);
          await client.query("INSERT INTO schema_migrations (name) VALUES ($1)", [file]);
          await client.query("COMMIT");
        } catch (err) {
          await client.query("ROLLBACK");
          throw new Error(`Migration ${file} failed: ${err.message}`);
        }
        console.log(`[db] applied migration ${file}`);
      }
    } finally {
      await client.query("SELECT pg_advisory_unlock(727274)");
    }
  } finally {
    client.release();
  }
}

export async function close() {
  await pool.end();
}
