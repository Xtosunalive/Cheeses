import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import {
  type ConceptWriteResponse,
  ConceptWriteResponseSchema,
  GetAccessPolicyResponseSchema,
  UpdateAccessPolicyResponseSchema,
} from "@cheeses/shared";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { afterEach, describe, expect, it } from "vitest";
import { createTempVault } from "../../../../vitest.setup.js";
import { createApp } from "../../src/app.js";
import { SqliteFtsReadModelStore } from "../../src/core/sqlite-store.js";

/**
 * v1.3 访问策略 HTTP API 全链镜像单测（契约 07 §2.1/§2.2，v1.3.md §3.1 L3 / AC-R13-01/05/06）：
 * - GET/PATCH `SETTINGS_ACCESS_POLICY`（LocalOwner + `.strict()` + Command 5 道关卡、
 *   部分更新字段级合并、VAL-07 校验分支、不递增 ontology_version）；
 * - AI 与 MCP 正交解耦：AI 允许「面试/」+ MCP 不勾「面试」域 → AI 发现 200、
 *   MCP `total=0` 且按 ID 查 `NOT_FOUND`（零泄露）；
 * - 范围外不传 `one_time_consent` 必 `403 AI_CONSENT_REQUIRED`；传 `true` 执行且
 *   `ontology.yaml` 零改写 + 审计落账；
 * - 删自定义域同步从 `mcp_exposure.allowed_domain_ids` 清理。
 * 全部夹具跑 `os.tmpdir()`，模型端点指向本回环临时 mock（绝不外呼）。
 */

const openStores: SqliteFtsReadModelStore[] = [];
const openServers: http.Server[] = [];

afterEach(async () => {
  for (const store of openStores.splice(0)) {
    store.close();
  }
  for (const server of openServers.splice(0)) {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

function writeVaultFile(vaultDir: string, relPath: string, content: string): void {
  const abs = path.join(vaultDir, relPath);
  fs.mkdirSync(path.dirname(abs), { recursive: true });
  fs.writeFileSync(abs, content, "utf8");
}

async function jsonRequest(
  app: ReturnType<typeof createApp>["app"],
  method: string,
  urlPath: string,
  body?: unknown,
): Promise<{ status: number; json: unknown }> {
  const init: RequestInit = { method };
  if (body !== undefined) {
    init.headers = { "content-type": "application/json" };
    init.body = JSON.stringify(body);
  }
  const res = await app.request(urlPath, init);
  return { status: res.status, json: await res.json() };
}

/** 本回环 OpenAI 形态 mock（返回空提案；端口随机，绝不外呼）。 */
async function startLoopbackMock(): Promise<string> {
  const server = http.createServer((req, res) => {
    let body = "";
    req.on("data", (chunk: Buffer) => {
      body += chunk.toString();
    });
    req.on("end", () => {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(
        JSON.stringify({
          choices: [
            {
              message: {
                role: "assistant",
                content: JSON.stringify({ concepts: [], relations: [], clusters: [] }),
              },
            },
          ],
        }),
      );
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  openServers.push(server);
  const address = server.address();
  if (address === null || typeof address === "string") {
    throw new Error("mock server did not bind a port");
  }
  return `http://127.0.0.1:${address.port}/v1`;
}

/** 种子：面试/ 目录一篇文档 + 「面试域」自定义域 + 一个挂在面试域的已确认概念。 */
async function seedInterviewWorld() {
  const vault = createTempVault("cheeses-access-policy-");
  writeVaultFile(vault.realDir, "面试/算法/a.md", "# 算法笔记\n\n提及 [[算法概念]]。\n");
  writeVaultFile(vault.realDir, "其他/b.md", "# 其他笔记\n\n正文。\n");
  const { app, services } = createApp({ libraryRealDir: vault.realDir, watcherEnabled: false });
  await services.system.initializeOnBoot();
  if (services.store instanceof SqliteFtsReadModelStore) {
    openStores.push(services.store);
  }
  const docRes = (await jsonRequest(app, "GET", "/api/documents/tree")).json as {
    items: Array<{ id: string; relative_path: string }>;
  };
  const interviewDoc = docRes.items.find((d) => d.relative_path === "面试/算法/a.md")!;
  const domainRes = await jsonRequest(app, "POST", "/api/domains", {
    name: "面试域",
    linked_doc_ids: [interviewDoc.id],
    linked_dir_prefixes: [],
  });
  expect(domainRes.status).toBe(200);
  const domainId = (domainRes.json as { domain: { id: string } }).domain.id;
  const conceptRes = await jsonRequest(app, "POST", "/api/concepts", {
    name: "算法概念",
    summary: "面试域中的算法概念。",
    key_points: ["要点一"],
    domain_ids: [domainId],
  });
  expect(conceptRes.status).toBe(200);
  const conceptId = (conceptRes.json as ConceptWriteResponse).concept.id;
  return { app, services, vault, domainId, conceptId, interviewDocId: interviewDoc.id };
}

async function connectMcpClient(services: ReturnType<typeof createApp>["services"]) {
  const server = services.mcp.buildToolServer("mcp_stdio");
  const client = new Client({ name: "vitest-access-policy", version: "0.0.0" });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await server.connect(serverTransport);
  await client.connect(clientTransport);
  return {
    client,
    close: () => client.close().then(() => server.close()),
  };
}

describe("GET/PATCH /api/settings/access-policy（契约 07 §2.1/§2.2）", () => {
  it("GET 新库返回全空 Fail-Closed 策略与 migrated_from_legacy=false", async () => {
    const vault = createTempVault("cheeses-ap-get-");
    writeVaultFile(vault.realDir, "notes/a.md", "# A\n\n正文。\n");
    const { app, services } = createApp({ libraryRealDir: vault.realDir, watcherEnabled: false });
    await services.system.initializeOnBoot();
    if (services.store instanceof SqliteFtsReadModelStore) {
      openStores.push(services.store);
    }
    const res = await jsonRequest(app, "GET", "/api/settings/access-policy");
    expect(res.status).toBe(200);
    const parsed = GetAccessPolicyResponseSchema.parse(res.json);
    expect(parsed.access_policy).toEqual({
      ai_processing: { allowed_dir_prefixes: [], allowed_doc_ids: [] },
      mcp_exposure: { allowed_domain_ids: [] },
    });
    expect(parsed.migrated_from_legacy).toBe(false);
    expect(parsed.ontology_version).toBeGreaterThanOrEqual(1);
  });

  it("PATCH 字段级部分更新 + 原子写盘 + 不递增 ontology_version + 同事务重算门禁列", async () => {
    const { app, services, vault, interviewDocId } = await seedInterviewWorld();
    const before = GetAccessPolicyResponseSchema.parse(
      (await jsonRequest(app, "GET", "/api/settings/access-policy")).json,
    );
    const res = await jsonRequest(app, "PATCH", "/api/settings/access-policy", {
      ai_processing: { allowed_dir_prefixes: ["面试"] },
    });
    expect(res.status).toBe(200);
    const parsed = UpdateAccessPolicyResponseSchema.parse(res.json);
    expect(parsed.access_policy.ai_processing.allowed_dir_prefixes).toEqual(["面试"]);
    // 未提供的子块保持不变（字段级合并）
    expect(parsed.access_policy.mcp_exposure).toEqual(before.access_policy.mcp_exposure);
    // 不递增 ontology_version（契约 06 §四：策略修改非 +1 触发项）
    expect(parsed.ontology_version).toBe(before.ontology_version);

    // 真身落盘：access_policy 写入 ontology.yaml
    const disk = fs.readFileSync(path.join(vault.realDir, "ontology/ontology.yaml"), "utf8");
    expect(disk).toContain("access_policy");
    expect(disk).toContain("allowed_dir_prefixes");

    // 同事务重算：面试/ 文档 ai_batch_allowed=1，其他/ 文档保持 0
    const interviewDoc = services.store.getDocumentById(interviewDocId);
    expect(interviewDoc?.ai_batch_allowed).toBe(1);
    const otherDoc = services.store.getDocumentByRelPath("其他/b.md");
    expect(otherDoc?.ai_batch_allowed ?? 0).toBe(0);
  });

  it("VAL-07 校验分支：穿越/绝对路径/系统硬排除目录/默认域/未知域/未知文档 一律 422；strict 未知字段 422", async () => {
    const { app, services } = await seedInterviewWorld();
    const cases: Array<[string, unknown]> = [
      ["目录穿越", { ai_processing: { allowed_dir_prefixes: ["../escape"] } }],
      ["绝对路径", { ai_processing: { allowed_dir_prefixes: ["/etc/passwd"] } }],
      ["系统硬排除目录", { ai_processing: { allowed_dir_prefixes: ["concepts"] } }],
      ["隐藏目录段", { ai_processing: { allowed_dir_prefixes: [".obsidian/x"] } }],
      [
        "MCP 默认域",
        { mcp_exposure: { allowed_domain_ids: ["d0000001-0000-4000-8000-000000000001"] } },
      ],
      ["MCP 未知域", { mcp_exposure: { allowed_domain_ids: ["d-ghost"] } }],
      ["未知文档引用", { ai_processing: { allowed_doc_ids: ["doc-ghost"] } }],
      ["strict 未知字段", { unexpected: true }],
    ];
    for (const [label, body] of cases) {
      const res = await jsonRequest(app, "PATCH", "/api/settings/access-policy", body);
      expect(res.status, label).toBe(422);
    }
    void services;
  });

  it("AI 与 MCP 正交：AI 允许「面试/」+ MCP 不勾「面试」域 → AI 发现 200、MCP total=0 且按 ID 查 NOT_FOUND", async () => {
    const { app, services, conceptId, interviewDocId } = await seedInterviewWorld();
    // AI 允许「面试/」，MCP 不勾任何域
    const patchRes = await jsonRequest(app, "PATCH", "/api/settings/access-policy", {
      ai_processing: { allowed_dir_prefixes: ["面试"] },
      mcp_exposure: { allowed_domain_ids: [] },
    });
    expect(patchRes.status).toBe(200);

    // 模型端点配置为本回环 mock（AI 发现 200；候选零产出）
    const baseUrl = await startLoopbackMock();
    services.ai.updateAiModels({
      default_model: { base_url: baseUrl, model: "mock-model", api_key: "sk-local-mock" },
    });
    const runRes = await jsonRequest(app, "POST", "/api/ai/discovery/run", {
      scope: "document",
      document_id: interviewDocId,
      force: true,
    });
    expect(runRes.status).toBe(200);

    // MCP 同一概念：total=0 且按 ID 查 NOT_FOUND（越权与不存在同形，零存在性泄露）
    const mcp = await connectMcpClient(services);
    try {
      const search = (await mcp.client.callTool({
        name: "search_concepts",
        arguments: { query: "算法概念", limit: 50, offset: 0 },
      })) as { structuredContent?: { total: number; concepts: unknown[] } };
      expect(search.structuredContent?.total).toBe(0);
      expect(search.structuredContent?.concepts).toHaveLength(0);
      const byId = (await mcp.client.callTool({
        name: "get_concept",
        arguments: { concept_id: conceptId },
      })) as { structuredContent?: { status: string } };
      expect(byId.structuredContent?.status).toBe("NOT_FOUND");
    } finally {
      await mcp.close();
    }
  });

  it("范围外不传 one_time_consent 必 403 AI_CONSENT_REQUIRED（HTTP 全链 0 出网）", async () => {
    const { app, services, interviewDocId } = await seedInterviewWorld();
    // 允许范围收窄为 其他/（面试/ 一律范围外），配置云端形态端点（策略门先拦，无网络调用）
    await jsonRequest(app, "PATCH", "/api/settings/access-policy", {
      ai_processing: { allowed_dir_prefixes: ["其他"] },
    });
    services.ai.updateAiModels({
      default_model: {
        base_url: "https://cloud.example.com/v1",
        model: "mock-model",
        api_key: "sk-unreachable",
      },
    });
    const res = await jsonRequest(app, "POST", "/api/ai/discovery/run", {
      scope: "document",
      document_id: interviewDocId,
    });
    expect(res.status).toBe(403);
    const envelope = res.json as { error: { code: string; remediation?: string } };
    expect(envelope.error.code).toBe("AI_CONSENT_REQUIRED");
    expect(envelope.error.remediation).toContain("仅本次分析");
    // 审计零 llm_call 落账（0 出网）
    const audits = services.store.listRecentAuditLogs(50);
    expect(audits.some((log) => log.category === "llm_call" && log.operation === "discovery")).toBe(
      false,
    );
  });

  it("one_time_consent=true HTTP 全链放行：执行成功、审计落账、ontology.yaml 零改写", async () => {
    const { app, services, vault, interviewDocId } = await seedInterviewWorld();
    await jsonRequest(app, "PATCH", "/api/settings/access-policy", {
      ai_processing: { allowed_dir_prefixes: ["其他"] },
    });
    const ontologyAbs = path.join(vault.realDir, "ontology/ontology.yaml");
    const ontologyBefore = fs.readFileSync(ontologyAbs, "utf8");
    // 0.0.0.0 形态端点：classifyEgress 判 cloud_api（防 SSRF——0.0.0.0 绝不当本机放行），
    // 因此范围外文档先 403 门禁；带 one_time_consent 后本次执行真实打到达的回环 mock。
    const cloudFormUrl = (await startLoopbackMock()).replace("http://127.0.0.1", "http://0.0.0.0");
    services.ai.updateAiModels({
      default_model: { base_url: cloudFormUrl, model: "mock-model", api_key: "sk-local-mock" },
    });
    // 未带确认：403（0 出网）
    const refused = await jsonRequest(app, "POST", "/api/ai/discovery/run", {
      scope: "document",
      document_id: interviewDocId,
    });
    expect(refused.status).toBe(403);
    expect((refused.json as { error: { code: string } }).error.code).toBe("AI_CONSENT_REQUIRED");

    // 带确认：单次放行执行成功 + 审计落账 + 策略真身零改写
    const res = await jsonRequest(app, "POST", "/api/ai/discovery/run", {
      scope: "document",
      document_id: interviewDocId,
      one_time_consent: true,
    });
    expect(res.status).toBe(200);
    const consentAudit = services.store
      .listRecentAuditLogs(50)
      .find((log) => log.detail_summary.includes("单次确认"));
    expect(consentAudit?.ref_ids).toContain(interviewDocId);
    expect(fs.readFileSync(ontologyAbs, "utf8")).toBe(ontologyBefore);
  });

  it("删自定义域同步从 mcp_exposure.allowed_domain_ids 清理", async () => {
    const { app, services, domainId } = await seedInterviewWorld();
    // 勾选开放
    const patchRes = await jsonRequest(app, "PATCH", "/api/settings/access-policy", {
      mcp_exposure: { allowed_domain_ids: [domainId] },
    });
    expect(patchRes.status).toBe(200);
    expect(
      services.store.getAccessPolicyState().access_policy.mcp_exposure.allowed_domain_ids,
    ).toEqual([domainId]);

    // 删除该域 → access_policy 自动清理，且再次 PATCH 该域 ID 直接 422（域已不存在）
    const deleteRes = await jsonRequest(app, "DELETE", `/api/domains/${domainId}`);
    expect(deleteRes.status).toBe(200);
    expect(
      services.store.getAccessPolicyState().access_policy.mcp_exposure.allowed_domain_ids,
    ).toEqual([]);
    const rePatch = await jsonRequest(app, "PATCH", "/api/settings/access-policy", {
      mcp_exposure: { allowed_domain_ids: [domainId] },
    });
    expect(rePatch.status).toBe(422);
  });
});
