import { describe, expect, it, vi } from "vitest";
import { callDiscoveryChunk } from "../../../src/domains/ai/discovery-llm-call.js";
import type { ChunkCallUnit } from "../../../src/domains/ai/discovery-run-types.js";

/**
 * v3.7 W5 返修 P0 判别回归（负责人第 5 项）：携带历史补料的块在每次实际调用前、
 * 返回后、采纳前逐次重核；复核失效即终止本段（history_blocked）——
 * - 回喂重试（模型首答格式错误）不再发起第二次请求（旧材料+旧回答零出站）；
 * - 缩量重试（截断）任一半前复核失效即终止（第二半零请求）；
 * - 无重核器时携带补料的单元一律零发送（fail-closed）；
 * - 每次复核都拿到重新脱敏的最新出站块（首答与重试之间策略改遮蔽即时生效）。
 */

function makeUnit(): ChunkCallUnit {
  return {
    documentId: "doc-1",
    chunk: {
      start_line: 1,
      end_line: 2,
      fed_text: "FENCE\nL1|正文甲\nL2|正文乙",
      verify_text: "正文甲\n正文乙",
    },
    groundingReferenceBlock: "",
    restoreMap: [],
    historyReferenceBlock: "H1 历史原句（旧出站块）",
    historySupplement: {
      evidenceId: "ev-9",
      shortId: "H1",
      startLine: 9,
      endLine: 9,
      referenceBlock: "H1 历史原句（旧出站块）",
    },
  };
}

const baseCtx = {
  slot: {
    base_url: "http://127.0.0.1:9/v1",
    model: "sim-m",
    task: "discovery" as const,
    api_key_var: "",
    api_key_configured: true,
    enabled: true,
  },
  apiKey: "",
  relationTypeLines: [],
  preferencePrefix: "",
};

function makeDeps(
  responder: (messages: ReadonlyArray<{ content: string }>) => {
    content: string;
    finish_reason: string;
  },
) {
  const requests: string[] = [];
  const callLlm = vi.fn(
    async (args: { messages: ReadonlyArray<{ role: string; content: string }> }) => {
      requests.push(args.messages.map((m) => m.content).join("\n"));
      return {
        ...responder(args.messages),
        provider: "t",
        request_model: "m",
        response_model: "m",
        input_tokens: 0,
        output_tokens: 0,
        duration_ms: 0,
        latency_ms: 0,
      } as never;
    },
  );
  const auditor = {
    appendLlmAudit: vi.fn(),
    appendLlmAuditWithResult: vi.fn(),
    appendPiiAudit: vi.fn(),
    appendConsentAudit: vi.fn(),
    setRetentionResolver: vi.fn(),
  };
  return { requests, callLlm, deps: { callLlm, auditor: auditor as never } };
}

describe("携带补料的调用逐次重核（返修 P0）", () => {
  it("首答格式错误后复核失效：回喂重试零请求，本段终止", async () => {
    const { requests, deps } = makeDeps(() => ({
      content: '{"concepts": "not-an-array"}',
      finish_reason: "stop",
    }));
    const freshBlocks: string[] = [];
    const result = await callDiscoveryChunk(
      makeUnit(),
      {
        ...baseCtx,
        historyRecheck: async (supplement) => {
          // 首次请求出站后（许可被撤销）即失效：返回后复核即终止。
          if (requests.length >= 1) return null;
          const fresh = {
            ...supplement,
            referenceBlock: `H1 历史原句（第 ${freshBlocks.length + 1} 次出站）`,
          };
          freshBlocks.push(fresh.referenceBlock);
          return fresh;
        },
      },
      deps,
    );
    expect(result.status).toBe("history_blocked");
    expect(result.output).toBeNull();
    // 只有首次请求出站（首答与重试之间撤权）——回喂重试零请求、旧回答零外流。
    expect(requests.length).toBe(1);
    // 首次请求携带的是「第 1 次出站」最新脱敏块，而非计划期旧块。
    expect(requests[0]).toContain("第 1 次出站");
    expect(requests[0]).not.toContain("旧出站块");
  });

  it("截断缩量重试：第一半后复核失效，第二半零请求", async () => {
    const { requests, deps } = makeDeps((messages) => {
      const isHalf = messages.some((m) => m.content.includes("缩量重试子块"));
      if (!isHalf) {
        // 首答持续截断（未闭合 + finish=length）→ 进入缩量重试。
        return {
          content:
            '{"concepts":[{"name":"n","key_points":["k"],"properties":{},"evidence":[{"locator":"L1","excerpt":"正"}],"summary":"s"',
          finish_reason: "length",
        };
      }
      return { content: '{"concepts":[],"relations":[],"clusters":[]}', finish_reason: "stop" };
    });
    let calls = 0;
    const result = await callDiscoveryChunk(
      makeUnit(),
      {
        ...baseCtx,
        historyRecheck: async () => {
          calls += 1;
          // ① 首次前 ② 返回后 ③ 第一半前 均通过；④ 第二半前失效。
          return calls >= 4 ? null : (makeUnit().historySupplement ?? null);
        },
      },
      deps,
    );
    expect(result.status).toBe("history_blocked");
    // 首次 + 第一半 = 2 次请求；第二半前复核失效 → 零请求终止。
    expect(requests.length).toBe(2);
    expect(requests[1]).toContain("H1 历史原句");
  });

  it("无重核器：携带补料的单元零发送（fail-closed）；无补料单元零影响", async () => {
    const { requests, deps } = makeDeps(() => ({
      content: '{"concepts":[],"relations":[],"clusters":[]}',
      finish_reason: "stop",
    }));
    const blocked = await callDiscoveryChunk(makeUnit(), { ...baseCtx }, deps);
    expect(blocked.status).toBe("history_blocked");
    expect(requests.length).toBe(0);
    const plain = { ...makeUnit(), historyReferenceBlock: undefined, historySupplement: undefined };
    const ok = await callDiscoveryChunk(plain, { ...baseCtx }, deps);
    expect(ok.status).toBe("ok");
    expect(requests.length).toBe(1);
    expect(requests[0]).not.toContain("H1 历史原句");
  });

  it("回喂重试后的采纳同样过确定性核验：摘录合法但摘要只在历史段 → 输出空概念", async () => {
    // 首答 Schema 不合（缺 summary）触发回喂重试；重试输出摘录合法（逐字当前行）但
    // 摘要只存在于历史段——采纳前确定性核验必须丢弃，产出空概念数组。
    let call = 0;
    const { requests, deps } = makeDeps(() => {
      call += 1;
      if (call === 1) {
        return {
          content:
            '{"concepts":[{"name":"正文甲","key_points":["正文甲"],"properties":{},"evidence":[{"locator":"L1","excerpt":"正文甲"}]}],"relations":[],"clusters":[]}',
          finish_reason: "stop",
        };
      }
      return {
        content:
          '{"concepts":[{"name":"正文甲","key_points":["正文甲"],"properties":{},"evidence":[{"locator":"L1","excerpt":"正文甲"}],"summary":"历史原句里的试验事实"}],"relations":[],"clusters":[]}',
        finish_reason: "stop",
      };
    });
    const result = await callDiscoveryChunk(
      makeUnit(),
      { ...baseCtx, historyRecheck: async (s) => s },
      deps,
    );
    expect(result.status).toBe("ok");
    expect(result.output?.concepts).toEqual([]);
    expect(requests.length).toBe(2);
    // 结构错误不经核验吞掉：首答 Schema 不合确实触发了回喂重试。
    expect(requests.length).toBe(2);
    const firstRequest = requests[0] ?? "";
    const retryRequest = requests[1] ?? "";
    expect(retryRequest.length).toBeGreaterThan(firstRequest.length);
  });
});
