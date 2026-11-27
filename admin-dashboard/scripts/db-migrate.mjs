/**
 * Applies the SQL migrations in db/migrations to the database in
 * DATABASE_MIGRATION_URL (the owner role), in file-name order.
 *
 *   npm run db:migrate            # apply every migration not applied yet
 *   npm run db:migrate -- --status
 *   npm run db:migrate -- --test   # the "<database>_test" database for `npm run test:pg`
 *
 * Each file runs in its own transaction and is recorded in
 * casevac.schema_migrations with a SHA-256 checksum. A migration that was
 * edited after it was applied stops the run: add a new migration instead.
 * Files are named NNNN_short_name.sql (e.g. 0002_field_events.sql).
 */
import { createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import pg from "pg";

const here = path.dirname(fileURLToPath(import.meta.url));
const migrationsDir = path.join(here, "..", "db", "migrations");
const FILE_NAME = /^(\d{4})_([a-z0-9_]+)\.sql$/;

function fail(message) {
  console.error(`\n${message}\n`);
  process.exit(1);
}

const configuredUrl = process.env.DATABASE_MIGRATION_URL;
if (!configuredUrl) fail("DATABASE_MIGRATION_URL is not set in .env.local.");
const statusOnly = process.argv.includes("--status");

// --test: the "<database>_test" database used by `npm run test:pg`.
function testDatabaseUrl(value) {
  const u = new URL(value);
  u.pathname = `/${decodeURIComponent(u.pathname.replace(/^\//, ""))}_test`;
  return u.toString();
}
const url = process.argv.includes("--test") ? testDatabaseUrl(configuredUrl) : configuredUrl;
console.log(`Database: ${decodeURIComponent(new URL(url).pathname.slice(1))}`);

const files = readdirSync(migrationsDir)
  .filter((name) => name.endsWith(".sql"))
  .sort()
  .map((name) => {
    const match = FILE_NAME.exec(name);
    if (!match) fail(`Migration file name must look like 0001_short_name.sql: ${name}`);
    const sql = readFileSync(path.join(migrationsDir, name), "utf8");
    return { version: match[1], name, sql, checksum: createHash("sha256").update(sql).digest("hex") };
  });
const versions = new Set();
for (const f of files) {
  if (versions.has(f.version)) fail(`Two migrations share the number ${f.version}.`);
  versions.add(f.version);
}

const client = new pg.Client({ connectionString: url, application_name: "casevac-migrate" });
try {
  await client.connect();
} catch (error) {
  fail(`Could not connect with DATABASE_MIGRATION_URL: ${error.message}`);
}

try {
  // One migrator at a time.
  await client.query("SELECT pg_advisory_lock(hashtext('casevac.migrate'))");
  await client.query(`
    CREATE TABLE IF NOT EXISTS casevac.schema_migrations (
      version     text PRIMARY KEY,
      name        text NOT NULL,
      checksum    text NOT NULL,
      applied_at  timestamptz NOT NULL DEFAULT now()
    )`);
  const { rows } = await client.query("SELECT version, name, checksum, applied_at FROM casevac.schema_migrations");
  const applied = new Map(rows.map((r) => [r.version, r]));

  for (const f of files) {
    const done = applied.get(f.version);
    if (done && done.checksum !== f.checksum) {
      fail(`${f.name} was changed after it was applied (${done.applied_at.toISOString()}). Undo the edit and add a new migration instead.`);
    }
  }

  if (statusOnly) {
    for (const f of files) {
      const done = applied.get(f.version);
      console.log(`${done ? "applied" : "pending"}  ${f.name}${done ? `  (${done.applied_at.toISOString()})` : ""}`);
    }
    process.exit(0);
  }

  const pending = files.filter((f) => !applied.has(f.version));
  if (pending.length === 0) {
    console.log("Database is up to date.");
  }
  for (const f of pending) {
    process.stdout.write(`Applying ${f.name} … `);
    try {
      await client.query("BEGIN");
      await client.query(f.sql);
      await client.query(
        "INSERT INTO casevac.schema_migrations (version, name, checksum) VALUES ($1, $2, $3)",
        [f.version, f.name, f.checksum],
      );
      await client.query("COMMIT");
      console.log("done");
    } catch (error) {
      await client.query("ROLLBACK").catch(() => {});
      console.log("FAILED");
      fail(`${f.name}: ${error.message}${error.position ? ` (at character ${error.position})` : ""}\nNothing from this file was applied.`);
    }
  }
} finally {
  await client.end().catch(() => {});
}
