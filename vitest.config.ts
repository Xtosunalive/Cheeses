import path from "node:path";
import { defineConfig } from "vitest/config";

export default defineConfig({
  esbuild: {
    jsx: "automatic",
  },
  resolve: {
    alias: {
      "@cheeses/shared": path.resolve(import.meta.dirname, "packages/shared/src/index.ts"),
      "@": path.resolve(import.meta.dirname, "apps/web/src"),
    },
  },
  test: {
    environment: "node",
    testTimeout: 15_000,
    setupFiles: ["./vitest.setup.ts"],
    include: [
      "packages/shared/test/**/*.test.ts",
      "apps/server/test/**/*.test.ts",
      "apps/web/test/**/*.test.{ts,tsx}",
      "tests/eval/**/*.test.ts",
    ],
    exclude: ["node_modules", "dist", "tests/e2e/**"],
    clearMocks: true,
    restoreMocks: true,
  },
});
