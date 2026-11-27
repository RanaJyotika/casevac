/**
 * The repository each test runs against.
 *
 *   npm test          → a fresh JSON file in a temp folder per test (default)
 *   npm run test:pg   → PostgreSQL, emptied before every test
 *
 * PostgreSQL runs use a separate test database: DATABASE_URL and
 * DATABASE_MIGRATION_URL from .env.local with "_test" added to the database
 * name (create it with `npm run db:setup -- --test` and
 * `npm run db:migrate -- --test`), or CASEVAC_TEST_DATABASE_URL and
 * CASEVAC_TEST_DATABASE_MIGRATION_URL when set. A database whose name does not
 * end in "_test" is used only when it is empty and
 * CASEVAC_TEST_ALLOW_NON_TEST_DB=1, so tests can never wipe real records.
 */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import pg from "pg";
import { JsonFileRepository } from "@/lib/data/json-file-repository";
import { PostgresRepository } from "@/lib/data/postgres-repository";
import type { CasevacRepository } from "@/lib/data/repository";

export const testBackend: "json" | "postgres" =
  process.env.CASEVAC_TEST_BACKEND === "postgres" ? "postgres" : "json";

let tempDir: string | null = null;
let ownerPool: pg.Pool | null = null;
let checkedDatabase = false;

function withTestDatabase(url: string | undefined, name: string): string {
  if (!url) throw new Error(`${name} is not set in .env.local.`);
  const u = new URL(url);
  u.pathname = `/${decodeURIComponent(u.pathname.replace(/^\//, ""))}_test`;
  return u.toString();
}

/** App-role and owner-role URLs of the PostgreSQL test database. */
export function testDatabaseUrls(): { app: string; owner: string } {
  return testUrls();
}

function testUrls(): { app: string; owner: string } {
  try {
    process.loadEnvFile(".env.local");
  } catch {
    // No .env.local: rely on the environment.
  }
  return {
    app: process.env.CASEVAC_TEST_DATABASE_URL ?? withTestDatabase(process.env.DATABASE_URL, "DATABASE_URL"),
    owner:
      process.env.CASEVAC_TEST_DATABASE_MIGRATION_URL ??
      withTestDatabase(process.env.DATABASE_MIGRATION_URL, "DATABASE_MIGRATION_URL"),
  };
}

const TABLES =
  "person, identity_credential, nfc_card, medical_team, team_member, mobile_login_account, admin_passkey, audit_event, event, device";

async function emptyDatabase(ownerUrl: string): Promise<void> {
  ownerPool ??= new pg.Pool({ connectionString: ownerUrl, max: 2, allowExitOnIdle: true });
  if (!checkedDatabase) {
    const { rows } = await ownerPool.query<{ db: string; n: string }>(
      `SELECT current_database() AS db,
              (SELECT count(*) FROM casevac.person) + (SELECT count(*) FROM casevac.audit_event) AS n`,
    );
    const { db, n } = rows[0];
    if (!db.endsWith("_test")) {
      if (process.env.CASEVAC_TEST_ALLOW_NON_TEST_DB !== "1" || Number(n) > 0) {
        throw new Error(
          `Refusing to run tests against "${db}": its name does not end in "_test"` +
            (Number(n) > 0 ? " and it holds records." : ". Set CASEVAC_TEST_ALLOW_NON_TEST_DB=1 to allow an empty one."),
        );
      }
    }
    checkedDatabase = true;
  }
  await ownerPool.query(`TRUNCATE ${TABLES} RESTART IDENTITY CASCADE; UPDATE casevac.display_counter SET value = 0;`);
}

/** A fresh, empty repository for one test. */
export async function openTestRepository(): Promise<CasevacRepository> {
  if (testBackend === "postgres") {
    const { app, owner } = testUrls();
    await emptyDatabase(owner);
    return new PostgresRepository(app);
  }
  tempDir = mkdtempSync(path.join(tmpdir(), "casevac-test-"));
  return new JsonFileRepository(path.join(tempDir, "db.json"));
}

/** A new repository instance over the same data (simulates a server restart). */
export function reopenTestRepository(): CasevacRepository {
  if (testBackend === "postgres") return new PostgresRepository(testUrls().app);
  if (!tempDir) throw new Error("openTestRepository() was not called");
  return new JsonFileRepository(path.join(tempDir, "db.json"));
}

/** Cleans up after one test. */
export function closeTestRepository(): void {
  if (tempDir) rmSync(tempDir, { recursive: true, force: true });
  tempDir = null;
}
