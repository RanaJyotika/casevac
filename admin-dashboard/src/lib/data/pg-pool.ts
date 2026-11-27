/**
 * Shared PostgreSQL connection pools: one per connection string, kept across
 * dev-server reloads. Used by the admin repository and the sync store.
 */
import pg from "pg";

const pools: Map<string, pg.Pool> = ((globalThis as { __casevacPgPools?: Map<string, pg.Pool> }).__casevacPgPools ??=
  new Map());

export function poolFor(connectionString: string): pg.Pool {
  let pool = pools.get(connectionString);
  if (!pool) {
    pool = new pg.Pool({ connectionString, max: 10, allowExitOnIdle: true, application_name: "casevac-dashboard" });
    // An idle connection dropped by the server must not crash the process.
    pool.on("error", () => {});
    pools.set(connectionString, pool);
  }
  return pool;
}

/** "PostgreSQL database "x" on host:port" — never includes credentials. */
export function describeTarget(connectionString: string): string {
  try {
    const url = new URL(connectionString);
    const database = decodeURIComponent(url.pathname.replace(/^\//, ""));
    return `PostgreSQL database "${database}" on ${url.hostname}:${url.port || "5432"}`;
  } catch {
    return "PostgreSQL database";
  }
}
