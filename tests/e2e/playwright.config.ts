import { defineConfig } from "@playwright/test";

export default defineConfig({
  testDir: ".",
  testMatch: "**/*.spec.ts",
  fullyParallel: false,
  workers: 1,
  retries: 0,
  timeout: 60_000,
  expect: {
    timeout: 10_000,
  },
  reporter: [["list"]],
  outputDir: "../../test-results",
  use: {
    headless: true,
    viewport: { width: 1440, height: 900 },
    // macOS 多 context 下 retain-on-failure 偶发 trace 残留文件竞争导致 ENOENT（M18 终验实证），
    // 默认收口为 off 根治；人工调试需 trace 时设 CHEESES_PW_TRACE=on 临时切回 retain-on-failure。
    trace: process.env.CHEESES_PW_TRACE === "on" ? "retain-on-failure" : "off",
    screenshot: "only-on-failure",
  },
});
