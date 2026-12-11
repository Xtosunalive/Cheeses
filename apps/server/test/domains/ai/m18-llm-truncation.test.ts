import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { LOCAL_OWNER_AUTH_CONTEXT } from "@cheeses/shared";
import { afterEach, describe, expect, it } from "vitest";
import { closeSqliteHandlesInDir } from "../../../../../vitest.setup.js";
import { createApp } from "../../../src/app.js";
import type { DiscoveryLlmCaller } from "../../../src/domains/ai/discovery-pipeline.js";
import { DiscoveryPipeline } from "../../../src/domains/ai/discovery-pipeline.js";
import {
  computeDiscoveryModelFingerprint,
  encodeTruncatedWatermark,
} from "../../../src/domains/ai/watermark.js";

/**
 * M18 / ADR-093 截断处置编排链路测试（剧本 21 ① / AC-R18-02）：
 * - 首轮 `finish_reason=length` 截断 → 缩量拆半重试成功（两子块全量过硬门合并采纳）；
 * - 连续 2 次截断（拆半后仍截断）→ 诚实判块失败、**不推进文档完成水位**、记第 4 种
 *   水位态 `truncated:<model_fingerprint>:<content_hash>` 防重复白烧 Token；
 * - 截断保留文档重跑（同模型）0 出网跳过；换模型（指纹变化）自动回流重扫；
 * - 完全健康的运行显式产出 `incomplete_batches: 0`。
 * 全部 os.tmpdir() 隔离、零真实网络（LLM 全替身）。
 */

const tmpDirs: string[] = [];
const envPatches: Array<[string, string | undefined]> = [];

function setEnv(key: string, value: string): void {
  envPatches.push([key, process.env[key]]);
  process.env[key] = value;
}

afterEach(() => {
  for (const [key, value] of envPatches.splice(0).reverse()) {
    if (value === undefined) {
      delete process.env[key];
    } else {
      process.env[key] = value;
    }
  }
  for (const dir of tmpDirs.splice(0)) {
    closeSqliteHandlesInDir(dir);
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

const JWT_NOTE = [
  "---",
  "title: JWT 笔记",
  "tags:",
  "  - 架构",
  "---",
  "# JWT 学习笔记",
  "",
  "JWT 是 JSON Web Token 的缩写。",
  "JWT 依赖签名密钥进行防篡改。",
  "",
  "相关概念包括令牌刷新机制。",
].join("\n");

function makeStubResult(content: string, finishReason: string) {
  return {
    content,
    provider: "api.example.com",
    request_model: "mock-model",
    response_model: "mock-model",
    input_tokens: 10,
    output_tokens: 10,
    finish_reason: finishReason,
    latency_ms: 1,
  };
}

interface RecordedCall {
  readonly messages: ReadonlyArray<{ role: string; content: string }>;
  readonly finishReason: string;
}

function makeScriptedLlm(
  script: (
    callIndex: number,
    messages: ReadonlyArray<{ role: string; content: string }>,
  ) => {
    readonly content: string;
    readonly finishReason: string;
  },
): { caller: DiscoveryLlmCaller; calls: RecordedCall[] } {
  const calls: RecordedCall[] = [];
  const caller: DiscoveryLlmCaller = async (options) => {
    const outcome = script(calls.length + 1, options.messages);
    calls.push({ messages: options.messages, finishReason: outcome.finishReason });
    return makeStubResult(outcome.content, outcome.finishReason);
  };
  return { caller, calls };
}

function isDiscoveryCall(call: RecordedCall): boolean {
  return !call.messages.some((m) => m.content.includes("【跨篇同义归并候选清单】"));
}

const VALID_DISCOVERY_JSON = JSON.stringify({
  concepts: [
    {
      name: "令牌刷新机制",
      key_points: ["过期前换新令牌"],
      properties: {},
      evidence: [{ locator: "L11", excerpt: "相关概念包括令牌刷新机制。" }],
      summary: "保持会话连续的令牌更新机制。",
    },
  ],
  relations: [],
  clusters: [],
});

async function seedAuthorizedWorld() {
  const vaultDir = fs.mkdtempSync(path.join(os.tmpdir(), "cheeses-m18-trunc-"));
  tmpDirs.push(vaultDir);
  fs.mkdirSync(path.join(vaultDir, "notes"), { recursive: true });
  fs.writeFileSync(path.join(vaultDir, "notes/jwt.md"), `${JWT_NOTE}\n`, "utf8");
  const { services } = createApp({ libraryRealDir: vaultDir, watcherEnabled: false });
  await services.documents.scanLibrary();
  await services.domains.createDomain(
    {
      name: "工程笔记",
      color: "sky",
      match_tags: ["架构"],
      linked_doc_ids: [],
      linked_dir_prefixes: [],
      linked_concept_ids: [],
    },
    LOCAL_OWNER_AUTH_CONTEXT,
  );
  await services.accessPolicy.updateAccessPolicy(
    { ai_processing: { allowed_dir_prefixes: ["notes"] } },
    LOCAL_OWNER_AUTH_CONTEXT,
  );
  const doc = services.documents
    .documentsTree()
    .items.find((d: { relative_path: string }) => d.relative_path === "notes/jwt.md");
  return { services, docId: doc!.id, vaultDir };
}

function buildPipeline(
  services: ReturnType<typeof createApp>["services"],
  caller: DiscoveryLlmCaller,
): DiscoveryPipeline {
  return new DiscoveryPipeline({
    store: services.store,
    piiGuard: services.ai.piiGuard,
    callLlm: caller,
  });
}

describe("M18 截断处置编排（剧本 21 ①）", () => {
  it("首轮截断 → 缩量拆半重试成功；incomplete_batches 显式 0；健康运行同款显式 0", async () => {
    const { services, docId } = await seedAuthorizedWorld();
    setEnv("CHEESES_AI_DISCOVERY_BASE_URL", "https://api.example.com/v1");
    setEnv("CHEESES_AI_DISCOVERY_MODEL", "mock-model");
    setEnv("CHEESES_AI_DISCOVERY_API_KEY_VAR", "CHEESES_TEST_FAKE_KEY");
    setEnv("CHEESES_TEST_FAKE_KEY", "k");

    // 调用 1：整块截断（残文不合法）；调用 2/3：两个拆半子块均完整合法
    const { caller, calls } = makeScriptedLlm((index) => {
      if (index === 1) {
        return { content: '{"concepts":[{"name":"未完', finishReason: "length" };
      }
      return { content: VALID_DISCOVERY_JSON, finishReason: "stop" };
    });
    const pipeline = buildPipeline(services, caller);
    const result = await pipeline.runDiscovery({
      scope: "document",
      document_id: docId,
      force: true,
    });

    expect(result.status).toBe("completed");
    expect(result.pending_concepts_added).toBe(1);
    // 恢复成功不计入 incomplete_batches（0 也显式产出）
    expect(result.incomplete_batches).toBe(0);
    const discoveryCalls = calls.filter(isDiscoveryCall);
    expect(discoveryCalls.length).toBe(3); // 首发整块 + 拆半两子块
    expect(discoveryCalls[0]!.finishReason).toBe("length");
    // 缩量子块以围栏重新发出（子块行号仍为原文绝对行号语义）
    expect(discoveryCalls[1]!.messages.some((m) => m.content.includes("缩量重试子块"))).toBe(true);
    // 完成水位正常推进（ recovered 不影响完成态）
    expect(services.store.getLatestCompletedRun("discovery")?.doc_hashes[docId]).toBeDefined();
  });

  it("连续 2 次截断 → 诚实判块失败 + truncated 水位 + 完成水位不推进 + 防重复白烧（同模型 0 出网跳过、换模型回流）", async () => {
    const { services, docId, vaultDir } = await seedAuthorizedWorld();
    setEnv("CHEESES_AI_DISCOVERY_BASE_URL", "https://api.example.com/v1");
    setEnv("CHEESES_AI_DISCOVERY_MODEL", "mock-model");
    setEnv("CHEESES_AI_DISCOVERY_API_KEY_VAR", "CHEESES_TEST_FAKE_KEY");
    setEnv("CHEESES_TEST_FAKE_KEY", "k");

    // 全部调用都截断（首发 + 拆半两子块全部 finish_reason=length）
    const { caller, calls } = makeScriptedLlm(() => ({
      content: '{"concepts":[{"name":"永远写不完的候选名',
      finishReason: "length",
    }));
    const pipeline = buildPipeline(services, caller);
    const failed = await pipeline.runDiscovery({
      scope: "document",
      document_id: docId,
      force: true,
    });

    expect(failed.status).toBe("failed");
    expect(failed.pending_concepts_added).toBe(0);
    expect(failed.incomplete_batches).toBeGreaterThanOrEqual(1);
    const discoveryCalls = calls.filter(isDiscoveryCall);
    // 首发整块 + 缩量首子块；首子块仍截断即诚实终止（不再发第二子块、绝不回喂残文）
    expect(discoveryCalls.length).toBe(2);
    expect(discoveryCalls.every((c) => c.finishReason === "length")).toBe(true);

    // 第 4 种水位态：truncated:<model_fingerprint>:<content_hash>；完成水位未推进
    const slot = { base_url: "https://api.example.com/v1", model: "mock-model" };
    const fingerprint = computeDiscoveryModelFingerprint(slot);
    const doc = services.store.getDocumentById(docId)!;
    const expectedWatermark = encodeTruncatedWatermark(fingerprint, doc.document.content_hash);
    const hashes = services.store.getLatestAiRun()?.doc_hashes ?? {};
    expect(hashes[docId]).toBe(expectedWatermark);
    expect(hashes[docId]).not.toBe(doc.document.content_hash);
    // 审计可见（补齐/截断处置落 ai_audit_logs，不静默）
    const auditText = JSON.stringify(services.store.listRecentAuditLogs(50));
    expect(auditText).toContain("截断");

    // 防重复白烧：同模型重跑 → 该文档不再是候选 → 0 出网直接完成
    const secondRun = buildPipeline(services, caller);
    const latest = services.store.getLatestAiRun();
    expect(latest?.status).toBe("failed");
    expect(latest?.doc_hashes[docId]).toBe(expectedWatermark);
    const skipped = await secondRun.runDiscovery({ scope: "document", document_id: docId });
    expect(skipped.status).toBe("completed");
    expect(calls.filter(isDiscoveryCall).length).toBe(2); // 未新增任何出网调用（防重复白烧）
    expect(skipped.status).toBe("completed");

    // 换模型（指纹变化）→ 自动回流待扫描，允许重试
    setEnv("CHEESES_AI_DISCOVERY_MODEL", "mock-model-v2");
    const { caller: callerV2 } = makeScriptedLlm(() => ({
      content: VALID_DISCOVERY_JSON,
      finishReason: "stop",
    }));
    const pipelineV2 = buildPipeline(services, callerV2);
    const retried = await pipelineV2.runDiscovery({ scope: "document", document_id: docId });
    expect(retried.status).toBe("completed");
    expect(retried.pending_concepts_added).toBe(1);
    expect(services.store.getLatestAiRun()?.doc_hashes[docId]).toBe(doc.document.content_hash);
    expect(vaultDir).toBeDefined();
  });
});
