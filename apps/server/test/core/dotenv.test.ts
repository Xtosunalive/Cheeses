import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { createTempVault } from "../../../../vitest.setup.js";
import { loadDotEnv } from "../../src/boot/config.js";

/**
 * 原生 `.env` 加载（契约 06 §2.5 / ADR-051）：Node 22+ `process.loadEnvFile()`，
 * 缺文件静默忽略、已有环境变量优先（原生不覆盖）、同路径幂等；严禁 dotenv。
 */
describe("boot/loadDotEnv (native process.loadEnvFile, contract 06 §2.5)", () => {
  it("silently ignores a missing .env file (no throw, no dotenv dependency)", () => {
    const missing = path.join(os.tmpdir(), "cheeses-missing-env-考.json");
    expect(() => loadDotEnv(missing)).not.toThrow();
    expect(() => loadDotEnv(missing)).not.toThrow(); // 幂等：二次调用同样安静
  });

  it("loads KEY=VALUE pairs from an explicit temp .env into process.env", () => {
    const vault = createTempVault("cheeses-dotenv-");
    const envFile = path.join(vault.realDir, ".env");
    fs.writeFileSync(
      envFile,
      [
        "CHEESES_AI_TEST_SLOT_BASE_URL=http://127.0.0.1:9999",
        "CHEESES_AI_TEST_SLOT_MODEL=demo",
      ].join("\n"),
      "utf8",
    );

    loadDotEnv(envFile);
    expect(process.env.CHEESES_AI_TEST_SLOT_BASE_URL).toBe("http://127.0.0.1:9999");
    expect(process.env.CHEESES_AI_TEST_SLOT_MODEL).toBe("demo");
  });

  it("never overrides pre-existing environment variables (native priority)", () => {
    const vault = createTempVault("cheeses-dotenv-priority-");
    const envFile = path.join(vault.realDir, ".env");
    fs.writeFileSync(envFile, "CHEESES_DOTENV_PRIORITY_CHECK=from-file\n", "utf8");

    process.env.CHEESES_DOTENV_PRIORITY_CHECK = "from-process";
    loadDotEnv(envFile);
    expect(process.env.CHEESES_DOTENV_PRIORITY_CHECK).toBe("from-process");
  });

  it("is idempotent per path: reloading the same file does not resurrect changed vars", () => {
    const vault = createTempVault("cheeses-dotenv-idem-");
    const envFile = path.join(vault.realDir, ".env");
    fs.writeFileSync(envFile, "CHEESES_DOTENV_IDEM=first\n", "utf8");
    loadDotEnv(envFile);
    expect(process.env.CHEESES_DOTENV_IDEM).toBe("first");

    process.env.CHEESES_DOTENV_IDEM = "";
    loadDotEnv(envFile); // 幂等跳过，不重放（值保持调用方改后的状态，绝不被文件覆盖）
    expect(process.env.CHEESES_DOTENV_IDEM).toBe("");
  });
});
