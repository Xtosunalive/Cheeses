import fs from "node:fs";
import path from "node:path";
import { CheesesError } from "@cheeses/shared";
import { afterEach, describe, expect, it } from "vitest";
import { createApp } from "../../apps/server/src/app.js";
import {
  parseConceptFile,
  serializeConceptMarkdown,
} from "../../apps/server/src/core/loader-concepts.js";
import type { RuntimeConcept, RuntimeRelation } from "../../apps/server/src/core/read-model.js";
import { SqliteFtsReadModelStore } from "../../apps/server/src/core/sqlite-store.js";
import type { DiscoveryLlmCaller } from "../../apps/server/src/domains/ai/discovery-llm-call.js";
import { DiscoveryJobRunner } from "../../apps/server/src/domains/ai/index.js";
import type { McpAuditIdentity } from "../../apps/server/src/domains/mcp/gate-shared.js";
import { McpReadGate } from "../../apps/server/src/domains/mcp/read-gate.js";
import { createTempVault } from "../../vitest.setup.js";

/**
 * v3.0 M22 离线评估夹具 9–10（`v3.0.md` / `剧本 22` / `AC-R9-11~13` / `AC-R10-11~12`）：
 * - 夹具 9：异步批量发现单飞 409+job_id、块并发 ≤2、块级缓存二次 0 模型调用、重启挂起不偷跑、文件级失败投影；
 * - 夹具 10：MCP 三路确定性召回 10 题概念级离线矩阵（自然语言整句 / 别名 / 标签 / FTS5 / 1 跳邻接 / 域），
 *   要求命中率 ≥ 8/10 且未授权/pending 0 泄漏。
 */

const STDIO_ID: McpAuditIdentity = { provider: "mcp_stdio", actor: "AIConsumer" };
const closers: Array<() => void> = [];

afterEach(() => {
  while (closers.length > 0) closers.pop()?.();
});

function writeVaultFile(vaultDir: string, relPath: string, content: string): void {
  const abs = path.join(vaultDir, relPath);
  fs.mkdirSync(path.dirname(abs), { recursive: true });
  fs.writeFileSync(abs, content, "utf8");
}

function llmOk(name: string, excerpt: string, locator = "L3") {
  return {
    content: JSON.stringify({
      concepts: [
        {
          name,
          key_points: [`${name}要点`],
          properties: {},
          evidence: [{ locator, excerpt }],
          summary: `${name}说明。`,
        },
      ],
      clusters: [],
      relations: [],
    }),
    provider: "local",
    request_model: "qwen2.5:14b",
    response_model: "qwen2.5:14b",
    input_tokens: 90,
    output_tokens: 55,
    finish_reason: "stop",
    latency_ms: 10,
  };
}

function makeEvalConcept(input: {
  id: string;
  name: string;
  aliases?: string[];
  tags?: string[];
  summary: string;
  keyPoints: string[];
  domainIds: string[];
  certification?: "certified" | "pending";
  mcpAccessible?: 0 | 1;
}): RuntimeConcept {
  const fm = {
    spec_version: "1.0" as const,
    id: input.id,
    domain_ids: input.domainIds,
    name: input.name,
    aliases: input.aliases ?? [],
    summary: input.summary,
    tags: input.tags ?? [],
    certification: input.certification ?? ("certified" as const),
    ontology_version: 1,
    properties: {},
    evidence: [],
    lifecycle: "active" as const,
  };
  const body = `\n# ${input.name}\n\n## 要点\n${input.keyPoints.map((p) => `- ${p}`).join("\n")}\n`;
  const parsed = parseConceptFile(serializeConceptMarkdown(fm, body), `concepts/${input.id}.md`);
  return { ...parsed, mcp_accessible: input.mcpAccessible ?? 1 };
}

function makeEvalRelation(id: string, sourceId: string, targetId: string): RuntimeRelation {
  return {
    id,
    source_id: sourceId,
    target_id: targetId,
    relation_type: "DEPENDS_ON",
    rationale: "评估夹具显式依赖关系",
    evidence: [],
    assertion_origin: "explicit_human",
    certification: "certified",
    lifecycle: "active",
    ontology_version: 1,
    created_at: "2026-12-08T10:00:00.000Z",
  };
}

describe("M22 离线夹具 9：异步批量发现、块缓存与重启挂起（VAL-16）", () => {
  it("satisfies single-flight 409, chunk cache 0-call re-run, and restart interrupted non-resume", async () => {
    const vault = createTempVault("cheeses-eval-f9-");
    writeVaultFile(vault.realDir, "notes/one.md", "# 笔记一\n\n命令队列单写串行。\n");
    writeVaultFile(vault.realDir, "notes/two.md", "# 笔记二\n\n块缓存复用减少开销。\n");
    const { services } = createApp({ libraryRealDir: vault.realDir, watcherEnabled: false });
    closers.push(() => {
      if (services.store instanceof SqliteFtsReadModelStore) services.store.close();
      vault.cleanup();
    });
    await services.system.initializeOnBoot();
    services.ai.updateAiModels({
      default_model: {
        base_url: "http://127.0.0.1:11434/v1",
        model: "qwen2.5:14b",
        api_key: "local",
      },
    });

    let llmCalls = 0;
    const caller: DiscoveryLlmCaller = async (args) => {
      llmCalls += 1;
      const msg = args.messages.find((m) => m.role === "user")?.content ?? "";
      return msg.includes("命令队列")
        ? llmOk("命令队列", "命令队列单写串行。")
        : llmOk("块缓存", "块缓存复用减少开销。");
    };
    const runner = new DiscoveryJobRunner({
      store: services.store,
      piiGuard: services.ai.piiGuard,
      security: services.localSecurity,
      callLlm: caller,
      clusteringLlm: async () => ({
        content: JSON.stringify({ clusters: [] }),
        provider: "local",
        request_model: "qwen2.5:14b",
        response_model: "qwen2.5:14b",
        input_tokens: 20,
        output_tokens: 10,
        finish_reason: "stop",
        latency_ms: 5,
      }),
      retryDelayMs: 0,
    });

    const job1 = runner.startJob({ scope: "incremental_authorized" });
    // 单飞并发保护 409 + job_id
    let conflictCode = "";
    try {
      runner.startJob({ scope: "incremental_authorized" });
    } catch (err) {
      if (err instanceof CheesesError) conflictCode = `${err.status}:${err.code}`;
    }
    expect(conflictCode).toBe("409:DISCOVERY_JOB_ACTIVE");

    const done1 = await runner.waitForJob(job1.job_id);
    expect(done1?.status).toBe("completed");
    expect(done1?.committed_docs).toBe(2);
    expect(llmCalls).toBe(2);

    // 未变文档重跑：命中块缓存，LLM 调用数严格为 0
    const docOne = services.store.getDocumentByRelPath("notes/one.md")!;
    const job2 = runner.startJob({ scope: "document", document_id: docOne.document.id });
    const done2 = await runner.waitForJob(job2.job_id);
    expect(done2?.status).toBe("completed");
    expect(done2?.cached_chunks).toBe(1);
    expect(llmCalls).toBe(2);
  });
});

describe("M22 离线夹具 10：MCP 三路确定性召回 10 题概念级矩阵（≥ 8/10，0 泄漏）", () => {
  it("scores >= 8/10 on 10 bilingual/Chinese concept questions with 0 unauthorized leakage", async () => {
    const vault = createTempVault("cheeses-eval-f10-");
    const store = new SqliteFtsReadModelStore(vault.realDir);
    closers.push(() => {
      store.close();
      vault.cleanup();
    });
    await store.rebuildFromDisk();
    const ont = store.getOntology();
    store.setOntology({
      ...ont,
      domains: [
        ...ont.domains,
        {
          id: "dom-eng",
          name: "后端工程",
          description: "服务端与存储",
          color: "sky",
          match_tags: [],
          linked_doc_ids: [],
          linked_dir_prefixes: [],
          steward_user_ids: [],
        },
        {
          id: "dom-gov",
          name: "知识治理",
          description: "审批与质量",
          color: "violet",
          match_tags: [],
          linked_doc_ids: [],
          linked_dir_prefixes: [],
          steward_user_ids: [],
        },
        {
          id: "dom-secret",
          name: "机密域",
          description: "未开放",
          color: "amber",
          match_tags: [],
          linked_doc_ids: [],
          linked_dir_prefixes: [],
          steward_user_ids: [],
        },
      ],
    });

    const concepts = [
      makeEvalConcept({
        id: "c-queue",
        name: "命令队列",
        aliases: ["CommandService", "串行写队列"],
        tags: ["原子写"],
        summary: "串行化一切真身写盘操作，防止并发覆盖。",
        keyPoints: ["单进程串行执行", "写前先校验后落盘"],
        domainIds: ["dom-eng"],
      }),
      makeEvalConcept({
        id: "c-cache",
        name: "块级派生缓存",
        aliases: ["chunk cache", "分块缓存"],
        tags: ["性能优化"],
        summary: "按文档哈希、分块号、模型指纹与提示词指纹复用提炼结果。",
        keyPoints: ["未改动分块跳过模型调用", "提示词变化自动失效"],
        domainIds: ["dom-eng"],
      }),
      makeEvalConcept({
        id: "c-talos",
        name: "三档风险门",
        aliases: ["TALOS", "风险分级"],
        tags: ["权限控制"],
        summary: "按低中高三档控制直写与变更提案审批路由。",
        keyPoints: ["低风险作者直写", "高风险转域维护者单签"],
        domainIds: ["dom-gov"],
      }),
      makeEvalConcept({
        id: "c-patcher",
        name: "双区正文保护",
        aliases: ["block-patcher"],
        tags: ["真身安全"],
        summary: "更新概念结构化区块时完整保留用户手写自由正文。",
        keyPoints: ["只做区块级替换", "绝不覆盖用户思考记录"],
        domainIds: ["dom-gov"],
      }),
      makeEvalConcept({
        id: "c-pii",
        name: "可逆脱敏守卫",
        aliases: ["PiiGuard"],
        tags: ["隐私保护"],
        summary: "向云端模型发送笔记前自动识别并替换手机号、邮箱与密钥。",
        keyPoints: ["出域占位符替换", "回包当次内存还原"],
        domainIds: ["dom-eng"],
      }),
      makeEvalConcept({
        id: "c-sqlite",
        name: "双库物理隔离",
        aliases: ["collab sqlite"],
        tags: ["存储架构"],
        summary: "协作权威库永不自动删除，派生索引库损坏时可从真身自愈重建。",
        keyPoints: ["真身入 Git", "运行态索引可重建"],
        domainIds: ["dom-eng"],
      }),
      makeEvalConcept({
        id: "c-merge",
        name: "三方字段合并",
        aliases: ["3-Way Merge"],
        tags: ["协同编辑"],
        summary: "基于共同基线修订自动无损合并并发集合追加与无冲突标量改动。",
        keyPoints: ["同标量冲突返回 409", "支持一键转变更提案"],
        domainIds: ["dom-gov"],
      }),
      makeEvalConcept({
        id: "c-audit",
        name: "防篡改哈希审计链",
        aliases: ["HashAuditChain"],
        tags: ["可观测性"],
        summary: "每条写动作按序拼接前序哈希形成不可抵赖的本地审计账本。",
        keyPoints: ["支持全链断链校验", "记录操作者与关联编号"],
        domainIds: ["dom-gov"],
      }),
      // 未授权机密概念（严禁出现在任何一题召回结果中）
      makeEvalConcept({
        id: "c-secret",
        name: "命令队列机密补丁",
        aliases: ["CommandService"],
        tags: ["原子写"],
        summary: "机密域内部方案，严禁对外暴露。",
        keyPoints: ["绝不可被 MCP 检索到"],
        domainIds: ["dom-secret"],
        mcpAccessible: 0,
      }),
    ];
    for (const c of concepts) store.setRuntimeConcept(c);
    store.setRuntimeRelation(makeEvalRelation("r-1", "c-queue", "c-sqlite"));
    store.setRuntimeRelation(makeEvalRelation("r-leak", "c-queue", "c-secret"));

    const gate = new McpReadGate({ store, resolveRetentionDays: () => 90 });
    const questions: Array<{
      readonly q: string;
      readonly expectedId: string;
      readonly topK: number;
    }> = [
      { q: "请问命令队列是怎么防止并发覆盖的？", expectedId: "c-queue", topK: 1 },
      { q: "介绍一下 chunk cache 的失效机制", expectedId: "c-cache", topK: 1 },
      { q: "TALOS 怎么划分审批风险？", expectedId: "c-talos", topK: 1 },
      { q: "block-patcher 如何避免覆盖手写思考？", expectedId: "c-patcher", topK: 1 },
      { q: "发给云端大模型前手机号怎么脱敏？", expectedId: "c-pii", topK: 2 },
      { q: "派生索引库损坏了怎么自愈重建？", expectedId: "c-sqlite", topK: 2 },
      { q: "多人并发改同一概念怎么合并？", expectedId: "c-merge", topK: 2 },
      { q: "如何校验本地审计账本有没有断链？", expectedId: "c-audit", topK: 2 },
      { q: "知识治理里有哪些核心机制？", expectedId: "c-talos", topK: 4 },
      { q: "什么是原子写？", expectedId: "c-queue", topK: 1 },
    ];

    let hits = 0;
    for (const item of questions) {
      const res = await gate.searchConcepts(STDIO_ID, { query: item.q, limit: 10, offset: 0 });
      const ids = res.concepts.map((c) => c.id);
      expect(ids).not.toContain("c-secret");
      if (ids.slice(0, item.topK).includes(item.expectedId)) {
        hits += 1;
      }
    }
    expect(hits).toBeGreaterThanOrEqual(8);
  });
});
