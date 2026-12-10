// Import this FIRST in a test file: it points the app at a private Postgres schema and a temp uploads folder
// (config.js reads the environment when it is first imported). Call `teardown()` in after().
//
// Needs a Postgres to talk to: TEST_DATABASE_URL, or DATABASE_URL. For example:
//   docker run -d --name terra-pg -e POSTGRES_PASSWORD=postgres -p 5433:5432 postgres:16-alpine
//   TEST_DATABASE_URL=postgres://postgres:postgres@localhost:5433/postgres npm test
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { randomBytes } from "node:crypto";

const url = process.env.TEST_DATABASE_URL || process.env.DATABASE_URL;
if (!url) {
  throw new Error("The tests need Postgres: set TEST_DATABASE_URL (e.g. postgres://postgres:postgres@localhost:5433/postgres).");
}

export const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "terra-test-"));
export const schema = `test_${randomBytes(6).toString("hex")}`;
process.env.DATABASE_URL = url;
process.env.DB_SCHEMA = schema;
process.env.UPLOADS_DIR = path.join(tmp, "uploads");

const { migrate, query, close } = await import("../src/db.js");
await migrate();

export async function teardown() {
  await query(`DROP SCHEMA "${schema}" CASCADE`);
  await close();
  fs.rmSync(tmp, { recursive: true, force: true });
}
