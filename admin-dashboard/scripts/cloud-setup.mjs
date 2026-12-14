/**
 * Prepares an online copy of the dashboard (PostgreSQL at Neon, dashboard at
 * Render) from the database and settings on this PC:
 *
 *   npm run cloud:setup
 *
 * Needs .env.cloud with one line, the connection string from Neon:
 *   CLOUD_DATABASE_URL=postgresql://…
 *
 * 1. Creates the app role and the `casevac` schema online.
 * 2. Applies db/migrations.
 * 3. Copies the data in one transaction. The local database is only read. An
 *    online database that already holds people or events is left as it is.
 * 4. Writes .env.render: the settings to paste into Render. It holds secrets;
 *    git ignores it (.env*). Passwords made in an earlier run are kept.
 *
 * Windows Hello keys (admin_passkey) are not copied: they work only on the
 * address they were made for.
 */
import { spawnSync } from "node:child_process";
import { randomBytes, randomInt } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseEnv } from "node:util";
import pg from "pg";

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const RENDER_FILE = path.join(root, ".env.render");
const APP_ROLE = "casevac_app";
/** Parents before children. */
const TABLES = [
  "person", "identity_credential", "medical_team", "team_member", "mobile_login_account",
  "audit_event", "display_counter", "device", "event", "nfc_card",
];
const IDENTITY = { audit_event: "seq", event: "server_seq" };

function fail(message) {
  console.error(`\n${message}\n`);
  process.exit(1);
}

const raw = process.env.CLOUD_DATABASE_URL?.trim();
if (!raw) fail("CLOUD_DATABASE_URL is missing. Put the Neon connection string in admin-dashboard/.env.cloud and save the file.");
let cloud;
try {
  cloud = new URL(raw);
} catch {
  fail("CLOUD_DATABASE_URL is not a valid address. Copy the whole connection string from Neon, starting with postgresql://");
}
if (!process.env.DATABASE_MIGRATION_URL) fail("DATABASE_MIGRATION_URL is not set in .env.local.");
const isLocal = ["localhost", "127.0.0.1"].includes(cloud.hostname);
// The direct address: the dashboard keeps its own pool and uses session settings.
cloud.hostname = cloud.hostname.replace("-pooler.", ".");
cloud.search = isLocal ? "" : "?sslmode=verify-full";

const connect = async (url, label) => {
  const client = new pg.Client({ connectionString: url, application_name: "casevac-cloud-setup" });
  await client.connect().catch(e => fail(`Could not connect to the ${label} database: ${e.message}`));
  return client;
};

const previous = existsSync(RENDER_FILE) ? parseEnv(readFileSync(RENDER_FILE, "utf8")) : {};
const rolePassword = (previous.DATABASE_URL && new URL(previous.DATABASE_URL).password) || randomBytes(24).toString("hex");
const letters = "abcdefghjkmnpqrstuvwxyz23456789";
const group = () => Array.from({ length: 5 }, () => letters[randomInt(letters.length)]).join("");

const source = await connect(process.env.DATABASE_MIGRATION_URL, "local");
const target = await connect(cloud.href, "Neon");
const db = pg.escapeIdentifier(decodeURIComponent(cloud.pathname.slice(1)));

/* 1. Role and schema */
const { rowCount: hasRole } = await target.query("SELECT 1 FROM pg_roles WHERE rolname = $1", [APP_ROLE]);
await target.query(`${hasRole ? "ALTER" : "CREATE"} ROLE ${APP_ROLE} LOGIN PASSWORD '${rolePassword}'`);
await target.query("CREATE SCHEMA IF NOT EXISTS casevac");
await target.query(`GRANT USAGE ON SCHEMA casevac TO ${APP_ROLE}`);
await target.query(`ALTER DEFAULT PRIVILEGES IN SCHEMA casevac GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO ${APP_ROLE}`);
await target.query(`ALTER DEFAULT PRIVILEGES IN SCHEMA casevac GRANT USAGE, SELECT ON SEQUENCES TO ${APP_ROLE}`);
await target.query(`ALTER ROLE ${APP_ROLE} IN DATABASE ${db} SET search_path = casevac`);
console.log("1. Online database connected, app user ready.");

/* 2. Tables */
const migrate = spawnSync(process.execPath, [path.join(root, "scripts", "db-migrate.mjs")], {
  stdio: "inherit",
  env: { ...process.env, DATABASE_MIGRATION_URL: cloud.href },
});
if (migrate.status !== 0) fail("The tables could not be created online. Nothing was copied.");
console.log("2. Tables ready.");

/* 3. Data */
const { rows: [used] } = await target.query(
  "SELECT (SELECT count(*) FROM casevac.person) + (SELECT count(*) FROM casevac.event) AS n",
);
if (Number(used.n) > 0) {
  console.log("3. The online database already has data, so nothing was copied.");
} else {
  // The local database may have columns added by another branch's migration.
  const columnsOf = async client =>
    (await client.query(
      "SELECT table_name || '.' || column_name AS name FROM information_schema.columns WHERE table_schema = 'casevac' AND table_name = ANY($1)",
      [TABLES],
    )).rows.map(r => r.name);
  const online = new Set(await columnsOf(target));
  const unknown = (await columnsOf(source)).filter(name => !online.has(name));
  if (unknown.length) console.log(`   Not copied (this version does not use them): ${unknown.join(", ")}`);

  await source.query("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY");
  await target.query("BEGIN");
  try {
    await target.query("DELETE FROM casevac.display_counter");
    for (const table of TABLES) {
      // As text end to end, so large numbers and microseconds survive.
      const { rows: [from] } = await source.query(
        `SELECT count(*)::int AS n, coalesce(json_agg(t), '[]')::text AS data FROM casevac.${table} t`,
      );
      const { rowCount } = await target.query(
        `INSERT INTO casevac.${table} OVERRIDING SYSTEM VALUE
         SELECT * FROM json_populate_recordset(NULL::casevac.${table}, $1::json)`,
        [from.data],
      );
      if (rowCount !== from.n) throw new Error(`${table}: ${rowCount} of ${from.n} rows copied`);
      const id = IDENTITY[table];
      if (id && from.n > 0) {
        await target.query(
          `SELECT setval(pg_get_serial_sequence('casevac.${table}', '${id}'), (SELECT max(${id}) FROM casevac.${table}))`,
        );
      }
      console.log(`   ${table}: ${from.n}`);
    }
    await target.query("COMMIT");
  } catch (error) {
    await target.query("ROLLBACK").catch(() => {});
    fail(`The data could not be copied: ${error.message}\nNothing was saved online.`);
  }
  await source.query("ROLLBACK");
  console.log("3. Data copied.");
}
await source.end();
await target.end();

/* 4. Settings for Render */
const appUrl = new URL(cloud.href);
appUrl.username = APP_ROLE;
appUrl.password = rolePassword;
const settings = {
  NODE_VERSION: process.versions.node,
  TZ: "Asia/Kolkata",
  CASEVAC_DATA_SOURCE: "backend",
  DATABASE_URL: appUrl.href,
  CASEVAC_SESSION_SECRET: previous.CASEVAC_SESSION_SECRET || randomBytes(32).toString("base64url"),
  DEMO_ADMIN_ID: process.env.DEMO_ADMIN_ID || "ADM-DEMO-01",
  DEMO_ADMIN_NAME: process.env.DEMO_ADMIN_NAME || "Demo Administrator",
  DEMO_ADMIN_PASSWORD: previous.DEMO_ADMIN_PASSWORD || [group(), group(), group()].join("-"),
};
// Same keys as here, so QR codes already issued and saved passwords keep working.
for (const [key, value] of Object.entries(process.env)) {
  if (/^CASEVAC_(QR_ISSUER|TRANSFER_KEY|LOGIN_VAULT|CARD_(KEY|MASTER))/.test(key) && value) settings[key] = value;
}
writeFileSync(RENDER_FILE, Object.entries(settings).map(([k, v]) => `${k}=${v}`).join("\n") + "\n", { mode: 0o600 });
console.log("4. Settings for Render written to admin-dashboard/.env.render (keep this file private).");
