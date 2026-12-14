import { defineConfig } from "vitest/config";

/*
 * The integration tests (test/integration/), run by `npm run test:integration` against the built
 * package and the PostgreSQL database at DATABASE_URL. They share one database, so one file runs
 * at a time.
 */
export default defineConfig({
  test: {
    include: ["test/integration/**/*.test.ts"],
    fileParallelism: false,
    testTimeout: 20_000,
  },
});
