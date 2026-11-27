import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

/**
 * `npm run test:pg` — the same tests as vitest.config.mts, against PostgreSQL
 * (see tests/helpers/test-repository.ts). Files run one at a time because
 * they share one test database.
 */
export default defineConfig({
  resolve: {
    alias: { "@": fileURLToPath(new URL("./src", import.meta.url)) },
  },
  test: {
    environment: "node",
    include: ["tests/**/*.test.ts"],
    env: { CASEVAC_TEST_BACKEND: "postgres" },
    fileParallelism: false,
  },
});
