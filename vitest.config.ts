import { fileURLToPath } from "node:url";

import { defineConfig } from "vitest/config";

const src = fileURLToPath(new URL("src/", import.meta.url));

export default defineConfig({
  resolve: {
    // Package.json maps #src/* to the build in dist/; the tests run the TypeScript sources.
    alias: [{ find: /^#src\/(?<path>.*)\.js$/u, replacement: `${src}$1.ts` }],
  },
  test: {
    include: ["src/**/*.test.ts"],
    restoreMocks: true,
    coverage: {
      provider: "v8",
      include: ["src/**/*.ts"],
      exclude: ["src/**/*.test.ts"],
      reporter: ["text", "json-summary"],
      // A run below these fails. Raise them as coverage grows; never lower them to merge.
      thresholds: { statements: 95, branches: 90, functions: 95, lines: 95 },
    },
  },
});
