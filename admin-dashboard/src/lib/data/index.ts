import path from "node:path";
import { JsonFileRepository } from "./json-file-repository";
import { PostgresRepository } from "./postgres-repository";
import type { CasevacRepository } from "./repository";

export type { CasevacRepository, RepositoryWriter } from "./repository";

let repository: CasevacRepository | null = null;

/**
 * Returns the configured repository.
 * CASEVAC_DATA_SOURCE=demo-file (default) → local JSON demo store.
 * CASEVAC_DATA_SOURCE=backend → PostgreSQL at DATABASE_URL (app role). Fails
 * loudly when DATABASE_URL is missing rather than falling back to demo data.
 */
export function getRepository(): CasevacRepository {
  if (repository) return repository;
  const source = process.env.CASEVAC_DATA_SOURCE ?? "demo-file";
  if (source === "demo-file") {
    const file =
      process.env.CASEVAC_DEMO_DATA_FILE ??
      path.join(process.cwd(), ".data", "casevac-demo-db.json");
    repository = new JsonFileRepository(file);
    return repository;
  }
  if (source === "backend") {
    const url = process.env.DATABASE_URL;
    if (!url) {
      throw new Error("CASEVAC_DATA_SOURCE=backend needs DATABASE_URL in .env.local (see .env.example).");
    }
    repository = new PostgresRepository(url);
    return repository;
  }
  throw new Error(`Unknown CASEVAC_DATA_SOURCE "${source}".`);
}

/** Test helper: inject a repository (e.g. a temp-file store). */
export function setRepositoryForTesting(repo: CasevacRepository | null): void {
  repository = repo;
}
