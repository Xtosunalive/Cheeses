import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import {
  API_PATHS,
  ApiErrorEnvelopeSchema,
  ConceptWriteResponseSchema,
  GetAccessPolicyResponseSchema,
  LOCAL_OWNER_AUTH_CONTEXT,
  MCP_CONTENT_TRUST_UNTRUSTED,
  MCP_PASSAGE_EXCERPT_SOFT_MAX,
  MCP_PASSAGE_EXCERPT_SOFT_MIN,
  MCP_SOURCE_TYPE_USER_NOTE,
  MCP_TOOL_NOT_FOUND_MESSAGE,
  McpGetConceptEvidenceOutputSchema,
  McpGetSourceExcerptOutputSchema,
  McpPassageContextOutputSchema,
  McpPreviewQueryResponseSchema,
  McpSearchPassagesOutputSchema,
  McpToolNotFoundSchema,
  UpdateAccessPolicyResponseSchema,
} from "@cheeses/shared";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { afterEach, describe, expect, it } from "vitest";
import { closeSqliteHandlesInDir, createTempVault } from "../../../../../vitest.setup.js";
import { createApp } from "../../../src/app.js";
import { resolveBoundLibraryId } from "../../../src/core/collab-evidence-read-ops.js";
import { rmSyncWithRetry } from "../../../src/core/fs-retry.js";
import { isPassageDocAuthorizedForMcp } from "../../../src/core/passage-exposure.js";
import { SqliteFtsReadModelStore } from "../../../src/core/sqlite-store.js";
import { VectorsSummaryOps } from "../../../src/core/vectors-summary-ops.js";
import { computePiiPolicyHash } from "../../../src/domains/ai/index.js";
import { SUMMARY_PROMPT_VERSION } from "../../../src/domains/summary/summary-pure.js";

/**
 * v3.8 W4 原段直达 MCP 端到端集成测试（ADR-125 / ADR-126 / VAL-21）：
 * 全程 os.tmpdir() 隔离一次性知识库 + 零出网 + 零真实库。
 */

const cleanups: Array<{ dir: string; close: () => Promise<void> | void }> = [];

afterEach(async () => {
  for (const item of cleanups.splice(0).reverse()) {
    try {
      await item.close();
    } catch {
      // best-effort cleanup
    }
    closeSqliteHandlesInDir(item.dir);
    rmSyncWithRetry(item.dir, { recursive: true, force: true });
  }
});

function writeNote(vaultDir: string, relPath: string, content: string): void {
  const abs = path.join(vaultDir, relPath);
  fs.mkdirSync(path.dirname(abs), { recursive: true });
  fs.writeFileSync(abs, content, "utf8");
}

async function jsonReq(
  app: ReturnType<typeof createApp>["app"],
  method: string,
  urlPath: string,
  body?: unknown,
  headers?: Record<string, string>,
): Promise<{ status: number; rawText: string; json: unknown }> {
  const reqHeaders: Record<string, string> = { ...(headers ?? {}) };
  if (body !== undefined) {
    reqHeaders["content-type"] = "application/json";
  }
  const res = await app.request(urlPath, {
    method,
    headers: reqHeaders,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const rawText = await res.text();
  return {
    status: res.status,
    rawText,
    json: rawText.trim().length > 0 ? (JSON.parse(rawText) as unknown) : null,
  };
}

function assertNotFoundShape(output: unknown, expectedCorrelationId?: string): string {
  const parsed = McpToolNotFoundSchema.parse(output);
  expect(parsed.status).toBe("NOT_FOUND");
  expect(parsed.message).toBe(MCP_TOOL_NOT_FOUND_MESSAGE);
  if (expectedCorrelationId !== undefined) {
    expect(parsed.correlation_id).toBe(expectedCorrelationId);
  }
  const { correlation_id: _cid, ...rest } = parsed;
  return JSON.stringify(rest);
}

async function connectMcpInMemory(services: ReturnType<typeof createApp>["services"]) {
  const server = services.mcp.buildToolServer("mcp_stdio");
  const client = new Client({ name: "vitest-w4-passages", version: "0.0.0" });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await server.connect(serverTransport);
  await client.connect(clientTransport);
  return {
    client,
    call: async (name: string, args: Record<string, unknown>) => {
      const res = (await client.callTool({ name, arguments: args })) as {
        structuredContent?: unknown;
      };
      return res.structuredContent;
    },
    close: () => client.close().then(() => server.close()),
  };
}

function buildLongOpenParagraph(marker: string): string {
  const prefix = `${marker} 第一句说明系统原段检索的边界与安全门禁行为。`;
  const fillerA =
    "为了触发四百到六百字符区间内的自然断点软截断机制，这里补充一段连续的工程说明文字，确保前缀长度足够跨越四百字符阈值并落在句号边界。";
  const fillerB =
    "这里继续补充多句关于本地知识库只读投影与目录前缀隔离的细节描述，验证系统能够在自然断句处截断并附上省略号与截断标记，而不是硬切半个汉字或超过六百字符上限。";
  const tail = "这段末尾内容超过六百字符上限，应当在软截断后被安全裁剪掉。";
  // 构造 ~530 字前段 + 句号 + >200 字后段，总长 > 730 字符
  const base = `${prefix}${fillerA.repeat(8)}。`;
  return `${base}${fillerB}${tail.repeat(5)}`;
}

async function setupPassageVault(options?: { authMode?: "disabled_local_only" | "required" }) {
  const vault = createTempVault("cheeses-w4-mcp-passages-");
  const longText = buildLongOpenParagraph("w4needle");

  writeNote(
    vault.realDir,
    "open/guide.md",
    [
      "# Open Guide",
      "",
      "w4needle before paragraph in open guide.",
      "",
      longText,
      "",
      "w4needle after paragraph in open guide.",
      "",
    ].join("\n"),
  );
  writeNote(
    vault.realDir,
    "open/secret/key.md",
    ["# Secret Note", "", "w4needle secret excerpt line inside open secret directory.", ""].join(
      "\n",
    ),
  );
  writeNote(
    vault.realDir,
    "closed/private.md",
    ["# Closed Note", "", "w4needle closed directory paragraph must never leak.", ""].join("\n"),
  );
  writeNote(
    vault.realDir,
    "open-other/sibling.md",
    [
      "# Open-Other Sibling",
      "",
      "w4needle open-other prefix boundary test must never match open.",
      "",
    ].join("\n"),
  );

  const bootstrapToken = "w4-passage-bootstrap-token";
  const { app, services } = createApp({
    libraryRealDir: vault.realDir,
    watcherEnabled: false,
    authMode: options?.authMode ?? "disabled_local_only",
    ...(options?.authMode === "required" ? { bootstrapToken } : {}),
  });
  await services.system.initializeOnBoot();

  cleanups.push({
    dir: vault.realDir,
    close: () => {
      services.summaryQueue.dispose();
      services.embeddingQueue.dispose();
      if (services.store instanceof SqliteFtsReadModelStore) {
        services.store.close();
      }
      services.collab.close();
    },
  });

  return { vault, app, services, bootstrapToken };
}

describe("v3.8 W4 原段直达 MCP 集成测试（search_passages / get_passage_context / preview-query）", () => {
  it("默认关闭 passage_exposure 时 search_passages 恒返 0 条、get_passage_context 恒返 NOT_FOUND", async () => {
    const { app, services } = await setupPassageVault();
    const mcp = await connectMcpInMemory(services);
    cleanups.push({ dir: "", close: mcp.close });

    const policyGet = await jsonReq(app, "GET", API_PATHS.SETTINGS_ACCESS_POLICY);
    expect(policyGet.status).toBe(200);
    const policyParsed = GetAccessPolicyResponseSchema.parse(policyGet.json);
    expect(policyParsed.access_policy.passage_exposure?.enabled ?? false).toBe(false);

    const allPassages = [...(services.store.passages?.iterateAll() ?? [])];
    expect(allPassages.length).toBeGreaterThan(0);
    const samplePassageId = allPassages[0]!.passage_id;

    const searchOut = McpSearchPassagesOutputSchema.parse(
      await mcp.call("search_passages", { query: "w4needle", correlation_id: "corr-w4-off-1" }),
    );
    expect(searchOut.items).toEqual([]);
    expect(searchOut.total).toBe(0);
    expect(searchOut.truncated).toBe(false);
    expect(searchOut.content_trust).toBe(MCP_CONTENT_TRUST_UNTRUSTED);
    expect(searchOut.source_type).toBe(MCP_SOURCE_TYPE_USER_NOTE);
    expect(searchOut.correlation_id).toBe("corr-w4-off-1");

    const ctxOut = McpPassageContextOutputSchema.parse(
      await mcp.call("get_passage_context", {
        passage_id: samplePassageId,
        correlation_id: "corr-w4-off-2",
      }),
    );
    assertNotFoundShape(ctxOut, "corr-w4-off-2");
  });

  it("PATCH /api/settings/access-policy 持久化生效并严格拦截 ../secret 与 .obsidian（422 VAL-21）", async () => {
    const { app } = await setupPassageVault();

    for (const invalidPrefix of ["../secret", ".obsidian", ".obsidian/plugins", "/etc/passwd"]) {
      const badRes = await jsonReq(app, "PATCH", API_PATHS.SETTINGS_ACCESS_POLICY, {
        passage_exposure: {
          enabled: true,
          allowed_dir_prefixes: [invalidPrefix],
        },
      });
      expect(badRes.status).toBe(422);
      const envelope = ApiErrorEnvelopeSchema.parse(badRes.json);
      expect(envelope.error.code).toBe("VALIDATION_ERROR");
      expect(envelope.error.details?.[0]?.rule).toBe("VAL-21");
    }

    const okRes = await jsonReq(app, "PATCH", API_PATHS.SETTINGS_ACCESS_POLICY, {
      passage_exposure: {
        enabled: true,
        allowed_dir_prefixes: ["open/"],
      },
    });
    expect(okRes.status).toBe(200);
    const updated = UpdateAccessPolicyResponseSchema.parse(okRes.json);
    expect(updated.access_policy.passage_exposure).toEqual({
      enabled: true,
      allowed_dir_prefixes: ["open"],
    });

    const persisted = GetAccessPolicyResponseSchema.parse(
      (await jsonReq(app, "GET", API_PATHS.SETTINGS_ACCESS_POLICY)).json,
    );
    expect(persisted.access_policy.passage_exposure).toEqual({
      enabled: true,
      allowed_dir_prefixes: ["open"],
    });
  });

  it("search_passages 严格前缀隔离（仅 open/，不含 closed/ 与 open-other/）、l0/l1/l2 粒度与 400–600 字软截断", async () => {
    const { app, services } = await setupPassageVault();
    const mcp = await connectMcpInMemory(services);
    cleanups.push({ dir: "", close: mcp.close });

    const patchRes = await jsonReq(app, "PATCH", API_PATHS.SETTINGS_ACCESS_POLICY, {
      passage_exposure: { enabled: true, allowed_dir_prefixes: ["open"] },
    });
    expect(patchRes.status).toBe(200);

    for (const detailLevel of ["l0", "l1", "l2"] as const) {
      const cid = `corr-w4-search-${detailLevel}`;
      const res = McpSearchPassagesOutputSchema.parse(
        await mcp.call("search_passages", {
          query: "w4needle",
          detail_level: detailLevel,
          limit: 20,
          correlation_id: cid,
        }),
      );
      expect(res.detail_level).toBe(detailLevel);
      expect(res.correlation_id).toBe(cid);
      expect(res.content_trust).toBe(MCP_CONTENT_TRUST_UNTRUSTED);
      expect(res.source_type).toBe(MCP_SOURCE_TYPE_USER_NOTE);
      expect(res.total).toBe(res.items.length);
      expect(res.items.length).toBeGreaterThanOrEqual(3);

      // 仅允许 open/ 前缀，绝不泄露 closed/ 或 open-other/
      for (const item of res.items) {
        expect(item.relative_path.startsWith("open/")).toBe(true);
        expect(item.relative_path.startsWith("open-other/")).toBe(false);
        expect(item.relative_path.startsWith("closed/")).toBe(false);
        expect(item.detail_level).toBe(detailLevel);
        expect(item.content_trust).toBe(MCP_CONTENT_TRUST_UNTRUSTED);
        expect(item.source_type).toBe(MCP_SOURCE_TYPE_USER_NOTE);
        if (detailLevel === "l0") {
          expect(item.l1_facts).toBeUndefined();
          expect(item.l1_gaps).toBeUndefined();
        }
      }

      const longItem = res.items.find((item) => item.truncated);
      expect(longItem).toBeDefined();
      expect(longItem!.excerpt.endsWith("...")).toBe(true);
      const bodyWithoutEllipsis = longItem!.excerpt.slice(0, -3);
      expect(bodyWithoutEllipsis.length).toBeGreaterThanOrEqual(MCP_PASSAGE_EXCERPT_SOFT_MIN);
      expect(bodyWithoutEllipsis.length).toBeLessThanOrEqual(MCP_PASSAGE_EXCERPT_SOFT_MAX);
    }
  });

  it("get_passage_context 返回授权原段 FOUND（target/before/after），越权与不存在逐字节同形 NOT_FOUND", async () => {
    const { app, services } = await setupPassageVault();
    const mcp = await connectMcpInMemory(services);
    cleanups.push({ dir: "", close: mcp.close });

    await jsonReq(app, "PATCH", API_PATHS.SETTINGS_ACCESS_POLICY, {
      passage_exposure: { enabled: true, allowed_dir_prefixes: ["open"] },
    });

    const allPassages = [...(services.store.passages?.iterateAll() ?? [])];
    const openGuidePassages = allPassages
      .filter((p) => {
        const doc = services.store.getDocumentById(p.document_id);
        return doc?.document.relative_path === "open/guide.md";
      })
      .sort((a, b) => a.ordinal - b.ordinal);
    // 期望：[before, longTarget, after]
    expect(openGuidePassages.length).toBeGreaterThanOrEqual(3);
    const targetPassage = openGuidePassages[1]!;
    const closedPassage = allPassages.find((p) => {
      const doc = services.store.getDocumentById(p.document_id);
      return doc?.document.relative_path === "closed/private.md";
    })!;
    const siblingPassage = allPassages.find((p) => {
      const doc = services.store.getDocumentById(p.document_id);
      return doc?.document.relative_path === "open-other/sibling.md";
    })!;

    const found = McpPassageContextOutputSchema.parse(
      await mcp.call("get_passage_context", {
        passage_id: targetPassage.passage_id,
        detail_level: "l2",
        before: 1,
        after: 1,
        correlation_id: "corr-w4-ctx-found",
      }),
    );
    assert.equal(found.status, "FOUND");
    expect(found.correlation_id).toBe("corr-w4-ctx-found");
    expect(found.detail_level).toBe("l2");
    expect(found.content_trust).toBe(MCP_CONTENT_TRUST_UNTRUSTED);
    expect(found.source_type).toBe(MCP_SOURCE_TYPE_USER_NOTE);
    expect(found.target.passage_id).toBe(targetPassage.passage_id);
    expect(found.target.truncated).toBe(true);
    expect(found.before).toHaveLength(1);
    expect(found.before[0]!.passage_id).toBe(openGuidePassages[0]!.passage_id);
    expect(found.after).toHaveLength(1);
    expect(found.after[0]!.passage_id).toBe(openGuidePassages[2]!.passage_id);

    const closedNf = assertNotFoundShape(
      McpPassageContextOutputSchema.parse(
        await mcp.call("get_passage_context", {
          passage_id: closedPassage.passage_id,
          correlation_id: "corr-w4-nf-1",
        }),
      ),
      "corr-w4-nf-1",
    );
    const siblingNf = assertNotFoundShape(
      McpPassageContextOutputSchema.parse(
        await mcp.call("get_passage_context", {
          passage_id: siblingPassage.passage_id,
          correlation_id: "corr-w4-nf-2",
        }),
      ),
      "corr-w4-nf-2",
    );
    const missingNf = assertNotFoundShape(
      McpPassageContextOutputSchema.parse(
        await mcp.call("get_passage_context", {
          passage_id: "non-existent-passage-id",
          correlation_id: "corr-w4-nf-3",
        }),
      ),
      "corr-w4-nf-3",
    );

    expect(closedNf).toBe(missingNf);
    expect(siblingNf).toBe(missingNf);
  });

  it("动态加入 ignore_paths 排除 open/secret 后，search_passages / get_passage_context / get_source_excerpt 立即隐藏", async () => {
    const { app, services } = await setupPassageVault();
    const mcp = await connectMcpInMemory(services);
    cleanups.push({ dir: "", close: mcp.close });

    await jsonReq(app, "PATCH", API_PATHS.SETTINGS_ACCESS_POLICY, {
      passage_exposure: { enabled: true, allowed_dir_prefixes: ["open"] },
    });

    const secretDoc = services.store.getDocumentByRelPath("open/secret/key.md")!;
    expect(secretDoc).toBeDefined();
    const secretPassage = [...(services.store.passages?.iterateAll() ?? [])].find(
      (p) => p.document_id === secretDoc.document.id && p.start_line >= 3,
    )!;
    expect(secretPassage).toBeDefined();

    // 建开放域 + 存档概念（证据指向 open/secret/key.md L3）
    const domainRes = await jsonReq(app, "POST", API_PATHS.DOMAINS, {
      name: "公开实验域",
      linked_doc_ids: [secretDoc.document.id],
    });
    expect(domainRes.status).toBe(200);
    const domainId = (domainRes.json as { domain: { id: string } }).domain.id;
    await jsonReq(app, "PATCH", API_PATHS.SETTINGS_ACCESS_POLICY, {
      mcp_exposure: { allowed_domain_ids: [domainId] },
    });
    const conceptCreated = ConceptWriteResponseSchema.parse(
      (
        await jsonReq(app, "POST", API_PATHS.CONCEPTS, {
          name: "密钥摘录测试概念",
          summary: "验证动态排除后存档摘录不可读取。",
          key_points: ["要点一"],
          domain_ids: [domainId],
          evidence: [
            {
              document_id: secretDoc.document.id,
              relative_path: "open/secret/key.md",
              content_hash: secretDoc.document.content_hash,
              locator: "L3",
              excerpt: "w4needle secret excerpt line inside open secret directory.",
            },
          ],
        })
      ).json,
    );

    // 排除前三路均可见
    const beforeSearch = McpSearchPassagesOutputSchema.parse(
      await mcp.call("search_passages", { query: "secret excerpt", limit: 20 }),
    );
    expect(beforeSearch.items.some((i) => i.relative_path === "open/secret/key.md")).toBe(true);
    const beforeCtx = McpPassageContextOutputSchema.parse(
      await mcp.call("get_passage_context", { passage_id: secretPassage.passage_id }),
    );
    expect(beforeCtx.status).toBe("FOUND");
    const beforeExcerpt = McpGetSourceExcerptOutputSchema.parse(
      await mcp.call("get_source_excerpt", {
        concept_id: conceptCreated.concept.id,
        document_id: secretDoc.document.id,
        locator: "L3",
      }),
    );
    expect(beforeExcerpt.status).toBe("FOUND");

    // 主动加入黑名单排除 open/secret
    const ignoreRes = await jsonReq(app, "POST", API_PATHS.SETTINGS_IGNORE_PATHS, {
      source_root: "default",
      path_prefix: "open/secret",
    });
    expect(ignoreRes.status).toBe(200);

    // 排除后立即不可见：search_passages、get_passage_context、get_source_excerpt 全数收口
    const afterSearch = McpSearchPassagesOutputSchema.parse(
      await mcp.call("search_passages", { query: "secret excerpt", limit: 20 }),
    );
    expect(afterSearch.items.some((i) => i.relative_path === "open/secret/key.md")).toBe(false);
    expect(afterSearch.total).toBe(0);

    const afterCtx = McpPassageContextOutputSchema.parse(
      await mcp.call("get_passage_context", { passage_id: secretPassage.passage_id }),
    );
    assertNotFoundShape(afterCtx);

    const afterExcerpt = McpGetSourceExcerptOutputSchema.parse(
      await mcp.call("get_source_excerpt", {
        concept_id: conceptCreated.concept.id,
        document_id: secretDoc.document.id,
        locator: "L3",
      }),
    );
    assertNotFoundShape(afterExcerpt);

    // 主动排除后 get_concept_evidence 剥离该排除文档的证据条目（无法绕过 get_source_excerpt）
    const afterEvidence = McpGetConceptEvidenceOutputSchema.parse(
      await mcp.call("get_concept_evidence", {
        concept_id: conceptCreated.concept.id,
      }),
    );
    expect(afterEvidence.status).toBe("FOUND");
    if (afterEvidence.status === "FOUND") {
      expect(afterEvidence.evidence).toEqual([]);
      expect(JSON.stringify(afterEvidence)).not.toContain("open/secret/key.md");
      expect(JSON.stringify(afterEvidence)).not.toContain("w4needle secret excerpt");
    }
  });

  it("get_concept_evidence 仅剥离被 ignore_paths 排除的证据，保留同概念下未排除证据", async () => {
    const { app, services } = await setupPassageVault();
    const mcp = await connectMcpInMemory(services);
    cleanups.push({ dir: "", close: mcp.close });

    const guideDoc = services.store.getDocumentByRelPath("open/guide.md")!;
    const secretDoc = services.store.getDocumentByRelPath("open/secret/key.md")!;
    const domainRes = await jsonReq(app, "POST", API_PATHS.DOMAINS, {
      name: "混合证据域",
      linked_doc_ids: [guideDoc.document.id, secretDoc.document.id],
    });
    const domainId = (domainRes.json as { domain: { id: string } }).domain.id;
    await jsonReq(app, "PATCH", API_PATHS.SETTINGS_ACCESS_POLICY, {
      mcp_exposure: { allowed_domain_ids: [domainId] },
    });

    const conceptCreated = ConceptWriteResponseSchema.parse(
      (
        await jsonReq(app, "POST", API_PATHS.CONCEPTS, {
          name: "混合证据概念",
          summary: "包含一条公开证据与一条待排除证据。",
          key_points: ["混合证据"],
          domain_ids: [domainId],
          evidence: [
            {
              document_id: guideDoc.document.id,
              relative_path: "open/guide.md",
              content_hash: guideDoc.document.content_hash,
              locator: "L3",
              excerpt: "w4needle before paragraph in open guide.",
            },
            {
              document_id: secretDoc.document.id,
              relative_path: "open/secret/key.md",
              content_hash: secretDoc.document.content_hash,
              locator: "L3",
              excerpt: "w4needle secret excerpt line inside open secret directory.",
            },
          ],
        })
      ).json,
    );

    const before = McpGetConceptEvidenceOutputSchema.parse(
      await mcp.call("get_concept_evidence", { concept_id: conceptCreated.concept.id }),
    );
    expect(before.status).toBe("FOUND");
    if (before.status === "FOUND") {
      expect(before.evidence).toHaveLength(2);
    }

    await jsonReq(app, "POST", API_PATHS.SETTINGS_IGNORE_PATHS, {
      source_root: "default",
      path_prefix: "open/secret",
    });

    const after = McpGetConceptEvidenceOutputSchema.parse(
      await mcp.call("get_concept_evidence", { concept_id: conceptCreated.concept.id }),
    );
    expect(after.status).toBe("FOUND");
    if (after.status === "FOUND") {
      expect(after.evidence).toHaveLength(1);
      expect(after.evidence[0]?.relative_path).toBe("open/guide.md");
      expect(JSON.stringify(after)).not.toContain("open/secret/key.md");
      expect(JSON.stringify(after)).not.toContain("w4needle secret excerpt");
    }
  });

  it("search_passages 前置过滤（candidatePredicate）：closed/ 存在 >50 条高 BM25 命中时，仍准确返回 open/ 全部 2 条且 total === 2", async () => {
    const vault = createTempVault("cheeses-w4-prefilter-");
    const closedBlocks = Array.from(
      { length: 60 },
      (_, idx) =>
        `w4prefilter w4prefilter w4prefilter w4prefilter closed high bm25 block #${idx + 1}.`,
    ).join("\n\n");
    writeNote(vault.realDir, "closed/flood.md", `# Closed Flood\n\n${closedBlocks}\n`);
    writeNote(
      vault.realDir,
      "open/match.md",
      [
        "# Open Match",
        "",
        "w4prefilter first open passage.",
        "",
        "w4prefilter second open passage.",
        "",
      ].join("\n"),
    );

    const { app, services } = createApp({
      libraryRealDir: vault.realDir,
      watcherEnabled: false,
      authMode: "disabled_local_only",
    });
    await services.system.initializeOnBoot();
    cleanups.push({
      dir: vault.realDir,
      close: () => {
        services.summaryQueue.dispose();
        services.embeddingQueue.dispose();
        if (services.store instanceof SqliteFtsReadModelStore) {
          services.store.close();
        }
        services.collab.close();
      },
    });
    const mcp = await connectMcpInMemory(services);
    cleanups.push({ dir: "", close: mcp.close });

    await jsonReq(app, "PATCH", API_PATHS.SETTINGS_ACCESS_POLICY, {
      passage_exposure: { enabled: true, allowed_dir_prefixes: ["open"] },
    });

    const res = McpSearchPassagesOutputSchema.parse(
      await mcp.call("search_passages", {
        query: "w4prefilter",
        limit: 10,
        offset: 0,
        correlation_id: "corr-w4-prefilter-1",
      }),
    );
    expect(res.total).toBe(2);
    expect(res.truncated).toBe(false);
    expect(res.items).toHaveLength(2);
    expect(res.items.every((item) => item.relative_path === "open/match.md")).toBe(true);

    const paged = McpSearchPassagesOutputSchema.parse(
      await mcp.call("search_passages", {
        query: "w4prefilter",
        limit: 1,
        offset: 0,
        correlation_id: "corr-w4-prefilter-2",
      }),
    );
    expect(paged.total).toBe(2);
    expect(paged.truncated).toBe(true);
    expect(paged.items).toHaveLength(1);
  });

  it("条件化 L1 缺口投影：全开放引用在 l1 下透出而在 l0 下省略；含越权/排除/成员私有引用的缺口整条剥离", async () => {
    const vault = createTempVault("cheeses-w4-l1-gaps-");
    writeNote(vault.realDir, "open/main.md", "# Main\n\nw4gapkey 主段内容用于摘要与缺口测试。\n");
    writeNote(
      vault.realDir,
      "open/partner.md",
      "# Partner\n\n开放协作文档内容，全开放组应可透出。\n",
    );
    writeNote(
      vault.realDir,
      "open/excluded-sub/note.md",
      "# Excluded Sub\n\n命中排除目录的文档不得泄露缺口。\n",
    );
    writeNote(
      vault.realDir,
      "open/member-priv.md",
      "# Member Private\n\n成员私有文档不得在 MCP 缺口中泄露。\n",
    );
    writeNote(
      vault.realDir,
      "closed/hidden.md",
      "# Closed Hidden\n\n未开放目录文档不得在 MCP 缺口中泄露。\n",
    );

    const { app, services } = createApp({
      libraryRealDir: vault.realDir,
      watcherEnabled: false,
      authMode: "disabled_local_only",
    });
    await services.system.initializeOnBoot();
    cleanups.push({
      dir: vault.realDir,
      close: () => {
        services.summaryQueue.dispose();
        services.embeddingQueue.dispose();
        services.vectors.close();
        if (services.store instanceof SqliteFtsReadModelStore) {
          services.store.close();
        }
        services.collab.close();
      },
    });
    const mcp = await connectMcpInMemory(services);
    cleanups.push({ dir: "", close: mcp.close });

    services.ai.updateAiModels({
      overrides: {
        summary: { base_url: "http://127.0.0.1:11434/v1", model: "qwen2.5:7b", api_key: "" },
      },
    });
    services.summaryConsent.enable(LOCAL_OWNER_AUTH_CONTEXT, { local_dir_prefixes: ["open"] });
    await jsonReq(app, "PATCH", API_PATHS.SETTINGS_ACCESS_POLICY, {
      passage_exposure: { enabled: true, allowed_dir_prefixes: ["open"] },
    });

    const mainDoc = services.store.getDocumentByRelPath("open/main.md")!;
    const partnerDoc = services.store.getDocumentByRelPath("open/partner.md")!;
    const excludedDoc = services.store.getDocumentByRelPath("open/excluded-sub/note.md")!;
    const memberDoc = services.store.getDocumentByRelPath("open/member-priv.md")!;
    const closedDoc = services.store.getDocumentByRelPath("closed/hidden.md")!;

    const mainPassage = [...(services.store.passages?.iterateAll() ?? [])].find(
      (p) => p.document_id === mainDoc.document.id && p.start_line >= 3,
    )!;
    const summaryOps = new VectorsSummaryOps(services.vectors);
    summaryOps.upsertSummary({
      passageId: mainPassage.passage_id,
      documentId: mainDoc.document.id,
      contentHash: mainDoc.document.content_hash,
      passageHash: mainPassage.passage_hash,
      startLine: mainPassage.start_line,
      endLine: mainPassage.end_line,
      modelId: "qwen2.5:7b",
      promptVer: SUMMARY_PROMPT_VERSION,
      piiPolicyHash: computePiiPolicyHash(services.localSecurity.getPiiConfig()),
      l0Text: "w4gapkey 主段 L0 摘要",
      l1Facts: ["事实一：支持条件化缺口投影"],
      status: "ready",
    });

    const libraryId = resolveBoundLibraryId(services.collab) ?? "default";
    const evIdFor = (docId: string) => {
      const row = services.collab.db
        .prepare(
          "SELECT evidence_id FROM evidence_records WHERE library_id = ? AND document_id = ? ORDER BY start_line DESC LIMIT 1",
        )
        .get(libraryId, docId) as { evidence_id: string } | undefined;
      expect(row).toBeDefined();
      return row!.evidence_id;
    };
    const mainEv = evIdFor(mainDoc.document.id);
    const partnerEv = evIdFor(partnerDoc.document.id);
    const excludedEv = evIdFor(excludedDoc.document.id);
    const memberEv = evIdFor(memberDoc.document.id);
    const closedEv = evIdFor(closedDoc.document.id);
    const now = new Date().toISOString();

    const insertGapGroup = (groupId: string, reason: string, memberEvIds: readonly string[]) => {
      services.collab.db
        .prepare(
          `INSERT INTO evidence_groups (
             group_id, library_id, topic, target_ref, rationale, status, status_reason,
             analysis_status, analysis_reason, model_id, prompt_ver, input_set_hash,
             output_ver, created_at, updated_at
           ) VALUES (?, ?, ?, ?, '组理由', 'stale', ?, 'pending', '', '', '', '', '', ?, ?)`,
        )
        .run(groupId, libraryId, `${groupId}-topic`, mainEv, reason, now, now);
      for (const evId of memberEvIds) {
        services.collab.db
          .prepare(
            "INSERT INTO evidence_group_members (group_id, library_id, evidence_id) VALUES (?, ?, ?)",
          )
          .run(groupId, libraryId, evId);
      }
    };

    insertGapGroup("eg-w4-open", "OPEN_GAP_REASON", [mainEv, partnerEv]);
    insertGapGroup("eg-w4-closed", "CLOSED_GAP_SECRET", [mainEv, closedEv]);
    insertGapGroup("eg-w4-member", "MEMBER_GAP_SECRET", [mainEv, memberEv]);
    insertGapGroup("eg-w4-excluded", "EXCLUDED_GAP_SECRET", [mainEv, excludedEv]);

    await jsonReq(app, "POST", API_PATHS.SETTINGS_IGNORE_PATHS, {
      source_root: "default",
      path_prefix: "open/excluded-sub",
    });

    // ignore-paths 会触发重扫，故在重扫后将 open/member-priv.md 标为成员私有文档
    const currentMemberDoc = services.store.getDocumentById(memberDoc.document.id)!;
    services.store.setRuntimeDocument({
      ...currentMemberDoc,
      document: { ...currentMemberDoc.document, author_user_id: "user-bob" },
    });
    expect(services.store.getDocumentById(memberDoc.document.id)?.document.author_user_id).toBe(
      "user-bob",
    );

    const l0Res = McpSearchPassagesOutputSchema.parse(
      await mcp.call("search_passages", { query: "w4gapkey", detail_level: "l0", limit: 10 }),
    );
    expect(l0Res.items).toHaveLength(1);
    expect(l0Res.items[0]?.l1_gaps).toBeUndefined();

    const l1Res = McpSearchPassagesOutputSchema.parse(
      await mcp.call("search_passages", { query: "w4gapkey", detail_level: "l1", limit: 10 }),
    );
    expect(l1Res.items).toHaveLength(1);
    const gaps = l1Res.items[0]?.l1_gaps ?? [];
    expect(gaps.map((g) => g.summary)).toEqual(["OPEN_GAP_REASON"]);
    const serialized = JSON.stringify(l1Res);
    expect(serialized).not.toContain("CLOSED_GAP_SECRET");
    expect(serialized).not.toContain("MEMBER_GAP_SECRET");
    expect(serialized).not.toContain("EXCLUDED_GAP_SECRET");
    expect(serialized).not.toContain("closed/hidden.md");
    expect(serialized).not.toContain("open/member-priv.md");
    expect(serialized).not.toContain("open/excluded-sub/note.md");

    const policy = services.store.getAccessPolicyState().access_policy;
    const ignores = services.store.getOntology().ignore_paths;
    const directSummary = services.summaryProjection.getMcpPassageSummary(
      mainPassage.passage_id,
      "l1",
      (_rel, docId) =>
        isPassageDocAuthorizedForMcp(
          services.store.getDocumentById(docId)?.document,
          policy,
          ignores,
        ),
    );
    expect(directSummary?.l1_gaps.map((g) => g.summary)).toEqual(["OPEN_GAP_REASON"]);
  });

  it("POST /api/mcp/preview-query：Owner 与真实 MCP 口径一致、关闭立即归零、AI consumer/非 Owner 401/403", async () => {
    const { app, services, bootstrapToken } = await setupPassageVault({ authMode: "required" });
    const mcp = await connectMcpInMemory(services);
    cleanups.push({ dir: "", close: mcp.close });

    // 引导 Owner + 创建 contributor 账号
    const bootRes = await app.request(API_PATHS.AUTH_BOOTSTRAP_OWNER, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        bootstrap_token: bootstrapToken,
        username: "owner-w4",
        password: "OwnerPassword123!",
        name: "Owner W4",
      }),
    });
    expect(bootRes.status).toBe(200);
    const ownerCookie = bootRes.headers.get("set-cookie")?.split(";")[0] ?? "";

    const syncRes = await jsonReq(
      app,
      "POST",
      API_PATHS.ORG_SYNC,
      { format: "json", payload: [{ name: "Member W4", employee_code: "W401" }] },
      { cookie: ownerCookie },
    );
    expect(syncRes.status).toBe(200);
    const usersJson = (
      await jsonReq(app, "GET", API_PATHS.ORG_USERS, undefined, {
        cookie: ownerCookie,
      })
    ).json as { users: Array<{ user_id: string; name: string }> };
    const memberId = usersJson.users.find((u) => u.name === "Member W4")!.user_id;

    await jsonReq(
      app,
      "POST",
      API_PATHS.ORG_ACCOUNTS,
      {
        user_id: memberId,
        username: "contrib-w4",
        password: "MemberPassword123!",
        system_role: "contributor",
      },
      { cookie: ownerCookie },
    );
    const contribLogin = await app.request(API_PATHS.AUTH_LOGIN, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ username: "contrib-w4", password: "MemberPassword123!" }),
    });
    expect(contribLogin.status).toBe(200);
    const contribCookie = contribLogin.headers.get("set-cookie")?.split(";")[0] ?? "";

    // 扫描笔记入库 + 开启 open 暴露 + 排除 open/secret
    await jsonReq(app, "POST", API_PATHS.LIBRARY_SCAN, undefined, { cookie: ownerCookie });
    await jsonReq(
      app,
      "PATCH",
      API_PATHS.SETTINGS_ACCESS_POLICY,
      { passage_exposure: { enabled: true, allowed_dir_prefixes: ["open"] } },
      { cookie: ownerCookie },
    );
    await jsonReq(
      app,
      "POST",
      API_PATHS.SETTINGS_IGNORE_PATHS,
      { source_root: "default", path_prefix: "open/secret" },
      { cookie: ownerCookie },
    );

    // 匿名 / 仅持 Bearer（AI consumer，无 Owner 会话）→ 401
    const anonRes = await jsonReq(app, "POST", API_PATHS.MCP_PREVIEW_QUERY, { query: "w4needle" });
    expect(anonRes.status).toBe(401);

    const bearerOnlyRes = await jsonReq(
      app,
      "POST",
      API_PATHS.MCP_PREVIEW_QUERY,
      { query: "w4needle" },
      { authorization: "Bearer dummy-ai-consumer-token" },
    );
    expect(bearerOnlyRes.status).toBe(401);

    // contributor（非 Owner）→ 403 ROLE_FORBIDDEN
    const contribRes = await jsonReq(
      app,
      "POST",
      API_PATHS.MCP_PREVIEW_QUERY,
      { query: "w4needle" },
      { cookie: contribCookie },
    );
    expect(contribRes.status).toBe(403);
    expect(ApiErrorEnvelopeSchema.parse(contribRes.json).error.code).toBe("ROLE_FORBIDDEN");

    // Owner 试查：与真实 MCP search_passages 授权/排除/降级口径完全一致
    const previewRes = await jsonReq(
      app,
      "POST",
      API_PATHS.MCP_PREVIEW_QUERY,
      { query: "w4needle", detail_level: "l1", limit: 20 },
      { cookie: ownerCookie },
    );
    expect(previewRes.status).toBe(200);
    const preview = McpPreviewQueryResponseSchema.parse(previewRes.json);
    const realMcp = McpSearchPassagesOutputSchema.parse(
      await mcp.call("search_passages", { query: "w4needle", detail_level: "l1", limit: 20 }),
    );
    expect(preview.enabled).toBe(true);
    expect(preview.allowed_dir_prefixes).toEqual(["open"]);
    expect(preview.total).toBe(realMcp.total);
    expect(preview.truncated).toBe(realMcp.truncated);
    expect(preview.recall_route).toBe(realMcp.recall_route);
    expect(preview.degraded_reason).toBe(realMcp.degraded_reason);
    expect(preview.items.map((i) => i.passage_id)).toEqual(realMcp.items.map((i) => i.passage_id));
    expect(preview.items.every((i) => i.relative_path === "open/guide.md")).toBe(true);

    // 关闭 passage_exposure 后立即返回 enabled: false, items: []
    await jsonReq(
      app,
      "PATCH",
      API_PATHS.SETTINGS_ACCESS_POLICY,
      { passage_exposure: { enabled: false } },
      { cookie: ownerCookie },
    );
    const disabledPreviewRes = await jsonReq(
      app,
      "POST",
      API_PATHS.MCP_PREVIEW_QUERY,
      { query: "w4needle", detail_level: "l1", limit: 20 },
      { cookie: ownerCookie },
    );
    expect(disabledPreviewRes.status).toBe(200);
    const disabledPreview = McpPreviewQueryResponseSchema.parse(disabledPreviewRes.json);
    expect(disabledPreview.enabled).toBe(false);
    expect(disabledPreview.items).toEqual([]);
    expect(disabledPreview.total).toBe(0);
  });
});
