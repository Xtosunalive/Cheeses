import fs from "node:fs";
import path from "node:path";
import {
  API_PATHS,
  DecisionEntrySchema,
  DedupeScanResponseSchema,
  RelationSuggestionsResponseSchema,
  normalizeTerm,
} from "@cheeses/shared";
import { describe, expect, it } from "vitest";
import { createTempVault } from "../../../../vitest.setup.js";
import { createApp } from "../../src/app.js";
import { SqliteFtsReadModelStore } from "../../src/core/sqlite-store.js";

/**
 * v3.0 M23 assist 路由 API 镜像测试（disabled_local_only 模式，本机 Owner 身份）：
 * 8 端点契约形态、VAL-14 批量歧义 422、单条采纳落盘（aliases 合并 + 版本 bump + pending 移除）、
 * CAS 409、VAL-15 ai_candidate=false 与未注册类型 422、拒绝留痕 + 重建索引后 ignored 不复现。
 */

function writeVaultFile(vaultDir: string, relPath: string, content: string): void {
  const abs = path.join(vaultDir, relPath);
  fs.mkdirSync(path.dirname(abs), { recursive: true });
  fs.writeFileSync(abs, content, "utf8");
}

function closeStore(store: ReturnType<typeof createApp>["services"]["store"]): void {
  if (store instanceof SqliteFtsReadModelStore) {
    store.close();
  }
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
  return { status: res.status, json: (await res.json()) as unknown };
}

async function seedConceptWithTwinPending(
  services: ReturnType<typeof createApp>["services"],
  name: string,
  noteRelPath: string,
  draftAliases: string[] = [],
) {
  const doc = services.store.listDocuments().find((d) => d.document.relative_path === noteRelPath)!;
  const concept = (
    await services.command.createConcept({
      name,
      summary: `${name}的镜像单测简介。`,
      key_points: ["要点一"],
      aliases: [],
      tags: [],
      properties: {},
      allow_duplicate_name: true,
    })
  ).concept;
  services.store.upsertPendingConcept({
    pending_key: normalizeTerm(name),
    origin: "wikilink",
    run_id: "",
    name,
    certification: "pending",
    draft_aliases: draftAliases,
    evidence: [
      {
        document_id: doc.document.id,
        relative_path: doc.document.relative_path,
        content_hash: doc.document.content_hash,
        locator: "L3",
        excerpt: "双链候选证据。",
      },
    ],
  });
  return { concept, pendingKey: normalizeTerm(name) };
}

describe("assist 路由（API 门契约）", () => {
  it("GET dedupe / suggestions / preview 返回契约形态（200）", async () => {
    const vault = createTempVault("cheeses-assist-routes-read-");
    writeVaultFile(vault.realDir, "notes/a.md", "# 笔记甲\n\n见 [[概念甲]]。\n");
    const { app, services } = createApp({ libraryRealDir: vault.realDir, watcherEnabled: false });
    await services.documents.scanLibrary();
    await services.command.createConcept({
      name: "概念甲",
      summary: "甲的简介。",
      key_points: ["要点一"],
      aliases: [],
      tags: [],
      properties: {},
      allow_duplicate_name: true,
    });
    const conceptA = [...services.store.conceptsById.values()][0]!.concept;
    const conceptB = (
      await services.command.createConcept({
        name: "概念乙",
        summary: "乙的简介。",
        key_points: ["要点一"],
        aliases: [],
        tags: [],
        properties: {},
        allow_duplicate_name: true,
      })
    ).concept;
    await services.command.createRelation({
      source_id: conceptA.id,
      target_id: conceptB.id,
      relation_type: "RELATED_TO",
      rationale: "甲乙显式关联。",
      evidence: [],
    });

    const dedupeRes = await jsonRequest(app, "GET", API_PATHS.ASSIST_DEDUPE);
    expect(dedupeRes.status).toBe(200);
    expect(() => DedupeScanResponseSchema.parse(dedupeRes.json)).not.toThrow();

    const suggestionsRes = await jsonRequest(app, "GET", API_PATHS.ASSIST_RELATION_SUGGESTIONS);
    expect(suggestionsRes.status).toBe(200);
    const suggestions = RelationSuggestionsResponseSchema.parse(suggestionsRes.json);
    expect(Array.isArray(suggestions.items)).toBe(true);
    expect(suggestions.allowed_relation_types.length).toBeGreaterThanOrEqual(1);

    const previewRes = await jsonRequest(
      app,
      "GET",
      `${API_PATHS.ASSIST_RELATION_PREVIEW}?source_id=${conceptA.id}&target_id=${conceptB.id}&relation_type=RELATED_TO`,
    );
    expect(previewRes.status).toBe(200);
    expect((previewRes.json as { already_exists: boolean }).already_exists).toBe(true);
    closeStore(services.store);
    vault.cleanup();
  });

  it("VAL-14：批量采纳含歧义项（短英文词）整批 422 且零写副作用", async () => {
    const vault = createTempVault("cheeses-assist-routes-val14-");
    writeVaultFile(vault.realDir, "notes/ai.md", "# AI\n\n见 [[AI]]。\n");
    const { app, services } = createApp({ libraryRealDir: vault.realDir, watcherEnabled: false });
    await services.documents.scanLibrary();
    const seeded = await seedConceptWithTwinPending(services, "AI", "notes/ai.md");
    const versionBefore = services.store.getMeta().currentOntologyVersion;

    const res = await jsonRequest(app, "POST", API_PATHS.ASSIST_DEDUPE_BATCH_ACCEPT, {
      items: [
        {
          left_ref_kind: "concept",
          left_ref_id: seeded.concept.id,
          right_ref_kind: "pending",
          right_ref_id: seeded.pendingKey,
        },
      ],
    });
    expect(res.status).toBe(422);
    expect(JSON.stringify(res.json)).toContain("VAL-14");
    // 零写副作用：pending 未被移除、版本未 bump
    expect(services.store.getPendingConcept(seeded.pendingKey)).toBeDefined();
    expect(services.store.getMeta().currentOntologyVersion).toBe(versionBefore);
    closeStore(services.store);
    vault.cleanup();
  });

  it("单条采纳 concept↔pending：200 直行、aliases 合并、版本 bump、pending 移除", async () => {
    const vault = createTempVault("cheeses-assist-routes-accept-");
    writeVaultFile(vault.realDir, "notes/ml.md", "# ML\n\n见 [[机器学习]]。\n");
    const { app, services } = createApp({ libraryRealDir: vault.realDir, watcherEnabled: false });
    await services.documents.scanLibrary();
    const seeded = await seedConceptWithTwinPending(services, "机器学习", "notes/ml.md", [
      "ML基础",
    ]);
    const versionBefore = services.store.getMeta().currentOntologyVersion;

    const res = await jsonRequest(app, "POST", API_PATHS.ASSIST_DEDUPE_ACCEPT, {
      left_ref_kind: "concept",
      left_ref_id: seeded.concept.id,
      right_ref_kind: "pending",
      right_ref_id: seeded.pendingKey,
    });
    expect(res.status).toBe(200);
    const body = res.json as {
      queued: boolean;
      applied_action: string;
      ontology_version: number;
      primary_concept: { aliases: string[] };
    };
    expect(body.queued).toBe(false);
    expect(body.ontology_version).toBe(versionBefore + 1);
    // 别名合并：pending 的 draft_alias 并入主概念；同名候选名已被主名排除集吸收
    expect(body.primary_concept.aliases).toContain("ML基础");
    expect(services.store.getPendingConcept(seeded.pendingKey)).toBeUndefined();
    closeStore(services.store);
    vault.cleanup();
  });

  it("CAS：expected_file_sha256 不匹配返 409 且零写副作用", async () => {
    const vault = createTempVault("cheeses-assist-routes-cas-");
    writeVaultFile(vault.realDir, "notes/ml.md", "# ML\n\n见 [[机器学习]]。\n");
    const { app, services } = createApp({ libraryRealDir: vault.realDir, watcherEnabled: false });
    await services.documents.scanLibrary();
    const seeded = await seedConceptWithTwinPending(services, "机器学习", "notes/ml.md");
    const shaBefore = services.store.getConceptById(seeded.concept.id)!.file_sha256;

    const res = await jsonRequest(app, "POST", API_PATHS.ASSIST_DEDUPE_ACCEPT, {
      left_ref_kind: "concept",
      left_ref_id: seeded.concept.id,
      right_ref_kind: "pending",
      right_ref_id: seeded.pendingKey,
      expected_file_sha256: "0".repeat(64),
    });
    expect(res.status).toBe(409);
    expect(services.store.getPendingConcept(seeded.pendingKey)).toBeDefined();
    expect(services.store.getConceptById(seeded.concept.id)!.file_sha256).toBe(shaBefore);
    closeStore(services.store);
    vault.cleanup();
  });

  it("VAL-15：ai_candidate=false 类型与未注册类型的建图采纳均 422", async () => {
    const vault = createTempVault("cheeses-assist-routes-val15-");
    const { app, services } = createApp({ libraryRealDir: vault.realDir, watcherEnabled: false });
    const a = await services.command.createConcept({
      name: "域内甲",
      summary: "甲的简介。",
      key_points: ["要点一"],
      aliases: [],
      tags: [],
      properties: {},
      allow_duplicate_name: true,
    });
    const b = await services.command.createConcept({
      name: "域内乙",
      summary: "乙的简介。",
      key_points: ["要点一"],
      aliases: [],
      tags: [],
      properties: {},
      allow_duplicate_name: true,
    });
    // 注册 ai_candidate=false 的关系类型（真身 ontology.yaml 持久化）
    const ontology = services.store.getOntology();
    await services.command.persistOntologyUnlocked({
      ...ontology,
      relation_types: [
        ...ontology.relation_types,
        { key: "HUMAN_ONLY", display_name: "人工专属", acyclic: false, ai_candidate: false },
      ],
    });

    const aiFalse = await jsonRequest(app, "POST", API_PATHS.ASSIST_RELATION_ACCEPT, {
      source_id: a.concept.id,
      target_id: b.concept.id,
      relation_type: "HUMAN_ONLY",
      rationale: "尝试以禁建议类型落盘。",
    });
    expect(aiFalse.status).toBe(422);
    expect(JSON.stringify(aiFalse.json)).toContain("VAL-15");

    const unregistered = await jsonRequest(app, "POST", API_PATHS.ASSIST_RELATION_ACCEPT, {
      source_id: a.concept.id,
      target_id: b.concept.id,
      relation_type: "NOT_REGISTERED",
      rationale: "尝试以未注册类型落盘。",
    });
    expect(unregistered.status).toBe(422);
    expect(JSON.stringify(unregistered.json)).toContain("VAL-15");

    // allowed_relation_types 不含 HUMAN_ONLY（ai_candidate=false 被剔除）
    const suggestionsRes = await jsonRequest(app, "GET", API_PATHS.ASSIST_RELATION_SUGGESTIONS);
    const suggestions = RelationSuggestionsResponseSchema.parse(suggestionsRes.json);
    expect(suggestions.allowed_relation_types.some((t) => t.key === "HUMAN_ONLY")).toBe(false);
    closeStore(services.store);
    vault.cleanup();
  });

  it("拒绝去重留痕：decisions.yaml 落 kind=dedupe 条目；重建索引后 ignored 不复现", async () => {
    const vault = createTempVault("cheeses-assist-routes-reject-");
    writeVaultFile(vault.realDir, "notes/ml.md", "# ML\n\n见 [[机器学习]]。\n");
    const { app, services } = createApp({ libraryRealDir: vault.realDir, watcherEnabled: false });
    await services.documents.scanLibrary();
    const seeded = await seedConceptWithTwinPending(services, "机器学习", "notes/ml.md");

    const rejectRes = await jsonRequest(app, "POST", API_PATHS.ASSIST_DEDUPE_REJECT, {
      left_ref_kind: "concept",
      left_ref_id: seeded.concept.id,
      right_ref_kind: "pending",
      right_ref_id: seeded.pendingKey,
    });
    expect(rejectRes.status).toBe(200);
    const rejectBody = rejectRes.json as {
      rejected: boolean;
      fingerprint: string;
      entry: { kind: string };
    };
    expect(rejectBody.rejected).toBe(true);
    expect(DecisionEntrySchema.parse(rejectBody.entry).kind).toBe("dedupe");

    const decisionsText = fs.readFileSync(
      path.join(vault.realDir, "ontology/decisions.yaml"),
      "utf8",
    );
    expect(decisionsText).toContain("kind: dedupe");
    expect(decisionsText).toContain(rejectBody.fingerprint);

    const before = await jsonRequest(app, "GET", API_PATHS.ASSIST_DEDUPE);
    const beforeBody = before.json as { items: Array<{ fingerprint: string }> };
    expect(beforeBody.items.some((item) => item.fingerprint === rejectBody.fingerprint)).toBe(
      false,
    );

    // 全量重建（LIBRARY_REBUILD_INDEX）后 rejected 指纹依然生效（永不复现）
    const rebuildRes = await jsonRequest(app, "POST", API_PATHS.LIBRARY_REBUILD_INDEX);
    expect(rebuildRes.status).toBe(200);
    const after = await jsonRequest(app, "GET", API_PATHS.ASSIST_DEDUPE);
    const afterBody = after.json as { items: Array<{ fingerprint: string }> };
    expect(afterBody.items.some((item) => item.fingerprint === rejectBody.fingerprint)).toBe(false);
    closeStore(services.store);
    vault.cleanup();
  });

  it("relation reject：decisions.yaml 落 kind=relation_suggestion 条目", async () => {
    const vault = createTempVault("cheeses-assist-routes-relreject-");
    const { app, services } = createApp({ libraryRealDir: vault.realDir, watcherEnabled: false });
    const a = await services.command.createConcept({
      name: "拒测甲",
      summary: "甲的简介。",
      key_points: ["要点一"],
      aliases: [],
      tags: [],
      properties: {},
      allow_duplicate_name: true,
    });
    const b = await services.command.createConcept({
      name: "拒测乙",
      summary: "乙的简介。",
      key_points: ["要点一"],
      aliases: [],
      tags: [],
      properties: {},
      allow_duplicate_name: true,
    });
    const rejectRes = await jsonRequest(app, "POST", API_PATHS.ASSIST_RELATION_REJECT, {
      source_id: a.concept.id,
      target_id: b.concept.id,
      relation_type: "RELATED_TO",
    });
    expect(rejectRes.status).toBe(200);
    const rejectBody = rejectRes.json as { entry: { kind: string } };
    expect(DecisionEntrySchema.parse(rejectBody.entry).kind).toBe("relation_suggestion");
    const decisionsText = fs.readFileSync(
      path.join(vault.realDir, "ontology/decisions.yaml"),
      "utf8",
    );
    expect(decisionsText).toContain("kind: relation_suggestion");
    closeStore(services.store);
    vault.cleanup();
  });
});
