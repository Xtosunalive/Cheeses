import fs from "node:fs";
import path from "node:path";
import { DEFAULT_DOMAIN_ID, type DocumentDetailResponse } from "@cheeses/shared";
import { afterEach, describe, expect, it } from "vitest";
import { createTempVault } from "../../../../vitest.setup.js";
import { createApp } from "../../src/app.js";
import { SqliteFtsReadModelStore } from "../../src/core/sqlite-store.js";

/**
 * v1.3 文档详情「所属知识域」与 AI 策略投影 HTTP 全链镜像单测（契约 07 §2.2 / §三.9，
 * v1.3.md §3.1 L3 / AC-R13-04/06）：
 * - `GET /api/documents/:id` 返回 `resolved_domains[]`（逐域 id/name/color/is_default/
 *   reasons[]，来源短词固定优先级 linked_doc → linked_dir → source_tag → concept_ref）
 *   与 `ai_policy_decision`（云端口径 ai.interactive：allow / confirm / deny）；
 * - 零命中 → `resolved_domains: []`（前端显「未归类」，默认域不虚报命中）；
 * - 默认域仅当有 concept_ref 等真实命中才出现；
 * - 扫描摘要 `pending_count` 与隔离谓词同口径（ADR-071 ②，v1.2.3 红队观察项收口）；
 * - 零过期缓存：改概念归属域后详情实时反映（不依赖投影列联动刷新）。
 * 全部夹具跑 `os.tmpdir()`。
 */

const openStores: SqliteFtsReadModelStore[] = [];

afterEach(() => {
  for (const store of openStores.splice(0)) {
    store.close();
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

async function seedDocumentWorld() {
  const vault = createTempVault("cheeses-doc-domains-");
  writeVaultFile(
    vault.realDir,
    "面试/算法/a.md",
    "---\ntags:\n  - 架构\n---\n\n# 算法笔记\n\n提及 [[算法概念]]。\n",
  );
  writeVaultFile(vault.realDir, "未归类笔记.md", "# 根目录笔记\n\n无域命中正文。\n");
  const { app, services } = createApp({ libraryRealDir: vault.realDir, watcherEnabled: false });
  await services.system.initializeOnBoot();
  if (services.store instanceof SqliteFtsReadModelStore) {
    openStores.push(services.store);
  }
  // 双通道域：手工挂载本文档（linked_doc）+ 标签规则（match_tags 架构）+ 目录规则（面试/）
  const domainRes = await jsonRequest(app, "POST", "/api/domains", {
    name: "面试域",
    color: "pink",
    match_tags: ["架构"],
    linked_dir_prefixes: ["面试"],
  });
  expect(domainRes.status).toBe(200);
  const domain = (domainRes.json as { domain: { id: string } }).domain;
  const treeRes = (await jsonRequest(app, "GET", "/api/documents/tree")).json as {
    items: Array<{ id: string; relative_path: string }>;
  };
  const interviewDoc = treeRes.items.find((d) => d.relative_path === "面试/算法/a.md")!;
  const rootDoc = treeRes.items.find((d) => d.relative_path === "未归类笔记.md")!;
  // 手工挂载（linked_doc）：同域同时命中标签/目录规则 → reasons[0] 必为 linked_doc
  const patchRes = await jsonRequest(app, "PATCH", `/api/domains/${domain.id}`, {
    linked_doc_ids: [interviewDoc.id],
  });
  expect(patchRes.status).toBe(200);
  // 已确认概念挂在面试域且证据指向本文档（concept_ref 通道）
  const conceptRes = await jsonRequest(app, "POST", "/api/concepts", {
    name: "算法概念",
    summary: "算法域概念。",
    key_points: ["要点一"],
    tags: [],
    properties: {},
    domain_ids: [domain.id],
    evidence: [
      {
        document_id: interviewDoc.id,
        relative_path: "面试/算法/a.md",
        content_hash: interviewDoc.id,
        locator: "L5",
        excerpt: "提及 [[算法概念]]。",
      },
    ],
  });
  expect(conceptRes.status).toBe(200);
  await services.documents.runSyncedScan("manual_calibrate");
  return { app, services, vault, domain, interviewDocId: interviewDoc.id, rootDocId: rootDoc.id };
}

describe("GET /api/documents/:id 的 resolved_domains 与 ai_policy_decision（ADR-073）", () => {
  it("逐域命中明细与固定来源短词优先级：linked_doc 最先（其后 linked_dir → source_tag → concept_ref）", async () => {
    const { app, domain, interviewDocId } = await seedDocumentWorld();
    const res = await jsonRequest(app, "GET", `/api/documents/${interviewDocId}`);
    expect(res.status).toBe(200);
    const detail = res.json as DocumentDetailResponse;
    expect(detail.resolved_domains).toHaveLength(1);
    const hit = detail.resolved_domains[0]!;
    expect(hit.id).toBe(domain.id);
    expect(hit.name).toBe("面试域");
    expect(hit.color).toBe("pink");
    expect(hit.is_default).toBe(false);
    const kinds = hit.reasons.map((reason) => reason.kind);
    // 同域四通道齐命中：固定优先级 linked_doc → linked_dir → source_tag → concept_ref
    expect(kinds).toEqual(["linked_doc", "linked_dir", "source_tag", "concept_ref"]);
    // 前端域行来源短词取 reasons[0]：手工挂载行必须显「挂载」（带移出钮的唯一行）
    expect(hit.reasons[0]?.kind).toBe("linked_doc");
    expect(hit.reasons[0]?.detail).toBe("手工挂载本文档");
    const byKind = new Map(hit.reasons.map((reason) => [reason.kind, reason]));
    expect(byKind.get("linked_dir")?.detail).toBe("面试/");
    expect(byKind.get("source_tag")?.detail).toBe("#架构");
    expect(byKind.get("concept_ref")?.detail).toContain("算法概念");
  });

  it("ai_policy_decision 云端口径：白名单 allow / 范围外 confirm / 黑名单 deny", async () => {
    const { app, interviewDocId, rootDocId } = await seedDocumentWorld();
    // 白名单允许 面试/
    await jsonRequest(app, "PATCH", "/api/settings/access-policy", {
      ai_processing: { allowed_dir_prefixes: ["面试"] },
    });
    const allowed = (await jsonRequest(app, "GET", `/api/documents/${interviewDocId}`))
      .json as DocumentDetailResponse;
    expect(allowed.ai_policy_decision.decision).toBe("allow");

    // 收窄白名单到 其他/ → 面试/ 文档范围外 confirm（前端据此就地弹单次确认框）
    await jsonRequest(app, "PATCH", "/api/settings/access-policy", {
      ai_processing: { allowed_dir_prefixes: ["其他"] },
    });
    const confirmed = (await jsonRequest(app, "GET", `/api/documents/${interviewDocId}`))
      .json as DocumentDetailResponse;
    expect(confirmed.ai_policy_decision.decision).toBe("confirm");
    expect(confirmed.ai_policy_decision.reasons.length).toBeGreaterThan(0);

    // 黑名单目录 → deny（硬拦截预告，绝不弹确认窗）
    await jsonRequest(app, "POST", "/api/settings/ignore-paths", { path_prefix: "面试" });
    const denied = (await jsonRequest(app, "GET", `/api/documents/${interviewDocId}`))
      .json as DocumentDetailResponse;
    expect(denied.ai_policy_decision.decision).toBe("deny");

    void rootDocId;
  });

  it("零命中文档 resolved_domains=[]（前端显「未归类」）；默认域仅随 concept_ref 真实命中出现", async () => {
    const { app, rootDocId, domain } = await seedDocumentWorld();
    const detail = (await jsonRequest(app, "GET", `/api/documents/${rootDocId}`))
      .json as DocumentDetailResponse;
    // 根目录笔记零命中：不虚报默认域命中（列表投影的默认域兜底仅存在于 resolved_domain_ids 列）
    expect(detail.resolved_domains).toEqual([]);

    // 概念挂入默认域并引用本文档 → 默认域以 concept_ref 真实命中出现（is_default=true）
    const conceptRes = await jsonRequest(app, "POST", "/api/concepts", {
      name: "默认域概念",
      summary: "挂在默认域的概念。",
      key_points: ["要点一"],
      tags: [],
      properties: {},
      domain_ids: [DEFAULT_DOMAIN_ID],
      evidence: [
        {
          document_id: rootDocId,
          relative_path: "未归类笔记.md",
          content_hash: "sha256:root",
          locator: "L3",
          excerpt: "无域命中正文。",
        },
      ],
    });
    expect(conceptRes.status).toBe(200);
    void domain;
    const after = (await jsonRequest(app, "GET", `/api/documents/${rootDocId}`))
      .json as DocumentDetailResponse;
    expect(after.resolved_domains).toHaveLength(1);
    const defaultHit = after.resolved_domains[0]!;
    expect(defaultHit.is_default).toBe(true);
    expect(defaultHit.id).toBe(DEFAULT_DOMAIN_ID);
    expect(defaultHit.reasons[0]?.kind).toBe("concept_ref");
  });

  it("零过期缓存：改概念归属域后详情实时反映（无需重建索引）", async () => {
    const { app, services, interviewDocId, domain } = await seedDocumentWorld();
    const before = (await jsonRequest(app, "GET", `/api/documents/${interviewDocId}`))
      .json as DocumentDetailResponse;
    expect(before.resolved_domains.map((entry) => entry.id)).toEqual([domain.id]);

    // 新建第二域并用 linked_concept_ids 全量替换集把概念改挂过去（域写同事务重算——详情零缓存现算）
    const second = await jsonRequest(app, "POST", "/api/domains", { name: "新域", color: "teal" });
    const secondId = (second.json as { domain: { id: string } }).domain.id;
    const conceptId = [...services.store.conceptsById.values()].find(
      (record) => record.concept.name === "算法概念",
    )?.concept.id;
    const patchRes = await jsonRequest(app, "PATCH", `/api/domains/${secondId}`, {
      linked_concept_ids: [conceptId],
    });
    expect(patchRes.status).toBe(200);
    // 同时从面试域的挂载集移出（linked_concept_ids 是按域的全量替换集）
    const unmountRes = await jsonRequest(app, "PATCH", `/api/domains/${domain.id}`, {
      linked_concept_ids: [],
    });
    expect(unmountRes.status).toBe(200);

    const after = (await jsonRequest(app, "GET", `/api/documents/${interviewDocId}`))
      .json as DocumentDetailResponse;
    // concept_ref 通道随最新本体实时变化：概念已不在面试域（其余三通道仍在）
    const hit = after.resolved_domains.find((entry) => entry.id === domain.id)!;
    expect(hit.reasons.map((reason) => reason.kind)).not.toContain("concept_ref");
    expect(after.resolved_domains.map((entry) => entry.id)).toContain(secondId);
  });

  it("扫描摘要 pending_count 与隔离谓词同口径（ADR-071 ②；v1.2.3 红队观察项收口）", async () => {
    const { app, services, interviewDocId, domain } = await seedDocumentWorld();
    // 造一条 LLM 发现候选（evidence 指向面试/），再一条双链候选经由文档侧栏确认在册
    services.store.upsertPendingConcept({
      pending_key: "pk-quarantined",
      origin: "llm_discovery",
      certification: "pending" as const,
      name: "将被隔离候选",
      evidence: [
        {
          document_id: interviewDocId,
          relative_path: "面试/算法/a.md",
          content_hash: "sha256:x",
          locator: "L5",
          excerpt: "提及 [[算法概念]]。",
        },
      ],
    });
    services.store.upsertPendingConcept({
      pending_key: "pk-visible",
      origin: "llm_discovery",
      certification: "pending" as const,
      name: "可见候选",
      evidence: [
        {
          document_id: interviewDocId,
          relative_path: "面试/算法/a.md",
          content_hash: "sha256:x",
          locator: "L5",
          excerpt: "提及 [[算法概念]]。",
        },
      ],
    });

    const scanBefore = await services.documents.runSyncedScan("manual_calibrate");
    expect(scanBefore.pending_count).toBe(2);

    // 排除 面试/ → 两候选证据全部命中隔离谓词 → pending_count 归 0；取消排除即恢复
    await jsonRequest(app, "POST", "/api/settings/ignore-paths", { path_prefix: "面试" });
    const quarantined = (await jsonRequest(app, "POST", "/api/library/scan")).json as {
      pending_count: number;
    };
    expect(quarantined.pending_count).toBe(0);

    await jsonRequest(app, "DELETE", "/api/settings/ignore-paths", { path_prefix: "面试" });
    const restored = (await jsonRequest(app, "POST", "/api/library/scan")).json as {
      pending_count: number;
    };
    expect(restored.pending_count).toBe(2);
    void domain;
  });
});
