import fs from "node:fs";
import path from "node:path";
import {
  type Concept,
  MCP_CONTENT_TRUST_UNTRUSTED,
  MCP_SOURCE_TYPE_USER_NOTE,
  MCP_TOOL_NOT_FOUND_MESSAGE,
} from "@cheeses/shared";
import { describe, expect, it } from "vitest";
import { createTempVault } from "../../../../../vitest.setup.js";
import { runWithCorrelationContext } from "../../../src/core/correlation-context.js";
import { parseConceptFile, serializeConceptMarkdown } from "../../../src/core/loader-concepts.js";
import type { RuntimeConcept, RuntimeDocument } from "../../../src/core/read-model.js";
import { SqliteFtsReadModelStore } from "../../../src/core/sqlite-store.js";
import { McpAnswerabilityService } from "../../../src/domains/mcp/answerability.js";
import {
  type McpAuditIdentity,
  McpAuditWriter,
  passesReadGate,
} from "../../../src/domains/mcp/gate-shared.js";
import { McpMemoryGate } from "../../../src/domains/mcp/memory-gate.js";
import { McpPassageGate } from "../../../src/domains/mcp/passage-gate.js";
import { McpReadGate } from "../../../src/domains/mcp/read-gate.js";

/**
 * MCP 读侧门禁镜像单测（契约 06 §5.4 / R10 / AC-R10-02~04 / EC-15）：
 * v1.3 `mcp_accessible` 门禁列（core/policy 唯一投影）先滤再计数、NOT_FOUND 四态同形、借边隐藏、drifted 警示、realpath 沙箱、
 * 审计落库（含 blocked）与确定性三态可答性（≤200ms / 0 Token / 同问同果）。
 * 全部数据驻留 os.tmpdir() 一次性镜像（绝不触碰真实笔记库），零端口。
 */

const STDIO_IDENTITY: McpAuditIdentity = { provider: "mcp_stdio", actor: "AIConsumer" };

function makeVault() {
  const { realDir, cleanup } = createTempVault("cheeses-mcp-gate-");
  const store = new SqliteFtsReadModelStore(realDir);
  const gate = new McpReadGate({
    store,
    resolveRetentionDays: () => 90,
  });
  const auditWriter = new McpAuditWriter(store, () => 90);
  const answerability = new McpAnswerabilityService({ gate, auditWriter });
  return { realDir, cleanup, store, gate, answerability };
}

function makeRuntimeDocument(
  id: string,
  relativePath: string,
  markdown: string,
  status: "synced" | "drifted" = "synced",
  options?: { readonly aiBatchAllowed?: 0 | 1; readonly excludedByBlacklist?: boolean },
): RuntimeDocument {
  const now = new Date().toISOString();
  return {
    document: {
      id,
      relative_path: relativePath,
      title: path.basename(relativePath, ".md"),
      content_hash: `sha256:${id}`,
      acknowledged_hash: `sha256:${id}`,
      status,
      source_root: "default",
      mount_status: "mounted",
      excluded_by_blacklist: options?.excludedByBlacklist ?? false,
      ingested_at: now,
      acknowledged_at: now,
    },
    content_markdown: markdown,
    wikilinks: [],
    ai_batch_allowed: options?.aiBatchAllowed ?? 1,
  };
}

/** 以真实序列化→解析链路构造 RuntimeConcept（format_status=valid），可覆写门禁投影字段。 */
function makeRuntimeConcept(input: {
  id: string;
  name: string;
  aliases?: string[];
  tags?: string[];
  domainIds?: string[];
  certification?: "certified" | "pending";
  evidence?: Concept["evidence"];
  mcpAccessible?: 0 | 1;
  lifecycle?: "active" | "retired";
}): RuntimeConcept {
  const frontmatter = {
    spec_version: "1.0" as const,
    id: input.id,
    domain_ids: input.domainIds ?? ["d0000001-0000-4000-8000-000000000001"],
    name: input.name,
    aliases: input.aliases ?? [],
    summary: `${input.name}简介（镜像单测种子）。`,
    tags: input.tags ?? [],
    certification: input.certification ?? ("certified" as const),
    ontology_version: 1,
    properties: {},
    evidence: input.evidence ?? [],
    lifecycle: input.lifecycle ?? ("active" as const),
  };
  const body = `\n# ${input.name}\n\n## 要点\n- ${input.name}要点\n`;
  const parsed = parseConceptFile(
    serializeConceptMarkdown(frontmatter, body),
    `concepts/${input.id}.md`,
  );
  return { ...parsed, mcp_accessible: input.mcpAccessible ?? 1 };
}

/** 种一整套覆盖谓词各失败维度的概念群 + 证据文档。 */
async function seedStandardVault() {
  const ctx = makeVault();
  await ctx.store.rebuildFromDisk();
  fs.mkdirSync(path.join(ctx.realDir, "notes"), { recursive: true });
  fs.writeFileSync(
    path.join(ctx.realDir, "notes/doc-1.md"),
    "第一行\n开放概念正文第二行\n",
    "utf8",
  );
  fs.writeFileSync(
    path.join(ctx.realDir, "notes/doc-2.md"),
    "漂移文档第一行\n漂移文档正文第二行\n",
    "utf8",
  );
  const evidenceOk = [
    {
      document_id: "doc-1",
      relative_path: "notes/doc-1.md",
      content_hash: "sha256:doc-1",
      locator: "L2",
      excerpt: "开放概念正文第二行",
    },
    {
      document_id: "doc-2",
      relative_path: "notes/doc-2.md",
      content_hash: "sha256:doc-2",
      locator: "L2",
      excerpt: "漂移文档正文第二行",
    },
  ];
  ctx.store.setRuntimeDocument(
    makeRuntimeDocument("doc-1", "notes/doc-1.md", "第一行\n开放概念正文第二行\n"),
  );
  ctx.store.setRuntimeDocument(
    makeRuntimeDocument(
      "doc-2",
      "notes/doc-2.md",
      "漂移文档第一行\n漂移文档正文第二行\n",
      "drifted",
    ),
  );
  ctx.store.setRuntimeConcept(
    makeRuntimeConcept({
      id: "c-ok",
      name: "开放概念",
      aliases: ["OpenConcept"],
      tags: ["标签A"],
      evidence: evidenceOk,
    }),
  );
  ctx.store.setRuntimeConcept(makeRuntimeConcept({ id: "c-ok-2", name: "开放概念二" }));
  ctx.store.setRuntimeConcept(
    makeRuntimeConcept({ id: "c-private", name: "私有概念", mcpAccessible: 0 }),
  );
  ctx.store.setRuntimeConcept(
    makeRuntimeConcept({ id: "c-pending", name: "待确认概念", certification: "pending" }),
  );
  ctx.store.setRuntimeConcept(
    makeRuntimeConcept({ id: "c-retired", name: "停用概念", lifecycle: "retired" }),
  );
  // 真实无效概念：缺 frontmatter 的概念页（解析链路产生 format_status=invalid）
  const invalidParsed = parseConceptFile(
    "# 无结构概念\n没有 frontmatter。\n",
    "concepts/c-invalid.md",
  );
  ctx.store.setRuntimeConcept({ ...invalidParsed, mcp_accessible: 1 });
  ctx.store.setRuntimeRelation({
    id: "rel-ok",
    source_id: "c-ok",
    target_id: "c-ok-2",
    relation_type: "RELATED_TO",
    rationale: "授权对端显式边",
    evidence: [],
    assertion_origin: "explicit_human",
    certification: "certified",
    lifecycle: "active",
    ontology_version: 2,
    created_at: new Date().toISOString(),
  });
  ctx.store.setRuntimeRelation({
    id: "rel-private",
    source_id: "c-ok",
    target_id: "c-private",
    relation_type: "RELATED_TO",
    rationale: "对端未授权边（应整条隐藏）",
    evidence: [],
    assertion_origin: "explicit_human",
    certification: "certified",
    lifecycle: "active",
    ontology_version: 2,
    created_at: new Date().toISOString(),
  });
  return { ...ctx, invalidConceptId: invalidParsed.concept.id };
}

describe("MCP 读侧门禁谓词与先滤再计数（契约 06 §5.4，AC-R10-03）", () => {
  it("谓词逐维生效：仅 active+certified+valid+mcp_accessible=1 通过", async () => {
    const ctx = await seedStandardVault();
    const authorizedIds = ctx.gate.listAuthorizedConcepts().map((record) => record.concept.id);
    expect(authorizedIds.sort()).toEqual(["c-ok", "c-ok-2"]);
    expect(passesReadGate(makeRuntimeConcept({ id: "x", name: "x", mcpAccessible: 0 }))).toBe(
      false,
    );
    ctx.store.close();
    ctx.cleanup();
  });

  it("search_concepts 先滤后计：total 绝不计入未授权/pending/invalid/retired", async () => {
    const ctx = await seedStandardVault();
    // 「概念」能命中全部 5 个种子概念名，但过滤后仅 2 个授权
    const result = await ctx.gate.searchConcepts(STDIO_IDENTITY, {
      query: "概念",
      limit: 50,
      offset: 0,
    });
    expect(result.total).toBe(2);
    expect(result.concepts.map((concept) => concept.id).sort()).toEqual(["c-ok", "c-ok-2"]);
    // LIMIT/OFFSET 在过滤后应用：offset=1 只回剩余 1 条且 total 不变
    const paged = await ctx.gate.searchConcepts(STDIO_IDENTITY, {
      query: "概念",
      limit: 1,
      offset: 1,
    });
    expect(paged.total).toBe(2);
    expect(paged.concepts).toHaveLength(1);
    ctx.store.close();
    ctx.cleanup();
  });

  it("NOT_FOUND 四态逐字节同形：未授权=pending=invalid=真不存在", async () => {
    const ctx = await seedStandardVault();
    const expected = JSON.stringify({
      status: "NOT_FOUND",
      message: MCP_TOOL_NOT_FOUND_MESSAGE,
      correlation_id: "corr_same",
    });
    await runWithCorrelationContext(
      { requestId: "req_same", correlationId: "corr_same" },
      async () => {
        for (const ghostId of [
          "c-private",
          "c-pending",
          ctx.invalidConceptId,
          "c-retired",
          "c-ghost",
        ]) {
          const byId = await ctx.gate.getConcept(STDIO_IDENTITY, ghostId);
          expect(JSON.stringify(byId)).toBe(expected);
          const relations = await ctx.gate.getConceptRelations(STDIO_IDENTITY, ghostId);
          expect(JSON.stringify(relations)).toBe(expected);
          const evidence = await ctx.gate.getConceptEvidence(STDIO_IDENTITY, ghostId);
          expect(JSON.stringify(evidence)).toBe(expected);
        }
      },
    );
    ctx.store.close();
    ctx.cleanup();
  });

  it("借边隐藏：对端未授权整条隐藏，防借边探测存在性", async () => {
    const ctx = await seedStandardVault();
    const result = await ctx.gate.getConceptRelations(STDIO_IDENTITY, "c-ok");
    if (result.status !== "FOUND") {
      throw new Error("expected FOUND");
    }
    expect(result.relations).toHaveLength(1);
    expect(result.relations[0]?.peer_id).toBe("c-ok-2");
    expect(result.relations[0]?.direction).toBe("outgoing");
    expect(result.relations[0]?.peer_name).toBe("开放概念二");
    ctx.store.close();
    ctx.cleanup();
  });

  it("get_source_excerpt 精确回证据行并附 drifted 警示；伪造定位统一 NOT_FOUND+blocked", async () => {
    const ctx = await seedStandardVault();
    const ok = await ctx.gate.getSourceExcerpt(STDIO_IDENTITY, {
      concept_id: "c-ok",
      document_id: "doc-1",
      locator: "L2",
    });
    if (ok.status !== "FOUND") {
      throw new Error("expected FOUND");
    }
    expect(ok.excerpt).toBe("开放概念正文第二行");
    expect(ok.relative_path).toBe("notes/doc-1.md");
    expect(ok.line).toBe(2);
    expect(ok.drifted).toBe(false);

    const drifted = await ctx.gate.getSourceExcerpt(STDIO_IDENTITY, {
      concept_id: "c-ok",
      document_id: "doc-2",
      locator: "L2",
    });
    if (drifted.status !== "FOUND") {
      throw new Error("expected FOUND");
    }
    expect(drifted.excerpt).toBe("漂移文档正文第二行");
    expect(drifted.drifted).toBe(true);

    // 伪造定位（不对应任何真实证据条目）→ NOT_FOUND + 审计 blocked
    await runWithCorrelationContext({ requestId: "req_nf", correlationId: "corr_nf" }, async () => {
      const forged = await ctx.gate.getSourceExcerpt(STDIO_IDENTITY, {
        concept_id: "c-ok",
        document_id: "doc-1",
        locator: "L999",
      });
      expect(JSON.stringify(forged)).toBe(
        JSON.stringify({
          status: "NOT_FOUND",
          message: MCP_TOOL_NOT_FOUND_MESSAGE,
          correlation_id: "corr_nf",
        }),
      );
      // 越权概念的定位同样 NOT_FOUND（伪造感与未授权不可区分）
      const unauthorized = await ctx.gate.getSourceExcerpt(STDIO_IDENTITY, {
        concept_id: "c-private",
        document_id: "doc-1",
        locator: "L2",
      });
      expect(JSON.stringify(unauthorized)).toBe(JSON.stringify(forged));
    });

    const blocked = ctx.store
      .listRecentAuditLogs(50)
      .find((log) => log.operation === "get_source_excerpt" && log.status === "blocked");
    expect(blocked).toBeDefined();
    expect(JSON.stringify(ctx.store.listRecentAuditLogs(50))).not.toContain("开放概念正文第二行");
    ctx.store.close();
    ctx.cleanup();
  });

  it("M18 快照摘录：一律返回确认时落盘的 evidence.excerpt（原文被改写/替换也不重读原文）；登记不一致仍 NOT_FOUND+blocked", async () => {
    const ctx = await seedStandardVault();
    // M18（ADR-094 / AC-R19-01）：磁盘原文被整篇改写为机密内容后，摘录仍必须是
    // 确认时存档的快照（零文件读取语义实证——symlink/改写/删除均不影响返回值）。
    fs.mkdirSync(path.join(ctx.realDir, "notes"), { recursive: true });
    fs.writeFileSync(path.join(ctx.realDir, "notes/doc-1.md"), "被外部替换的机密行\n", "utf8");
    try {
      const res = await ctx.gate.getSourceExcerpt(STDIO_IDENTITY, {
        concept_id: "c-ok",
        document_id: "doc-1",
        locator: "L2",
      });
      if (res.status !== "FOUND") {
        throw new Error("expected FOUND");
      }
      expect(res.excerpt).toBe("开放概念正文第二行");
      expect(res.line).toBe(2);
      // 定位与证据登记不一致（伪造 document_id / locator）：统一 NOT_FOUND + blocked
      const forged = await ctx.gate.getSourceExcerpt(STDIO_IDENTITY, {
        concept_id: "c-ok",
        document_id: "doc-1",
        locator: "L999",
      });
      expect(forged).toEqual({
        status: "NOT_FOUND",
        message: MCP_TOOL_NOT_FOUND_MESSAGE,
        correlation_id: expect.any(String),
      });
      const blocked = ctx.store
        .listRecentAuditLogs(50)
        .find(
          (log) =>
            log.operation === "get_source_excerpt" &&
            log.status === "blocked" &&
            log.detail_summary.includes("定位不存在"),
        );
      expect(blocked).toBeDefined();
      // 绝不重读原文：审计与响应零出现替换后的机密行
      expect(JSON.stringify(ctx.store.listRecentAuditLogs(50))).not.toContain("被外部替换的机密行");
    } finally {
      ctx.store.close();
      ctx.cleanup();
    }
  });

  it("P0-2 回归（v1.3）：开放概念证据命中拉黑文档时 get_source_excerpt 返 NOT_FOUND + blocked；非黑名单来源随概念可读", async () => {
    const ctx = makeVault();
    await ctx.store.rebuildFromDisk();
    fs.mkdirSync(path.join(ctx.realDir, "notes"), { recursive: true });
    fs.writeFileSync(path.join(ctx.realDir, "notes/private.md"), "私有秘密第一行\n", "utf8");
    fs.writeFileSync(path.join(ctx.realDir, "notes/blacklisted.md"), "拉黑机密第一行\n", "utf8");
    ctx.store.setRuntimeDocument(
      makeRuntimeDocument("doc-priv", "notes/private.md", "私有秘密第一行\n", "synced", {
        aiBatchAllowed: 0,
      }),
    );
    ctx.store.setRuntimeDocument(
      makeRuntimeDocument("doc-black", "notes/blacklisted.md", "拉黑机密第一行\n", "synced", {
        excludedByBlacklist: true,
      }),
    );
    ctx.store.setRuntimeConcept(
      makeRuntimeConcept({
        id: "c-auth-cross",
        name: "开放概念跨引用",
        mcpAccessible: 1,
        evidence: [
          {
            document_id: "doc-priv",
            relative_path: "notes/private.md",
            content_hash: "sha256:doc-priv",
            locator: "L1",
            excerpt: "私有秘密第一行",
          },
          {
            document_id: "doc-black",
            relative_path: "notes/blacklisted.md",
            content_hash: "sha256:doc-black",
            locator: "L1",
            excerpt: "拉黑机密第一行",
          },
        ],
      }),
    );
    const privRes = await ctx.gate.getSourceExcerpt(STDIO_IDENTITY, {
      concept_id: "c-auth-cross",
      document_id: "doc-priv",
      locator: "L1",
    });
    const blackRes = await ctx.gate.getSourceExcerpt(STDIO_IDENTITY, {
      concept_id: "c-auth-cross",
      document_id: "doc-black",
      locator: "L1",
    });
    const expectedNotFound = JSON.stringify({
      status: "NOT_FOUND",
      message: MCP_TOOL_NOT_FOUND_MESSAGE,
    });
    // v1.3（ADR-073）：MCP 暴露门禁收口在概念级 mcp_accessible（与 get_concept_evidence 同口径）；
    // 普通来源文档（非黑名单）随已开放概念可读——云端口径的 ai_batch_allowed 与 MCP 正交，不再连坐。
    if (privRes.status !== "FOUND") {
      throw new Error("expected FOUND for non-blacklisted evidence doc");
    }
    expect(privRes.excerpt).toBe("私有秘密第一行");
    expect(blackRes).toEqual({
      status: "NOT_FOUND",
      message: MCP_TOOL_NOT_FOUND_MESSAGE,
      correlation_id: expect.any(String),
    });
    const blockedLogs = ctx.store
      .listRecentAuditLogs(50)
      .filter((log) => log.operation === "get_source_excerpt" && log.status === "blocked");
    expect(blockedLogs).toHaveLength(1);
    expect(JSON.stringify(blockedLogs)).not.toContain("拉黑机密第一行");
    ctx.store.close();
    ctx.cleanup();
  });

  it("每次工具调用落审计：ok/blocked 分类、ref_ids 仅 ID、绝不写正文", async () => {
    const ctx = await seedStandardVault();
    await ctx.gate.getConcept(STDIO_IDENTITY, "c-ok");
    await ctx.gate.getConcept(STDIO_IDENTITY, "c-private"); // 库内存在但未过谓词 → blocked
    await ctx.gate.getConcept(STDIO_IDENTITY, "c-ghost"); // 真不存在 → ok
    const logs = ctx.store.listRecentAuditLogs(50).filter((log) => log.operation === "get_concept");
    expect(logs).toHaveLength(3);
    expect(logs.every((log) => log.category === "mcp_query" && log.actor === "AIConsumer")).toBe(
      true,
    );
    expect(logs.every((log) => log.provider === "mcp_stdio")).toBe(true);
    expect(logs.find((log) => log.ref_ids[0] === "c-private")?.status).toBe("blocked");
    expect(logs.find((log) => log.ref_ids[0] === "c-ghost")?.status).toBe("ok");
    expect(logs.find((log) => log.ref_ids[0] === "c-ok")?.status).toBe("ok");
    ctx.store.close();
    ctx.cleanup();
  });
});

describe("确定性三态可答性（AC-R10-02，与 HTTP 试测框共用同一函数）", () => {
  it("covered / partial / uncovered 三态 + 缺口词 + 确定性建议", async () => {
    const ctx = await seedStandardVault();
    const covered = await ctx.answerability.checkAnswerable(STDIO_IDENTITY, "帮我看看开放概念");
    expect(covered.status).toBe("covered");
    expect(covered.matched_concepts).toEqual([{ id: "c-ok", name: "开放概念" }]);
    expect(covered.missing_terms).toEqual([]);
    expect(covered.suggestions).toEqual([]);

    const partial = await ctx.answerability.checkAnswerable(STDIO_IDENTITY, "开放概念 和 量子纠缠");
    expect(partial.status).toBe("partial");
    expect(partial.matched_concepts.map((concept) => concept.id)).toEqual(["c-ok"]);
    expect(partial.missing_terms).toEqual(["量子纠缠"]);
    expect(partial.suggestions.length).toBeGreaterThan(0);
    expect(JSON.stringify(partial.suggestions)).toContain("量子纠缠");

    const uncovered = await ctx.answerability.checkAnswerable(STDIO_IDENTITY, "量子纠缠的碎碎念");
    expect(uncovered.status).toBe("uncovered");
    expect(uncovered.matched_concepts).toEqual([]);
    expect(uncovered.missing_terms.length).toBeGreaterThan(0);
    expect(uncovered.suggestions.length).toBeGreaterThan(0);
    // 未授权概念绝不进 matched_concepts（先滤再判定）
    const privateProbe = await ctx.answerability.checkAnswerable(
      STDIO_IDENTITY,
      "私有概念全都知道",
    );
    expect(privateProbe.matched_concepts).toEqual([]);
    expect(privateProbe.status).toBe("uncovered");
    ctx.store.close();
    ctx.cleanup();
  });

  it("同问两次同结果（确定性）且 ≤200ms、零 LLM Token（无 llm_call 审计）", async () => {
    const ctx = await seedStandardVault();
    const started = performance.now();
    const first = await ctx.answerability.checkAnswerable(
      STDIO_IDENTITY,
      "开放概念 与 标签A 是什么",
    );
    const elapsed = performance.now() - started;
    const second = await ctx.answerability.checkAnswerable(
      STDIO_IDENTITY,
      "开放概念 与 标签A 是什么",
    );
    expect(JSON.stringify(first)).toBe(JSON.stringify(second));
    expect(elapsed).toBeLessThan(200);
    expect(ctx.store.listRecentAuditLogs(100).every((log) => log.category === "mcp_query")).toBe(
      true,
    );
    ctx.store.close();
    ctx.cleanup();
  });

  it("可答性预检同样落 mcp_query 审计", async () => {
    const ctx = await seedStandardVault();
    await ctx.answerability.checkAnswerable(STDIO_IDENTITY, "开放概念");
    const log = ctx.store
      .listRecentAuditLogs(20)
      .find((item) => item.operation === "check_answerable");
    expect(log?.category).toBe("mcp_query");
    expect(log?.provider).toBe("mcp_stdio");
    expect(log?.detail_summary).toContain("token=default");
    expect(log?.detail_summary).toContain("三态=covered");
    ctx.store.close();
    ctx.cleanup();
  });

  it("M20 中文复合停用词与首尾剥离：Zetaflow Alpha 001 是什么？→ covered；部分词元兜底 → partial 且引导 search_concepts", async () => {
    const ctx = await seedStandardVault();
    ctx.store.setRuntimeConcept(
      makeRuntimeConcept({
        id: "c-zeta",
        name: "Zetaflow Alpha 001",
        mcpAccessible: 1,
      }),
    );

    const exact = await ctx.answerability.checkAnswerable(
      STDIO_IDENTITY,
      "Zetaflow Alpha 001 是什么？",
    );
    expect(exact.status).toBe("covered");
    expect(exact.missing_terms).toEqual([]);
    expect(exact.suggestions).toEqual([]);

    const edgeStripped = await ctx.answerability.checkAnswerable(
      STDIO_IDENTITY,
      "请问介绍一下Zetaflow Alpha 001怎么用？",
    );
    expect(edgeStripped.status).toBe("covered");
    expect(edgeStripped.missing_terms).toEqual([]);

    // 方向 1 未命中全名，启用反向子串匹配兜底 → partial 且引导 search_concepts
    const fallback = await ctx.answerability.checkAnswerable(STDIO_IDENTITY, "Zetaflow 是什么？");
    expect(fallback.status).toBe("partial");
    expect(fallback.matched_concepts.some((c) => c.id === "c-zeta")).toBe(true);
    expect(fallback.suggestions.some((s) => s.includes("search_concepts"))).toBe(true);

    ctx.store.close();
    ctx.cleanup();
  });

  it("M20 版本/扫描时间戳、truncated、不可信摘录边界与令牌审计归因", async () => {
    const ctx = await seedStandardVault();
    const emptyStore = makeVault();
    const emptyReadiness = await emptyStore.gate.checkReadiness(STDIO_IDENTITY);
    expect(emptyReadiness.last_scanned_at).toBeNull();
    emptyStore.store.close();
    emptyStore.cleanup();

    const scannedDoc = makeRuntimeDocument("doc-scanned", "notes/scanned.md", "内容");
    scannedDoc.document.last_scanned_at = "2026-12-08T06:00:00.000Z";
    ctx.store.setRuntimeDocument(scannedDoc);
    const readiness = await ctx.gate.checkReadiness({
      provider: "mcp_http",
      actor: "AIConsumer",
      token_id: "tok-audit-1",
    });
    expect(readiness.ontology_version).toBeGreaterThanOrEqual(1);
    expect(readiness.last_scanned_at).toBe("2026-12-08T06:00:00.000Z");

    const paged = await ctx.gate.searchConcepts(
      { provider: "mcp_http", actor: "AIConsumer", token_id: "tok-audit-1" },
      { query: "开放概念", limit: 1, offset: 0, correlation_id: undefined },
    );
    expect(paged.total).toBe(2);
    expect(paged.truncated).toBe(true);
    expect(paged.concepts[0]?.ontology_version).toBeGreaterThanOrEqual(1);

    const lastPage = await ctx.gate.searchConcepts(
      { provider: "mcp_http", actor: "AIConsumer", token_id: "tok-audit-1" },
      { query: "开放概念", limit: 1, offset: 1, correlation_id: undefined },
    );
    expect(lastPage.truncated).toBe(false);

    const ev = await ctx.gate.getConceptEvidence(STDIO_IDENTITY, "c-ok");
    expect(ev.status).toBe("FOUND");
    if (ev.status === "FOUND") {
      expect(ev.evidence[0]?.content_trust).toBe(MCP_CONTENT_TRUST_UNTRUSTED);
      expect(ev.evidence[0]?.source_type).toBe(MCP_SOURCE_TYPE_USER_NOTE);
    }

    const ex = await ctx.gate.getSourceExcerpt(STDIO_IDENTITY, {
      concept_id: "c-ok",
      document_id: "doc-1",
      locator: "L2",
    });
    expect(ex.status).toBe("FOUND");
    if (ex.status === "FOUND") {
      expect(ex.ontology_version).toBeGreaterThanOrEqual(1);
      expect(ex.content_trust).toBe(MCP_CONTENT_TRUST_UNTRUSTED);
      expect(ex.source_type).toBe(MCP_SOURCE_TYPE_USER_NOTE);
    }

    const tokenLog = ctx.store
      .listRecentAuditLogs(20)
      .find((log) => log.operation === "search_concepts");
    expect(tokenLog?.detail_summary).toContain("token=tok-audit-1");
    expect(tokenLog?.detail_summary).toContain('query="开放概念"');

    ctx.store.close();
    ctx.cleanup();
  });

  it("v3.15 search_memory 概念门隔离：拦截未授权、invalid/pending、排除来源、scoped domain 并透传鲜度", async () => {
    const ctx = await seedStandardVault();
    const auditWriter = new McpAuditWriter(ctx.store, () => 90);
    const passageGate = new McpPassageGate({
      store: ctx.store,
      auditWriter,
      getPassageRetrieval: () => undefined,
      getSummaryProjection: () => undefined,
    });

    // 新增一条来源已改动的开放概念证据 + 一条来自排除目录的证据
    const driftedDoc = makeRuntimeDocument(
      "doc-drifted",
      "notes/drifted.md",
      "第一行\n完全被重写后的新正文\n",
      "drifted",
    );
    ctx.store.setRuntimeDocument(driftedDoc);
    const excludedDoc = makeRuntimeDocument(
      "doc-excluded",
      "private/secret.md",
      "第一行\n机密摘录绝不泄露\n",
      "synced",
      { excludedByBlacklist: true },
    );
    ctx.store.setRuntimeDocument(excludedDoc);

    const freshAndChanged = makeRuntimeConcept({
      id: "c-mem-open",
      name: "订单幂等",
      domainIds: ["domain-open"],
      mcpAccessible: 1,
      evidence: [
        {
          document_id: "doc-1",
          relative_path: "notes/open.md",
          content_hash: "sha256:doc-1",
          locator: "L2",
          excerpt: "开放概念正文第二行",
        },
        {
          document_id: "doc-drifted",
          relative_path: "notes/drifted.md",
          content_hash: "sha256:old-hash",
          locator: "L2",
          excerpt: "已被改写的旧句子",
        },
        {
          document_id: "doc-excluded",
          relative_path: "private/secret.md",
          content_hash: "sha256:doc-excluded",
          locator: "L2",
          excerpt: "机密摘录绝不泄露",
        },
      ],
    });
    const privateConcept = makeRuntimeConcept({
      id: "c-mem-private",
      name: "订单幂等私有",
      domainIds: ["domain-private"],
      mcpAccessible: 0,
      evidence: [
        {
          document_id: "doc-1",
          relative_path: "notes/open.md",
          content_hash: "sha256:doc-1",
          locator: "L2",
          excerpt: "私有概念不应泄漏",
        },
      ],
    });
    const pendingConcept = makeRuntimeConcept({
      id: "c-mem-pending",
      name: "订单幂等待审",
      domainIds: ["domain-open"],
      certification: "pending",
      mcpAccessible: 1,
    });
    ctx.store.setRuntimeConcept(freshAndChanged);
    ctx.store.setRuntimeConcept(privateConcept);
    ctx.store.setRuntimeConcept(pendingConcept);
    // 同步塞入一个 format_status=invalid 的开放概念，验证读门拦截
    const invalidConcept: RuntimeConcept = {
      ...makeRuntimeConcept({
        id: "c-mem-invalid",
        name: "订单幂等损坏",
        domainIds: ["domain-open"],
        mcpAccessible: 1,
      }),
    };
    invalidConcept.concept.format_status = "invalid";
    ctx.store.setRuntimeConcept(invalidConcept);

    const openMemoryGate = new McpMemoryGate({
      store: ctx.store,
      readGate: ctx.gate,
      passageGate,
      auditWriter,
    });
    const res = await openMemoryGate.searchMemory(STDIO_IDENTITY, {
      query: "订单幂等",
      limit: 10,
    });

    // 仅返回 c-mem-open 的两条可见证据（fresh + source_changed），排除来源与未授权/pending/invalid 全隐藏
    expect(res.total).toBe(2);
    expect(res.items.every((c) => c.concept_id === "c-mem-open")).toBe(true);
    expect(res.items.map((c) => c.freshness).sort()).toEqual(["fresh", "source_changed"]);
    expect(JSON.stringify(res)).not.toContain("机密摘录绝不泄露");
    expect(JSON.stringify(res)).not.toContain("c-mem-private");
    expect(JSON.stringify(res)).not.toContain("c-mem-pending");
    expect(JSON.stringify(res)).not.toContain("c-mem-invalid");

    // scoped domain token 不包含 domain-open 时返回 0 条
    const scopedGate = new McpReadGate({
      store: ctx.store,
      resolveRetentionDays: () => 90,
      tokenScopedDomainIds: ["domain-other"],
    });
    const scopedMemoryGate = new McpMemoryGate({
      store: ctx.store,
      readGate: scopedGate,
      passageGate,
      auditWriter,
    });
    const scopedRes = await scopedMemoryGate.searchMemory(STDIO_IDENTITY, {
      query: "订单幂等",
      limit: 10,
    });
    expect(scopedRes.items).toEqual([]);
    expect(scopedRes.total).toBe(0);

    ctx.store.close();
    ctx.cleanup();
  });

  it("v3.16 AC-R10-20: tokenScopedDomainIds=[] 时零概念泄露回归测试", async () => {
    const ctx = await seedStandardVault();
    const auditWriter = new McpAuditWriter(ctx.store, () => 90);
    const passageGate = new McpPassageGate({
      store: ctx.store,
      auditWriter,
      getPassageRetrieval: () => undefined,
      getSummaryProjection: () => undefined,
    });

    const openConcept = makeRuntimeConcept({
      id: "c-zero-scope-open",
      name: "零域隔离验证概念",
      domainIds: ["domain-open"],
      mcpAccessible: 1,
    });
    ctx.store.setRuntimeConcept(openConcept);

    const zeroScopedGate = new McpReadGate({
      store: ctx.store,
      resolveRetentionDays: () => 90,
      tokenScopedDomainIds: [],
    });
    const zeroScopedMemoryGate = new McpMemoryGate({
      store: ctx.store,
      readGate: zeroScopedGate,
      passageGate,
      auditWriter,
    });

    expect(zeroScopedGate.countAuthorizedDomains()).toBe(0);
    expect(zeroScopedGate.countAuthorizedConcepts()).toBe(0);

    const searchOut = await zeroScopedGate.searchConcepts(STDIO_IDENTITY, {
      query: "零域隔离验证概念",
      limit: 10,
      offset: 0,
    });
    expect(searchOut.total).toBe(0);
    expect(searchOut.concepts).toEqual([]);

    const getOut = await zeroScopedGate.getConcept(STDIO_IDENTITY, "c-zero-scope-open");
    expect(getOut.status).toBe("NOT_FOUND");

    const memOut = await zeroScopedMemoryGate.searchMemory(STDIO_IDENTITY, {
      query: "零域隔离验证概念",
      limit: 10,
    });
    expect(memOut.total).toBe(0);
    expect(memOut.items).toEqual([]);
    expect(JSON.stringify(memOut)).not.toContain("c-zero-scope-open");
    expect(JSON.stringify(memOut)).not.toContain("零域隔离验证概念");

    ctx.store.close();
    ctx.cleanup();
  });
});
