/**
 * Copies the JSON demo store into PostgreSQL, then reads everything back and
 * checks it matches.
 *
 *   npm run db:import                         # .data/casevac-demo-db.json → DATABASE_URL
 *   npm run db:import -- --file <path>
 *
 * Runs in one transaction: either every record is copied or none is. Refuses
 * when the database already holds records. The JSON file is never changed, so
 * it stays as a backup; switch the dashboard over with
 * CASEVAC_DATA_SOURCE=backend afterwards.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { emptySnapshot } from "../src/lib/data/json-file-repository";
import { PostgresRepository } from "../src/lib/data/postgres-repository";
import type { DatabaseSnapshot } from "../src/lib/domain/types";

function fail(message: string): never {
  console.error(`\n${message}\n`);
  process.exit(1);
}

function readSnapshot(file: string): DatabaseSnapshot {
  let parsed: DatabaseSnapshot;
  try {
    parsed = JSON.parse(readFileSync(file, "utf8")) as DatabaseSnapshot;
  } catch (error) {
    fail(`Could not read ${file}: ${(error as Error).message}`);
  }
  if (parsed.schemaVersion !== 1) fail(`Unsupported demo data schema version: ${String(parsed.schemaVersion)}`);
  // Same defaults the JSON store applies when it loads an older file.
  const empty = emptySnapshot();
  return { ...empty, ...parsed, counters: { ...empty.counters, ...parsed.counters } };
}

const ISO_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:\d{2})$/;

/**
 * Comparable form of a value: keys sorted, absent and null treated alike,
 * timestamps normalised to one ISO format.
 */
function canonical(value: unknown): unknown {
  if (value === undefined || value === null) return null;
  if (typeof value === "string" && ISO_TIME.test(value)) return new Date(value).toISOString();
  if (Array.isArray(value)) return value.map(canonical);
  if (typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const key of Object.keys(value as object).sort()) {
      const v = canonical((value as Record<string, unknown>)[key]);
      if (v !== null) out[key] = v;
    }
    return out;
  }
  return value;
}

/** Records as a map by id, so order differences do not count as mismatches. */
function byId(list: { id: string }[]): Map<string, string> {
  return new Map(list.map(item => [item.id, JSON.stringify(canonical(item))]));
}

function compare(label: string, expected: { id: string }[], actual: { id: string }[]): string[] {
  const want = byId(expected);
  const got = byId(actual);
  const problems: string[] = [];
  if (want.size !== got.size) problems.push(`${label}: ${want.size} in the file, ${got.size} in the database`);
  for (const [id, json] of want) {
    if (!got.has(id)) problems.push(`${label} ${id}: missing from the database`);
    else if (got.get(id) !== json) problems.push(`${label} ${id}: stored differently`);
  }
  return problems;
}

async function main() {
  const args = process.argv.slice(2);
  const fileIndex = args.indexOf("--file");
  const file = path.resolve(
    fileIndex >= 0 && args[fileIndex + 1]
      ? args[fileIndex + 1]
      : (process.env.CASEVAC_DEMO_DATA_FILE ?? path.join(".data", "casevac-demo-db.json")),
  );
  const url = process.env.DATABASE_URL;
  if (!url) fail("DATABASE_URL is not set in .env.local.");

  const snapshot = readSnapshot(file);
  const repo = new PostgresRepository(url);
  console.log(`Importing ${path.relative(process.cwd(), file)} into ${repo.description}`);

  try {
    await repo.importSnapshot(snapshot);
  } catch (error) {
    fail(`Import failed, nothing was written: ${(error as Error).message}`);
  }

  const stored = await repo.exportSnapshot();
  const problems = [
    ...compare("person", snapshot.persons, stored.persons),
    ...compare("credential", snapshot.credentials, stored.credentials),
    ...compare("team", snapshot.teams, stored.teams),
    ...compare("mobile account", snapshot.mobileAccounts, stored.mobileAccounts),
    ...compare("passkey", snapshot.adminPasskeys, stored.adminPasskeys),
    ...compare("NFC card", snapshot.nfcCards ?? [], stored.nfcCards),
    ...compare("audit event", snapshot.auditLog, stored.auditLog),
  ];
  const wantOrder = snapshot.auditLog.map(e => e.id).join(",");
  if (wantOrder !== stored.auditLog.map(e => e.id).join(",")) problems.push("audit log: order differs");
  for (const key of Object.keys(snapshot.counters) as (keyof DatabaseSnapshot["counters"])[]) {
    if (snapshot.counters[key] !== stored.counters[key]) {
      problems.push(`counter ${key}: ${snapshot.counters[key]} in the file, ${stored.counters[key]} in the database`);
    }
  }

  console.table({
    persons: stored.persons.length,
    "QR credentials": stored.credentials.length,
    teams: stored.teams.length,
    "mobile accounts": stored.mobileAccounts.length,
    passkeys: stored.adminPasskeys.length,
    "NFC cards": stored.nfcCards.length,
    "audit events": stored.auditLog.length,
  });

  if (problems.length > 0) {
    fail(`Copied, but the check found differences:\n  - ${problems.slice(0, 20).join("\n  - ")}`);
  }
  console.log("Verified: every record in the database matches the file.");
  console.log("Next: set CASEVAC_DATA_SOURCE=backend in .env.local and restart `npm run dev`.");
}

main().catch(error => fail((error as Error).message));
