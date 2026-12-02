import path from "node:path";
import { defineConfig } from "vitest/config";

export default defineConfig({
  resolve: {
    alias: {
      "@cheeses/shared": path.resolve(import.meta.dirname, "packages/shared/src/index.ts"),
    },
  },
  test: {
    environment: "node",
    setupFiles: ["./vitest.setup.ts"],
    include: ["packages/shared/test/**/*.test.ts", "apps/server/test/**/*.test.ts"],
    exclude: ["node_modules", "dist", "tests/e2e/**"],
    clearMocks: true,
    restoreMocks: true,
  },
});
