import { DEFAULT_DOMAIN_ID } from "@cheeses/shared";
import { afterEach, describe, expect, it } from "vitest";
import { createTempVault } from "../../../../../vitest.setup.js";
import { parseConceptFile, serializeConceptMarkdown } from "../../../src/core/loader-concepts.js";
import type { RuntimeConcept, RuntimeRelation } from "../../../src/core/read-model.js";
import { SqliteFtsReadModelStore } from "../../../src/core/sqlite-store.js";
import type { McpAuditIdentity } from "../../../src/domains/mcp/gate-shared.js";
import { McpReadGate } from "../../../src/domains/mcp/read-gate.js";

const STDIO_ID: McpAuditIdentity = { provider: "mcp_stdio", actor: "AIConsumer" };
const closers: Array<() => void> = [];

afterEach(() => {
  while (closers.length > 0) closers.pop()?.();
});

function makeConcept(input: {
  id: string;
  name: string;
  aliases?: string[];
  tags?: string[];
  summary?: string;
  keyPoints?: string[];
  domainIds?: string[];
  certification?: "certified" | "pending";
  mcpAccessible?: 0 | 1;
}): RuntimeConcept {
  const frontmatter = {
    spec_version: "1.0" as const,
    id: input.id,
    domain_ids: input.domainIds ?? ["dom-backend"],
    name: input.name,
    aliases: input.aliases ?? [],
    summary: input.summary ?? `${input.name}简介。`,
    tags: input.tags ?? [],
    certification: input.certification ?? ("certified" as const),
    ontology_version: 1,
    properties: {},
    evidence: [],
    lifecycle: "active" as const,
  };
  const body = `\n# ${input.name}\n\n## 要点\n${(input.keyPoints ?? [`${input.name}核心说明`]).map((p) => `- ${p}`).join("\n")}\n`;
  const parsed = parseConceptFile(
    serializeConceptMarkdown(frontmatter, body),
    `concepts/${input.id}.md`,
  );
  return { ...parsed, mcp_accessible: input.mcpAccessible ?? 1 };
}

function makeRelation(id: string, sourceId: string, targetId: string): RuntimeRelation {
  return {
    id,
    source_id: sourceId,
    target_id: targetId,
    relation_type: "DEPENDS_ON",
    rationale: "镜像单测显式依赖关系",
    evidence: [],
    assertion_origin: "explicit_human",
    certification: "certified",
    lifecycle: "active",
    ontology_version: 1,
    created_at: "2026-12-08T10:00:00.000Z",
  };
}

describe("v3.0 M22 MCP 三路确定性召回（AC-R10-11 / AC-R10-12）", () => {
  async function seedRecallVault() {
    const vault = createTempVault("cheeses-mcp-recall-");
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
          id: "dom-backend",
          name: "后端工程",
          description: "服务端与存储架构",
          color: "sky",
          match_tags: [],
          linked_doc_ids: [],
          linked_dir_prefixes: [],
          steward_user_ids: [],
        },
        {
          id: "dom-private",
          name: "私密空间",
          description: "未开放域",
          color: "amber",
          match_tags: [],
          linked_doc_ids: [],
          linked_dir_prefixes: [],
          steward_user_ids: [],
        },
      ],
    });

    // 1) 精确命中对象（名称 = 块级派生缓存）
    store.setRuntimeConcept(
      makeConcept({
        id: "c-exact",
        name: "块级派生缓存",
        aliases: ["chunk cache", "分块缓存"],
        tags: ["性能优化"],
        summary: "按文档指纹与提示词指纹缓存块级提炼结果。",
        keyPoints: ["未改动分块跳过大模型调用"],
        domainIds: ["dom-backend"],
        mcpAccessible: 1,
      }),
    );
    // 2) 仅正文/要点 FTS5 命中对象（名称不含「块级派生缓存」，但摘要提及）
    store.setRuntimeConcept(
      makeConcept({
        id: "c-fts",
        name: "异步发现执行器",
        summary: "负责单飞调度并读写块级派生缓存以降低重复开销。",
        keyPoints: ["并发上限 2", "支持重启挂起"],
        domainIds: ["dom-backend"],
        mcpAccessible: 1,
      }),
    );
    // 3) 仅结构 1 跳邻接对象（名称与正文均不含「块级派生缓存」，但经已确认边连接到 c-exact）
    store.setRuntimeConcept(
      makeConcept({
        id: "c-neighbor",
        name: "索引自愈机制",
        summary: "磁盘异常时自动重建派生索引。",
        keyPoints: ["保护纯文本真身"],
        domainIds: ["dom-backend"],
        mcpAccessible: 1,
      }),
    );
    store.setRuntimeRelation(makeRelation("rel-1", "c-exact", "c-neighbor"));

    // 4) 未授权 / pending / 默认域概念（即便精确同名，也必须 0 泄漏！）
    store.setRuntimeConcept(
      makeConcept({
        id: "c-unauthorized",
        name: "块级派生缓存",
        summary: "私有未授权版本。",
        domainIds: ["dom-private"],
        mcpAccessible: 0,
      }),
    );
    store.setRuntimeConcept(
      makeConcept({
        id: "c-pending",
        name: "块级派生缓存草稿",
        certification: "pending",
        domainIds: [DEFAULT_DOMAIN_ID],
        mcpAccessible: 1,
      }),
    );
    // 给未授权概念也加一条连接到 c-exact 的边，检验 1 跳扩展绝不借边泄漏
    store.setRuntimeRelation(makeRelation("rel-leak", "c-exact", "c-unauthorized"));

    const gate = new McpReadGate({ store, resolveRetentionDays: () => 90 });
    return { store, gate };
  }

  it("ranks Exact > FTS5 > 1-hop certified neighbor and accepts natural-language Chinese questions", async () => {
    const { gate } = await seedRecallVault();

    const natural = await gate.searchConcepts(STDIO_ID, {
      query: "请问块级派生缓存是怎么用的？",
      limit: 10,
      offset: 0,
    });
    const ids = natural.concepts.map((c) => c.id);
    expect(ids[0]).toBe("c-exact");
    expect(ids).toContain("c-fts");
    expect(ids).toContain("c-neighbor");
    // 严格序：精确 > FTS5 全文 > 结构 1 跳邻接
    expect(ids.indexOf("c-exact")).toBeLessThan(ids.indexOf("c-fts"));
    expect(ids.indexOf("c-fts")).toBeLessThan(ids.indexOf("c-neighbor"));
    // 查前门禁强不变量：未授权与 pending 概念 0 泄漏（含借边路径）
    expect(ids).not.toContain("c-unauthorized");
    expect(ids).not.toContain("c-pending");
    expect(natural.total).toBe(3);
    expect(natural.truncated).toBe(false);
  });

  it("recalls by alias, domain name, and honors tokenScopedDomainIds fail-closed intersection", async () => {
    const { store, gate } = await seedRecallVault();

    const byAlias = await gate.searchConcepts(STDIO_ID, {
      query: "介绍一下 chunk cache 的作用",
      limit: 10,
      offset: 0,
    });
    expect(byAlias.concepts[0]?.id).toBe("c-exact");

    const byDomain = await gate.searchConcepts(STDIO_ID, {
      query: "后端工程有哪些概念",
      limit: 2,
      offset: 0,
    });
    expect(byDomain.total).toBeGreaterThanOrEqual(3);
    expect(byDomain.truncated).toBe(true);

    // 命名令牌只授权其他域：三路全分支 0 命中、0 泄漏
    const scopedGate = new McpReadGate({
      store,
      resolveRetentionDays: () => 90,
      tokenScopedDomainIds: ["dom-other"],
    });
    const denied = await scopedGate.searchConcepts(STDIO_ID, {
      query: "块级派生缓存",
      limit: 10,
      offset: 0,
    });
    expect(denied.total).toBe(0);
    expect(denied.concepts).toEqual([]);
  });
});
