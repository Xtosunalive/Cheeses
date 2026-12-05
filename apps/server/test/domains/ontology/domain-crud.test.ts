import fs from "node:fs";
import path from "node:path";
import {
  AI_CONSUMER_AUTH_CONTEXT,
  API_PATHS,
  ApiErrorEnvelopeSchema,
  type ConceptWriteResponse,
  ConceptWriteResponseSchema,
  type CreateDomainRequest,
  CreateDomainRequestSchema,
  DEFAULT_DOMAIN_ID,
  DomainWriteResponseSchema,
  ListDomainsResponseSchema,
} from "@cheeses/shared";
import { describe, expect, it } from "vitest";
import { createTempVault } from "../../../../../vitest.setup.js";
import { createApp } from "../../../src/app.js";
import { SqliteFtsReadModelStore } from "../../../src/core/sqlite-store.js";

/**
 * 生长型逻辑知识域 CRUD 全链镜像单测（ADR-049 / VAL-07 / 契约 07 §2.1）：
 * ontology.yaml 落盘、ontology_version +1、同事务投影重算（enricher 现读最新本体）、
 * 删默认域 409、孤儿概念回挂默认域、linked_concept_ids 全量替换集语义、
 * v1.3 纯语义化（无 ai_accessible 字段）+ core/policy 策略门禁列 ai_batch_allowed、
 * 扫描/重建后 enricher 仍生效。
 */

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

async function createConcept(
  app: ReturnType<typeof createApp>["app"],
  body: { name: string; tags: string[] },
): Promise<ConceptWriteResponse> {
  const res = await jsonRequest(app, "POST", API_PATHS.CONCEPTS, {
    ...body,
    summary: "镜像单测用最小概念简介。",
    key_points: ["要点一"],
  });
  expect(res.status).toBe(200);
  return ConceptWriteResponseSchema.parse(res.json);
}

const LOCAL_OWNER = { role: "local_owner" as const, actorId: "local-owner" };

function ontologyAccessPolicyText(vaultRealDir: string): string {
  return fs.readFileSync(path.join(vaultRealDir, "ontology/ontology.yaml"), "utf8");
}

/** 服务层入参统一走 shared 严格 Schema 解析（与 HTTP 路由层同一解析语义）。 */
function parseCreateInput(body: unknown): CreateDomainRequest {
  return CreateDomainRequestSchema.parse(body);
}

function closeStore(store: ReturnType<typeof createApp>["services"]["store"]): void {
  if (store instanceof SqliteFtsReadModelStore) {
    store.close();
  }
}

describe("DomainService 域 CRUD 全链（VAL-07 + 同事务投影重算 + ADR-049）", () => {
  it("create → ontology.yaml 落盘、版本 +1、GET 列表可查、列表严格契约", async () => {
    const vault = createTempVault("cheeses-domain-crud-");
    writeVaultFile(vault.realDir, "notes/a.md", "# A\n\n正文。\n");
    const { app, services } = createApp({ libraryRealDir: vault.realDir, watcherEnabled: false });
    await services.system.initializeOnBoot();

    const versionBefore = services.store.getMeta().currentOntologyVersion;
    const created = await services.domains.createDomain(
      parseCreateInput({
        name: "工程笔记",
        description: "架构域",
        color: "sky",
        match_tags: ["架构"],
      }),
      LOCAL_OWNER,
    );
    const parsed = DomainWriteResponseSchema.parse(created);
    expect(parsed.ontology_version).toBe(versionBefore + 1);
    expect(parsed.domain.match_tags).toEqual(["架构"]);
    // v1.3（ADR-073）：Domain 回归纯语义空间，写盘/响应不再产出 ai_accessible 字段
    expect(parsed.domain.ai_accessible).toBeUndefined();
    expect(ontologyAccessPolicyText(vault.realDir)).toContain("access_policy");

    // SSOT：ontology.yaml 真身落盘
    const ontologyText = fs.readFileSync(
      path.join(vault.realDir, "ontology/ontology.yaml"),
      "utf8",
    );
    expect(ontologyText).toContain("工程笔记");
    expect(ontologyText).toContain("match_tags");
    expect(ontologyText).toContain(`ontology_version: ${versionBefore + 1}`);

    const listed = ListDomainsResponseSchema.parse(
      (await jsonRequest(app, "GET", API_PATHS.DOMAINS)).json,
    );
    expect(listed.domains.some((d) => d.id === parsed.domain.id)).toBe(true);
    expect(listed.domains.some((d) => d.id === DEFAULT_DOMAIN_ID)).toBe(true);
    closeStore(services.store);
  });

  it("VAL-07 各 422 分支：重名/空名/非法色/重复标签/穿越前缀/未知文档与概念引用；404 未知域", async () => {
    const vault = createTempVault("cheeses-domain-val-");
    const { app, services } = createApp({ libraryRealDir: vault.realDir, watcherEnabled: false });
    await services.system.initializeOnBoot();
    await services.domains.createDomain(
      parseCreateInput({ name: "已有域", match_tags: ["架构"] }),
      LOCAL_OWNER,
    );

    for (const [label, body] of [
      ["重名", { name: "已有域", match_tags: ["x"] }],
      ["非法色", { name: "坏色域", color: "red" }],
      ["重复标签", { name: "重复标签域", match_tags: ["架构", "架构"] }],
      ["穿越前缀", { name: "穿越域", linked_dir_prefixes: ["../escape"] }],
      ["系统硬排除目录", { name: "系统目录域", linked_dir_prefixes: ["concepts"] }],
    ] as const) {
      const res = await jsonRequest(app, "POST", API_PATHS.DOMAINS, body);
      expect(res.status, label).toBe(422);
      const envelope = ApiErrorEnvelopeSchema.parse(res.json);
      expect(envelope.error.code).toBe("VALIDATION_ERROR");
    }

    // 未知引用（严格 Schema 先拦 + 服务层 422 兜底）
    const badDocRef = await jsonRequest(app, "POST", API_PATHS.DOMAINS, {
      name: "未知文档域",
      linked_doc_ids: ["doc-ghost"],
    });
    expect(badDocRef.status).toBe(422);

    const badConceptRef = await jsonRequest(
      app,
      "PATCH",
      `${API_PATHS.DOMAINS}/${DEFAULT_DOMAIN_ID}`,
      {
        linked_concept_ids: ["concept-ghost"],
      },
    );
    expect(badConceptRef.status).toBe(422);

    // PATCH 未知域 404
    const patchGhost = await jsonRequest(app, "PATCH", `${API_PATHS.DOMAINS}/d-ghost`, {
      name: "幽灵",
    });
    expect(patchGhost.status).toBe(404);
    const deleteGhost = await jsonRequest(app, "DELETE", `${API_PATHS.DOMAINS}/d-ghost`);
    expect(deleteGhost.status).toBe(404);
    closeStore(services.store);
  });

  it("删默认域 409 DEFAULT_DOMAIN_LOCKED；删自定义域孤儿概念回挂默认域且概念页落盘", async () => {
    const vault = createTempVault("cheeses-domain-delete-");
    writeVaultFile(vault.realDir, "notes/a.md", "# A\n\n正文。\n");
    const { app, services } = createApp({ libraryRealDir: vault.realDir, watcherEnabled: false });
    await services.system.initializeOnBoot();

    const domain = (
      await services.domains.createDomain(
        parseCreateInput({ name: "临时域", match_tags: ["临时"] }),
        LOCAL_OWNER,
      )
    ).domain;
    const concept = await createConcept(app, { name: "孤儿概念", tags: [] });
    // 挂入临时域：从仅含兜底默认域自动迁移为 [domain.id]，删除该域后孤儿概念回挂默认域
    await services.domains.updateDomain(
      domain.id,
      { linked_concept_ids: [concept.concept.id] },
      LOCAL_OWNER,
    );
    expect(services.store.getConceptById(concept.concept.id)?.concept.domain_ids).toEqual([
      domain.id,
    ]);

    const versionBefore = services.store.getMeta().currentOntologyVersion;
    const deleteDefault = await jsonRequest(
      app,
      "DELETE",
      `${API_PATHS.DOMAINS}/${DEFAULT_DOMAIN_ID}`,
    );
    expect(deleteDefault.status).toBe(409);
    expect(ApiErrorEnvelopeSchema.parse(deleteDefault.json).error.code).toBe(
      "DEFAULT_DOMAIN_LOCKED",
    );

    const deleted = await services.domains.deleteDomain(domain.id, LOCAL_OWNER);
    expect(deleted.deleted).toBe(true);
    expect(deleted.ontology_version).toBe(versionBefore + 1);

    // 孤儿概念回挂默认域（内存 + 概念页磁盘真身双向断言）
    const runtime = services.store.getConceptById(concept.concept.id);
    expect(runtime?.concept.domain_ids).toEqual([DEFAULT_DOMAIN_ID]);
    const diskRaw = fs.readFileSync(path.join(vault.realDir, runtime!.concept.note_path), "utf8");
    expect(diskRaw).toContain(`- ${DEFAULT_DOMAIN_ID}`);
    expect(diskRaw).not.toContain(domain.id);

    const ontologyText = fs.readFileSync(
      path.join(vault.realDir, "ontology/ontology.yaml"),
      "utf8",
    );
    expect(ontologyText).not.toContain("临时域");
    closeStore(services.store);
  });

  it("linked_concept_ids 全量替换集：列表内并入本域、移出列表移除本域（清空回挂默认域）", async () => {
    const vault = createTempVault("cheeses-domain-linked-");
    writeVaultFile(vault.realDir, "notes/a.md", "# A\n\n正文。\n");
    const { app, services } = createApp({ libraryRealDir: vault.realDir, watcherEnabled: false });
    await services.system.initializeOnBoot();

    const domain = (
      await services.domains.createDomain(
        parseCreateInput({
          name: "挂载域",
          match_tags: [],
          linked_concept_ids: [],
        }),
        LOCAL_OWNER,
      )
    ).domain;
    const domainB = (
      await services.domains.createDomain(
        parseCreateInput({
          name: "第二自定义域",
          match_tags: [],
          linked_concept_ids: [],
        }),
        LOCAL_OWNER,
      )
    ).domain;
    const c1 = await createConcept(app, { name: "概念甲", tags: [] });
    const c2 = await createConcept(app, { name: "概念乙", tags: [] });

    // 挂入 c1、c2：脱离兜底默认域并进入自定义域；v1.3 概念出域门禁已由 core/policy 接管
    await services.domains.updateDomain(
      domain.id,
      { linked_concept_ids: [c1.concept.id, c2.concept.id] },
      LOCAL_OWNER,
    );
    expect(services.store.getConceptById(c1.concept.id)?.concept.domain_ids).toEqual([domain.id]);
    expect(services.store.getConceptById(c1.concept.id)?.concept.domain_ids).toEqual([domain.id]);
    expect(services.store.getConceptById(c2.concept.id)?.concept.domain_ids).toEqual([domain.id]);

    // 多自定义域并存：c1 再并入 domainB → 同时属于两个自定义域
    await services.domains.updateDomain(
      domainB.id,
      { linked_concept_ids: [c1.concept.id] },
      LOCAL_OWNER,
    );
    expect(services.store.getConceptById(c1.concept.id)?.concept.domain_ids).toEqual([
      domain.id,
      domainB.id,
    ]);

    // 替换集收缩：domain 仅保留 c1 → c2 无剩余自定义域自动回挂默认域；domainB 保留 c1
    await services.domains.updateDomain(
      domain.id,
      { linked_concept_ids: [c1.concept.id] },
      LOCAL_OWNER,
    );
    expect(services.store.getConceptById(c1.concept.id)?.concept.domain_ids).toEqual([
      domain.id,
      domainB.id,
    ]);
    expect(services.store.getConceptById(c2.concept.id)?.concept.domain_ids).toEqual([
      DEFAULT_DOMAIN_ID,
    ]);

    // 从全部自定义域移出 → c1 回挂默认域
    await services.domains.updateDomain(domain.id, { linked_concept_ids: [] }, LOCAL_OWNER);
    expect(services.store.getConceptById(c1.concept.id)?.concept.domain_ids).toEqual([domainB.id]);
    await services.domains.updateDomain(domainB.id, { linked_concept_ids: [] }, LOCAL_OWNER);
    expect(services.store.getConceptById(c1.concept.id)?.concept.domain_ids).toEqual([
      DEFAULT_DOMAIN_ID,
    ]);

    // 磁盘真身同步
    const diskRaw = fs.readFileSync(path.join(vault.realDir, c1.concept.note_path), "utf8");
    expect(diskRaw).toContain(`- ${DEFAULT_DOMAIN_ID}`);
    closeStore(services.store);
  });

  it("同事务投影重算：语义域命中 resolved_domain_ids 与策略门禁列 ai_batch_allowed，扫描后仍生效", async () => {
    const vault = createTempVault("cheeses-domain-projection-");
    writeVaultFile(
      vault.realDir,
      "notes/authorized.md",
      "---\ntags:\n  - 架构\n---\n\n# 授权笔记\n\n正文。\n",
    );
    writeVaultFile(
      vault.realDir,
      "notes/both-tags.md",
      "---\ntags:\n  - 架构\n  - 私密\n---\n\n# 双标笔记\n\n正文。\n",
    );
    const { app, services } = createApp({ libraryRealDir: vault.realDir, watcherEnabled: false });
    await services.system.initializeOnBoot();

    await services.domains.createDomain(
      parseCreateInput({ name: "工程笔记", match_tags: ["架构"] }),
      LOCAL_OWNER,
    );
    await services.domains.createDomain(
      parseCreateInput({ name: "个人空间", match_tags: ["私密"] }),
      LOCAL_OWNER,
    );
    // v1.3：云端编译白名单（ai_processing.allowed_dir_prefixes=["notes"]）——策略与语义域正交
    await services.accessPolicy.updateAccessPolicy(
      { ai_processing: { allowed_dir_prefixes: ["notes"] } },
      LOCAL_OWNER,
    );

    // 域建立后扫描（扫描收尾全量重算投影）
    await services.documents.runSyncedScan("manual_calibrate");

    const docByPath = (relPath: string) =>
      [...services.store.documentsById.values()].find((d) => d.document.relative_path === relPath);

    const authorized = docByPath("notes/authorized.md");
    expect(authorized?.source_tags).toEqual(["架构"]);
    expect(authorized?.resolved_domain_ids).toEqual([
      ...services.store
        .getOntology()
        .domains.filter((d) => d.name === "工程笔记")
        .map((d) => d.id),
    ]);
    expect(authorized?.ai_batch_allowed).toBe(1);

    const bothTags = docByPath("notes/both-tags.md");
    expect(bothTags?.resolved_domain_ids?.length).toBe(2);
    // 语义域可双标多域，但云端白名单按目录组织：notes/ 下两篇文档均 ai_batch_allowed=1
    expect(bothTags?.ai_batch_allowed).toBe(1);

    // GET /api/documents/tree 附 resolved_domain_ids（契约 07 §2.2）
    const tree = (await jsonRequest(app, "GET", `${API_PATHS.DOCUMENTS_TREE}`)).json as {
      items: Array<{ relative_path: string; resolved_domain_ids?: string[] }>;
    };
    const treeAuthorized = tree.items.find((i) => i.relative_path === "notes/authorized.md");
    expect(treeAuthorized?.resolved_domain_ids).toEqual(authorized?.resolved_domain_ids);

    // 重建索引（含直调 command.rebuildIndex 裸重建）后 enricher 仍一次生效（不依赖后续二遍回写）
    await services.command.rebuildIndex();
    const afterDirectRebuild = docByPath("notes/authorized.md");
    expect(afterDirectRebuild?.source_tags).toEqual(["架构"]);
    expect(afterDirectRebuild?.resolved_domain_ids).toEqual(authorized?.resolved_domain_ids);
    expect(afterDirectRebuild?.ai_batch_allowed).toBe(1);

    await services.system.runSyncedRebuild();
    const afterRebuild = docByPath("notes/authorized.md");
    expect(afterRebuild?.source_tags).toEqual(["架构"]);
    expect(afterRebuild?.resolved_domain_ids).toEqual(authorized?.resolved_domain_ids);
    expect(afterRebuild?.ai_batch_allowed).toBe(1);
    closeStore(services.store);
  });

  it("写门：AIConsumer 身份调用域写动作 403 ROLE_FORBIDDEN（routes/api 双保险之外的域内断言）", async () => {
    const vault = createTempVault("cheeses-domain-auth-");
    const { services } = createApp({ libraryRealDir: vault.realDir, watcherEnabled: false });
    await services.system.initializeOnBoot();
    await expect(
      services.domains.createDomain(
        parseCreateInput({ name: "越权域", match_tags: [] }),
        AI_CONSUMER_AUTH_CONTEXT,
      ),
    ).rejects.toMatchObject({ status: 403, code: "ROLE_FORBIDDEN" });
    closeStore(services.store);
  });

  it("HTTP 契约：CreateDomainRequestSchema 严格解析（多余字段 422）", async () => {
    const vault = createTempVault("cheeses-domain-schema-");
    const { app, services } = createApp({ libraryRealDir: vault.realDir, watcherEnabled: false });
    await services.system.initializeOnBoot();
    const res = await jsonRequest(app, "POST", API_PATHS.DOMAINS, {
      name: "严格域",
      match_tags: [],
      unexpected_field: true,
    });
    expect(res.status).toBe(422);
    expect(CreateDomainRequestSchema.safeParse({ name: "严格域", match_tags: [] }).success).toBe(
      true,
    );
    closeStore(services.store);
  });
});
