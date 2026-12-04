import { describe, expect, it } from "vitest";
import { LOG_REDACTED_PLACEHOLDER, createCheesesLogger } from "../../src/core/logger.js";

/**
 * pino redact 出口脱敏（ADR-051）：任何可能携带密钥的键在日志出口一律 `[Redacted]`；
 * `CHEESES_LOG_LEVEL` 可调级别。测试用内存流捕获输出，不落盘。
 */

interface CapturedLine {
  readonly raw: string;
}

function captureLog(): { lines: CapturedLine[]; write(chunk: unknown): void } {
  const lines: CapturedLine[] = [];
  return {
    lines,
    write(chunk: unknown) {
      lines.push({ raw: String(chunk) });
    },
  };
}

describe("core/logger (pino redact, ADR-051)", () => {
  it("redacts top-level and nested secret-bearing keys in every log outlet", () => {
    const sink = captureLog();
    const log = createCheesesLogger({ write: sink.write } as never, "info");
    log.info({
      apiKey: "sk-super-secret",
      api_key: "plain-secret",
      authorization: "Bearer abc",
      nested: {
        bearerToken: "tok-123",
        mcp_bearer_token: "aabbcc",
      },
      deep: { deeper: { password: "p@ss" } },
      safeField: "可见内容",
    });

    const raw = sink.lines.map((l) => l.raw).join("\n");
    expect(raw).not.toContain("sk-super-secret");
    expect(raw).not.toContain("plain-secret");
    expect(raw).not.toContain("Bearer abc");
    expect(raw).not.toContain("tok-123");
    expect(raw).not.toContain("aabbcc");
    expect(raw).not.toContain("p@ss");
    expect(raw).toContain(LOG_REDACTED_PLACEHOLDER);
    expect(raw).toContain("可见内容");
  });

  it("redacts secrets inside array elements and never leaks request bodies", () => {
    const sink = captureLog();
    const log = createCheesesLogger({ write: sink.write } as never, "info");
    log.info({
      slots: [{ task: "wiki", token: "leaky-token" }],
      model: "demo-model",
    });
    const raw = sink.lines.map((l) => l.raw).join("\n");
    expect(raw).not.toContain("leaky-token");
    expect(raw).toContain("demo-model");
  });

  it("keeps non-sensitive ai config visible (env var NAME is not a secret)", () => {
    const sink = captureLog();
    const log = createCheesesLogger({ write: sink.write } as never, "info");
    log.info({ api_key_var: "OPENAI_API_KEY", base_url: "http://127.0.0.1:11434" });
    const raw = sink.lines.map((l) => l.raw).join("\n");
    expect(raw).toContain("OPENAI_API_KEY");
    expect(raw).toContain("http://127.0.0.1:11434");
  });

  it("keeps messages intact while censoring secret values in interpolation objects", () => {
    const sink = captureLog();
    const log = createCheesesLogger({ write: sink.write } as never, "info");
    log.info({ apiKey: "value-must-not-appear" }, "连通测试完成");
    const raw = sink.lines.map((l) => l.raw).join("\n");
    expect(raw).toContain("连通测试完成");
    expect(raw).not.toContain("value-must-not-appear");
  });
});
