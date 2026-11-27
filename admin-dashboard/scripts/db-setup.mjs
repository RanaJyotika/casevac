/**
 * Creates or repairs the local CASEVAC PostgreSQL database from .env.local:
 *
 *   npm run db:setup
 *   npm run db:setup -- --test     # the "<database>_test" database for `npm run test:pg`
 *
 * Reads DATABASE_URL (app role) and DATABASE_MIGRATION_URL (owner role), then
 * runs scripts/db-setup.sql with psql as the PostgreSQL superuser. psql asks
 * for the superuser's password itself; nothing else is typed. Safe to re-run:
 * it also resets both roles' passwords to the ones in .env.local.
 *
 * Options (environment): PGSUPERUSER (default "postgres"), PSQL (path to psql).
 * Passwords are sent to psql on stdin, never on the command line.
 */
import { spawnSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));

function fail(message) {
  console.error(`\n${message}\n`);
  process.exit(1);
}

/** Letters, digits and - . _ ~ only: they need no escaping in a URL or in psql. */
const SAFE = /^[A-Za-z0-9._~-]+$/;

function readUrl(name) {
  const raw = process.env[name];
  if (!raw) fail(`${name} is not set in .env.local.`);
  let url;
  try {
    url = new URL(raw);
  } catch {
    fail(`${name} is not a valid URL. Expected postgres://user:password@localhost:5432/database`);
  }
  if (url.protocol !== "postgres:" && url.protocol !== "postgresql:") {
    fail(`${name} must start with postgres://`);
  }
  const user = decodeURIComponent(url.username);
  const password = decodeURIComponent(url.password);
  const database = decodeURIComponent(url.pathname.replace(/^\//, ""));
  for (const [label, value] of [["user name", user], ["password", password], ["database name", database]]) {
    if (!value) fail(`${name} has no ${label}.`);
    if (!SAFE.test(value)) {
      fail(`${name}: the ${label} may only use letters, digits and - . _ ~`);
    }
  }
  return { user, password, database, host: url.hostname || "localhost", port: url.port || "5432" };
}

function findPsql() {
  if (process.env.PSQL) return process.env.PSQL;
  const probe = spawnSync("psql", ["--version"], { stdio: "ignore", shell: false });
  if (probe.status === 0) return "psql";
  const base = "C:\\Program Files\\PostgreSQL";
  if (existsSync(base)) {
    const versions = readdirSync(base)
      .filter((v) => existsSync(path.join(base, v, "bin", "psql.exe")))
      .sort((a, b) => Number(b) - Number(a));
    if (versions.length > 0) return path.join(base, versions[0], "bin", "psql.exe");
  }
  fail("psql was not found. Install PostgreSQL or set PSQL to the full path of psql.");
}

const app = readUrl("DATABASE_URL");
const owner = readUrl("DATABASE_MIGRATION_URL");
if (app.database !== owner.database || app.host !== owner.host || app.port !== owner.port) {
  fail("DATABASE_URL and DATABASE_MIGRATION_URL must point at the same host, port and database.");
}
if (app.user === owner.user) {
  fail("DATABASE_URL and DATABASE_MIGRATION_URL must use two different users (app and owner).");
}

// --test: the same roles, on a separate "<database>_test" database used by `npm run test:pg`.
const database = process.argv.includes("--test") ? `${app.database}_test` : app.database;
const superuser = process.env.PGSUPERUSER || "postgres";
const psql = findPsql();

console.log(`Setting up database "${database}" on ${app.host}:${app.port}`);
console.log(`  owner role: ${owner.user}`);
console.log(`  app role:   ${app.user}`);
console.log(`Connecting as superuser "${superuser}" — enter its password when asked.\n`);

const script = [
  `\\set owner_user ${owner.user}`,
  `\\set owner_pw ${owner.password}`,
  `\\set app_user ${app.user}`,
  `\\set app_pw ${app.password}`,
  `\\set db ${database}`,
  readFileSync(path.join(here, "db-setup.sql"), "utf8"),
].join("\n");

const result = spawnSync(
  psql,
  ["-X", "-q", "-h", app.host, "-p", app.port, "-U", superuser, "-d", "postgres", "-v", "ON_ERROR_STOP=1"],
  { input: script, stdio: ["pipe", "inherit", "inherit"] },
);
if (result.error) fail(`Could not start psql: ${result.error.message}`);
process.exit(result.status ?? 1);
