import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  ClusterAcceptResponseSchema,
  ClusterSplitResponseSchema,
  ConceptDetailResponseSchema,
  ListConceptsResponseSchema,
  type PendingRelation,
  PendingRelationRejectResponseSchema,
  UpdateAiPreferencesResponseSchema,
} from "@cheeses/shared";
import { afterEach, describe, expect, it } from "vitest";
import { closeSqliteHandlesInDir } from "../../../../vitest.setup.js";
import { createApp } from "../../src/app.js";

/**
 * M9 提案落盘 API 级镜像单测（契约 07 §2.1/§2.2）：
 * - 同义归并组采纳（merge_pending 合并别名+证据 / attach_certified 追加已有概念）与拆开；
 * - AI 候选关系确认（VAL-02 无环 / pending 端点 422）与忽略（decisions.yaml 指纹）；
 * - `PATCH /api/settings/ai-preferences`（不递增 ontology_version）；
 * - 列表附 clusters、详情附 pending_relations + wiki_draft + suggested_aliases。
 */

const tmpDirs: string[] = [];

afterEach(() => {
  for (const dir of tmpDirs.splice(0)) {
    closeSqliteHandlesInDir(dir);
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

function createTempVault(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cheeses-m9-proposals-"));
  fs.mkdirSync(path.join(dir, "notes"), { recursive: true });
  tmpDirs.push(dir);
  return dir;
}

async function seedWorld() {
  const vaultDir = createTempVault();
  const { app, services } = createApp({ libraryRealDir: vaultDir, watcherEnabled: false });
  await services.documents.scanLibrary();
  const note = [
    "---",
    "tags: []",
    "---",
    "# JWT 笔记",
    "",
    "JWT 是无状态令牌。",
    "签名密钥用于防篡改。",
  ].join("\n");
  fs.writeFileSync(path.join(vaultDir, "notes/jwt.md"), `${note}\n`, "utf8");
  await services.documents.scanLibrary();

  const post = (route: string, body?: unknown) =>
    app.request(route, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  void vaultDir;
  return { app, services, post, vaultDir };
}

function listClusters(services: ReturnType<typeof createApp>["services"]) {
  return services.store.listSynonymClusters();
}

describe("M9 提案落盘（clusters / pending-relations / ai-preferences）", () => {
  it("merge_pending：次词并入主词 draft_aliases + 合并证据，成员候选清退、归并组销毁（仅派生层）", async () => {
    const { app, services, post } = await seedWorld();
    // 播种两个 pending 候选 + 归并组
    services.store.upsertPendingConcept({
      pending_key: normalizeKey("JWT"),
      origin: "llm_discovery",
      run_id: "run-1",
      name: "JWT",
      certification: "pending",
      draft_summary: "主词简介。",
      evidence: [
        {
          document_id: services.store.listDocuments()[0]!.document.id,
          relative_path: "notes/jwt.md",
          content_hash: services.store.listDocuments()[0]!.document.content_hash,
          locator: "L6",
          excerpt: "JWT 是无状态令牌。",
        },
      ],
    });
    services.store.upsertPendingConcept({
      pending_key: normalizeKey("JSON Web Token"),
      origin: "llm_discovery",
      run_id: "run-1",
      name: "JSON Web Token",
      certification: "pending",
      draft_summary: "次词简介。",
      evidence: [
        {
          document_id: services.store.listDocuments()[0]!.document.id,
          relative_path: "notes/jwt.md",
          content_hash: services.store.listDocuments()[0]!.document.content_hash,
          locator: "L6",
          excerpt: "JWT 是无状态令牌。",
        },
      ],
    });
    const cluster = {
      cluster_id: "cluster-1",
      run_id: "run-1",
      target_mode: "merge_pending" as const,
      primary_key: normalizeKey("JWT"),
      member_pending_keys: [normalizeKey("JSON Web Token")],
      rationale: "同义。",
      created_at: new Date().toISOString(),
    };
    services.store.insertSynonymCluster(cluster);

    const res = await post("/api/concepts/clusters/cluster-1/accept", { mode: "merge_pending" });
    expect(res.status).toBe(200);
    const parsed = ClusterAcceptResponseSchema.parse(await res.json());
    expect(parsed.merged_pending?.pending_key).toBe(normalizeKey("JWT"));
    expect(parsed.merged_pending?.draft_aliases).toEqual(["JSON Web Token"]);
    expect(parsed.merged_pending?.evidence).toHaveLength(1);
    // 成员清退 + 归并组销毁
    expect(services.store.getPendingConcept(normalizeKey("JSON Web Token"))).toBeUndefined();
    expect(listClusters(services)).toHaveLength(0);
    // 详情响应带 suggested_aliases（确认表单预填）
    const pendingDetail = await app.request(
      `/api/concepts/pending/${encodeURIComponent(normalizeKey("JWT"))}`,
    );
    const detailJson = (await pendingDetail.json()) as { suggested_aliases?: string[] };
    expect(detailJson.suggested_aliases).toEqual(["JSON Web Token"]);

    // 拆开接口对已删除集群 404
    const splitRes = await post("/api/concepts/clusters/cluster-1/split");
    expect(splitRes.status).toBe(404);
  });

  it("attach_certified：向已有概念追加别名与出处（CAS 409 防覆盖）且不建重复页；split 可取消归组", async () => {
    const { app, services, post } = await seedWorld();
    const created = await services.ontology.createConcept({
      name: "JWT",
      aliases: [],
      summary: "已确认概念。",
      key_points: ["要点一"],
      tags: [],
      properties: {},
    });
    const member = {
      pending_key: normalizeKey("JSON Web Token"),
      origin: "llm_discovery" as const,
      run_id: "run-1",
      name: "JSON Web Token",
      certification: "pending" as const,
      draft_summary: "",
      evidence: [
        {
          document_id: services.store.listDocuments()[0]!.document.id,
          relative_path: "notes/jwt.md",
          content_hash: services.store.listDocuments()[0]!.document.content_hash,
          locator: "L6",
          excerpt: "JWT 是无状态令牌。",
        },
      ],
    };
    services.store.upsertPendingConcept(member);
    services.store.insertSynonymCluster({
      cluster_id: "cluster-2",
      run_id: "run-1",
      target_mode: "attach_certified",
      primary_key: created.concept.id,
      member_pending_keys: [member.pending_key],
      rationale: "命中已确认概念。",
      created_at: new Date().toISOString(),
    });

    // CAS 失配 409
    const conflict = await post("/api/concepts/clusters/cluster-2/accept", {
      mode: "attach_certified",
      expected_file_sha256: "deadbeef",
    });
    expect(conflict.status).toBe(409);

    // 正确指纹 → 追加别名与出处
    const detail = await app.request(`/api/concepts/${created.concept.id}`);
    const detailData = ConceptDetailResponseSchema.parse(await detail.json());
    const ok = await post("/api/concepts/clusters/cluster-2/accept", {
      mode: "attach_certified",
      expected_file_sha256: detailData.file_sha256,
    });
    expect(ok.status).toBe(200);
    const okParsed = ClusterAcceptResponseSchema.parse(await ok.json());
    expect(okParsed.concept?.aliases).toContain("JSON Web Token");
    expect(okParsed.concept?.evidence).toHaveLength(1);
    expect(services.store.getPendingConcept(member.pending_key)).toBeUndefined();

    // split：先再造一个归并组再拆开
    services.store.insertSynonymCluster({
      cluster_id: "cluster-3",
      run_id: "run-1",
      target_mode: "merge_pending",
      primary_key: normalizeKey("独立候选"),
      member_pending_keys: [normalizeKey("另一个候选")],
      rationale: "",
      created_at: new Date().toISOString(),
    });
    const split = await post("/api/concepts/clusters/cluster-3/split");
    expect(split.status).toBe(200);
    expect(ClusterSplitResponseSchema.parse(await split.json()).split).toBe(true);
    expect(listClusters(services)).toHaveLength(0);
  });

  it("候选关系：pending 端点确认 422（先确认概念）、双端确认后落盘 relations.yaml、忽略写 decisions.yaml 永不复活", async () => {
    const { app, services, post } = await seedWorld();
    const createdA = await services.ontology.createConcept({
      name: "JWT",
      aliases: [],
      summary: "概念 A。",
      key_points: ["要点"],
      tags: [],
      properties: {},
    });
    const createdB = await services.ontology.createConcept({
      name: "签名密钥",
      aliases: [],
      summary: "概念 B。",
      key_points: ["要点"],
      tags: [],
      properties: {},
    });
    const pendingRel: PendingRelation = {
      pending_rel_id: "rel-1",
      run_id: "run-1",
      source_ref_kind: "concept",
      source_ref: createdA.concept.id,
      source_name: "JWT",
      target_ref_kind: "concept",
      target_ref: createdB.concept.id,
      target_name: "签名密钥",
      relation_type: "DEPENDS_ON",
      rationale: "JWT 依赖签名密钥。",
      evidence: [],
      created_at: new Date().toISOString(),
    };
    services.store.insertPendingRelation(pendingRel);

    // 详情页挂待审区
    const detail = await app.request(`/api/concepts/${createdA.concept.id}`);
    const detailData = ConceptDetailResponseSchema.parse(await detail.json());
    expect(detailData.pending_relations).toHaveLength(1);
    expect(detailData.pending_relations?.[0]?.pending_rel_id).toBe("rel-1");

    // pending 端点：先造一个 pending 引用 → 422
    services.store.upsertPendingConcept({
      pending_key: normalizeKey("刷新令牌"),
      name: "刷新令牌",
      certification: "pending",
      evidence: [
        {
          document_id: services.store.listDocuments()[0]!.document.id,
          relative_path: "notes/jwt.md",
          content_hash: services.store.listDocuments()[0]!.document.content_hash,
          locator: "L6",
          excerpt: "JWT 是无状态令牌。",
        },
      ],
    });
    services.store.insertPendingRelation({
      ...pendingRel,
      pending_rel_id: "rel-2",
      target_ref_kind: "pending",
      target_ref: normalizeKey("刷新令牌"),
      target_name: "刷新令牌",
    });
    const pendingEndpoint = await post("/api/relations/pending/rel-2/confirm", {});
    expect(pendingEndpoint.status).toBe(422);

    // 忽略 rel-2 → decisions.yaml 关系指纹
    const reject = await post("/api/relations/pending/rel-2/reject");
    expect(reject.status).toBe(200);
    expect(PendingRelationRejectResponseSchema.parse(await reject.json()).rejected).toBe(true);
    expect(services.store.getPendingRelation("rel-2")).toBeNull();
    const decisions = services.store.getDecisions();
    expect(
      decisions.some(
        (entry) =>
          entry.kind === "relation" &&
          entry.fingerprint === `relation:${"jwt"}|DEPENDS_ON|${"签名密钥"}`,
      ),
    ).toBe(false); // rel-2 驳回指纹是 jwt|DEPENDS_ON|刷新令牌
    expect(
      decisions.some(
        (entry) => entry.kind === "relation" && entry.fingerprint.endsWith("刷新令牌"),
      ),
    ).toBe(true);

    // 确认 rel-1 → relations.yaml 落盘（ai_confirmed）
    const confirm = await post("/api/relations/pending/rel-1/confirm", {});
    expect(confirm.status).toBe(200);
    const confirmed = (await confirm.json()) as {
      relation: { assertion_origin: string; relation_type: string };
      ontology_version: number;
    };
    expect(confirmed.relation.assertion_origin).toBe("ai_confirmed");
    expect(services.store.getPendingRelation("rel-1")).toBeNull();
    expect(services.store.getRelationsForConcept(createdA.concept.id)).toHaveLength(1);
  });

  it("PATCH /api/settings/ai-preferences 原子更新且不递增 ontology_version；列表响应附 clusters", async () => {
    const { app, services, post } = await seedWorld();
    const beforeVersion = services.store.getMeta().currentOntologyVersion;
    const patch = await app.request("/api/settings/ai-preferences", {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        enable_synonym_clustering: false,
        discovery_prompt_prefix: "侧重协议字段。",
      }),
    });
    expect(patch.status).toBe(200);
    const parsed = UpdateAiPreferencesResponseSchema.parse(await patch.json());
    expect(parsed.ai_preferences.enable_synonym_clustering).toBe(false);
    expect(parsed.ai_preferences.discovery_prompt_prefix).toBe("侧重协议字段。");
    expect(parsed.ai_preferences.enable_relation_candidates).toBe(true);
    expect(services.store.getMeta().currentOntologyVersion).toBe(beforeVersion);

    // 列表响应附 clusters（有归并建议时）
    services.store.insertSynonymCluster({
      cluster_id: "cluster-x",
      run_id: "run-x",
      target_mode: "merge_pending",
      primary_key: normalizeKey("主词"),
      member_pending_keys: [normalizeKey("次词")],
      rationale: "",
      created_at: new Date().toISOString(),
    });
    const list = await app.request("/api/concepts?status=pending");
    const listData = ListConceptsResponseSchema.parse(await list.json());
    expect(listData.clusters).toHaveLength(1);
  });
});

describe("M9 回归锁：扫描绝不丢失 llm_discovery 候选（内存镜像与派生层对齐）", () => {
  it("merge_pending 采纳后扫描（watcher/校准等价路径），主词候选仍在读通道且别名保留", async () => {
    const { app, services } = await seedWorld();
    const doc = services.store.listDocuments()[0]!;
    const ev = {
      document_id: doc.document.id,
      relative_path: doc.document.relative_path,
      content_hash: doc.document.content_hash,
      locator: "L6",
      excerpt: "JWT 是无状态令牌。",
    };
    services.store.upsertPendingConcept({
      pending_key: "jwt",
      origin: "llm_discovery",
      run_id: "run-1",
      name: "jwt",
      certification: "pending",
      draft_summary: "",
      evidence: [ev],
    });
    services.store.upsertPendingConcept({
      pending_key: "json web token",
      origin: "llm_discovery",
      run_id: "run-1",
      name: "json web token",
      certification: "pending",
      draft_summary: "",
      evidence: [ev],
    });
    services.store.insertSynonymCluster({
      cluster_id: "cluster-scan",
      run_id: "run-1",
      target_mode: "merge_pending",
      primary_key: "jwt",
      member_pending_keys: ["json web token"],
      rationale: "同一事物的两种写法。",
      created_at: new Date().toISOString(),
    });

    const accept = await app.request("/api/concepts/clusters/cluster-scan/accept", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ mode: "merge_pending" }),
    });
    expect(accept.status).toBe(200);

    // 扫描（等价 watcher/校准路径）：主词候选必须保留且带并入别名，绝不出现假空列表
    await services.documents.scanLibrary();
    const list = ListConceptsResponseSchema.parse(
      await (await app.request("/api/concepts?status=pending")).json(),
    );
    const jwtCard = list.items.find((card) => card.name === "jwt");
    expect(jwtCard).toBeTruthy();
    expect(services.store.getPendingConcept("jwt")?.draft_aliases).toEqual(["json web token"]);
    expect(list.clusters ?? []).toHaveLength(0);
  });

  it("P0-4/P0-5：候选关系保留完整 evidence[]，且确认 pending 概念后自动升级端点无需重跑发现", async () => {
    const { app, services } = await seedWorld();
    const doc = services.store.listDocuments()[0]!;
    const ev = {
      document_id: doc.document.id,
      relative_path: doc.document.relative_path,
      content_hash: doc.document.content_hash,
      locator: "L6",
      excerpt: "JWT 依赖签名密钥。",
    };
    services.store.upsertPendingConcept({
      pending_key: "jwt",
      origin: "llm_discovery",
      run_id: "run-p05",
      name: "JWT",
      certification: "pending",
      draft_summary: "无状态令牌。",
      evidence: [ev],
    });
    services.store.upsertPendingConcept({
      pending_key: "签名密钥",
      origin: "llm_discovery",
      run_id: "run-p05",
      name: "签名密钥",
      certification: "pending",
      draft_summary: "用于防篡改签名。",
      evidence: [ev],
    });
    services.store.insertPendingRelation({
      pending_rel_id: "rel-p05",
      run_id: "run-p05",
      source_ref_kind: "pending",
      source_ref: "jwt",
      source_name: "JWT",
      target_ref_kind: "pending",
      target_ref: "签名密钥",
      target_name: "签名密钥",
      relation_type: "DEPENDS_ON",
      rationale: "JWT 依赖签名密钥防篡改。",
      evidence: [ev],
      created_at: new Date().toISOString(),
    });

    // P0-4：回读必须完整保留 evidence[]
    const readBack = services.store.getPendingRelation("rel-p05");
    expect(readBack?.evidence).toHaveLength(1);
    expect(readBack?.evidence[0]?.locator).toBe("L6");

    // 确认双端 pending 概念（无需重跑发现）
    const c1Res = await app.request("/api/concepts/confirm", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        pending_key: "jwt",
        name: "JWT",
        summary: "无状态令牌。",
        key_points: ["三段 Base64 组成"],
      }),
    });
    expect(c1Res.status).toBe(200);
    const c1 = (await c1Res.json()) as { concept: { id: string } };

    const c2Res = await app.request("/api/concepts/confirm", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        pending_key: "签名密钥",
        name: "签名密钥",
        summary: "用于防篡改签名。",
        key_points: ["须定期轮换"],
      }),
    });
    expect(c2Res.status).toBe(200);

    // P0-5：不重跑发现，直接在 JWT 详情即可看到已升级的候选关系，且确认后 relations.yaml 含完整 evidence[]
    const detailRes = await app.request(`/api/concepts/${c1.concept.id}`);
    expect(detailRes.status).toBe(200);
    const detail = (await detailRes.json()) as {
      pending_relations: Array<{ pending_rel_id: string; evidence: Array<{ locator: string }> }>;
    };
    expect(detail.pending_relations).toHaveLength(1);
    expect(detail.pending_relations[0]?.pending_rel_id).toBe("rel-p05");
    expect(detail.pending_relations[0]?.evidence).toHaveLength(1);

    const confirmRel = await app.request("/api/relations/pending/rel-p05/confirm", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({}),
    });
    expect(confirmRel.status).toBe(200);
    const relJson = (await confirmRel.json()) as {
      relation: { evidence: Array<{ locator: string; excerpt: string }> };
    };
    expect(relJson.relation.evidence).toHaveLength(1);
    expect(relJson.relation.evidence[0]?.excerpt).toBe("JWT 依赖签名密钥。");
  });
});

function normalizeKey(name: string): string {
  return name.trim().replace(/\s+/g, " ").toLowerCase().normalize("NFKC");
}
