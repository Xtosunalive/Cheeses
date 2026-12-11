import fs from "node:fs";
import path from "node:path";
import { LOCAL_OWNER_AUTH_CONTEXT } from "@cheeses/shared";
import { describe, expect, it } from "vitest";
import { createTempVault } from "../../../../vitest.setup.js";
import { createApp } from "../../src/app.js";
import { SqliteFtsReadModelStore } from "../../src/core/sqlite-store.js";
import {
  buildCrossAuthorClusterProposalInput,
  buildRelationProvenanceBaseSnapshot,
  collectCrossAuthorSynonymClusters,
  resolvePendingRelationCrossUserProvenance,
} from "../../src/domains/ai/cross-user-growth.js";
import { readOrgUserDirectory } from "../../src/domains/ai/org-pii-bridge.js";

/**
 * M18 / R18 / AC-R18-01 跨人网络效应与组织桥接测试（剧本 21 ①③，零假边红线）：
 * - 跨作者 Stage 2 同义归并组 → 自动路由 Steward 提案（经 talos/proposals 既有机制，
 *   幂等不重复建单），base_snapshot.author_user_ids 双端作者去重保序 +
 *   cross_user_provenance 含 `姓名（部门 · 角色）` 消歧标签；
 * - 零假边：纯共现（两作者文档同名表达）不产生任何候选关系/正式关系，图谱 0 渲染语义
 *   不动（确认前 pending_relation 不入 relations 集合）；
 * - 跨作者候选关系双端出处标注解析与推审快照（非跨作者恒空快照）；
 * - 组织 PII 桥接：目录只读 + displayLabelOf；PII 词源护栏（LLM 提示词/审计器零
 *   import org-pii-bridge，静态断言）。
 * 全程 os.tmpdir() 隔离、零真实网络。
 */

const openStores: Array<() => void> = [];

interface GrowthWorld {
  services: ReturnType<typeof createApp>["services"];
  cleanup: () => void;
}

async function seedGrowthWorld(prefix: string): Promise<GrowthWorld> {
  const vault = createTempVault(prefix);
  fs.mkdirSync(path.join(vault.realDir, "notes"), { recursive: true });
  fs.writeFileSync(path.join(vault.realDir, "notes/alice.md"), "李明的架构笔记正文\n", "utf8");
  fs.writeFileSync(path.join(vault.realDir, "notes/bob.md"), "李明的会计笔记正文\n", "utf8");
  const { services } = createApp({ libraryRealDir: vault.realDir, watcherEnabled: false });
  await services.documents.scanLibrary();
  openStores.push(() => {
    if (services.store instanceof SqliteFtsReadModelStore) {
      services.store.close();
    }
  });

  // 两位作者各归一篇文章（同名「李明」，不同部门角色）
  const now = new Date().toISOString();
  const baseDoc = {
    content_hash: "",
    acknowledged_hash: "",
    status: "synced" as const,
    source_root: "default",
    mount_status: "mounted" as const,
    excluded_by_blacklist: false,
    ingested_at: now,
    acknowledged_at: now,
  };
  services.store.setRuntimeDocument({
    document: {
      ...baseDoc,
      id: "11111111-1111-4111-8111-111111111111",
      relative_path: "notes/alice.md",
      title: "alice",
      content_hash: "sha256:alice",
      acknowledged_hash: "sha256:alice",
      author_user_id: "user-alice",
    },
    content_markdown: "李明的架构笔记正文",
    wikilinks: [],
  });
  services.store.setRuntimeDocument({
    document: {
      ...baseDoc,
      id: "22222222-2222-4222-8222-222222222222",
      relative_path: "notes/bob.md",
      title: "bob",
      content_hash: "sha256:bob",
      acknowledged_hash: "sha256:bob",
      author_user_id: "user-bob",
    },
    content_markdown: "李明的会计笔记正文",
    wikilinks: [],
  });

  // 组织目录：两个同名「李明」，部门+角色不同（同名异人消歧）
  services.collab.db
    .prepare(
      "INSERT INTO org_departments (dept_id, name, parent_dept_id, external_ref, synced_at) VALUES (?, ?, NULL, NULL, ?)",
    )
    .run("dept-rd", "研发部", now);
  services.collab.db
    .prepare(
      "INSERT INTO org_departments (dept_id, name, parent_dept_id, external_ref, synced_at) VALUES (?, ?, NULL, NULL, ?)",
    )
    .run("dept-fin", "财务部", now);
  services.collab.db
    .prepare(
      "INSERT INTO org_users (user_id, external_ref, employee_code, name, aliases_json, department_id, role_title, email, phone, status, source, updated_at) VALUES (?, ?, ?, ?, '[]', ?, ?, '', '', 'active', 'local', ?)",
    )
    .run("user-alice", "alice-ref", "E001", "李明", "dept-rd", "架构师", now);
  services.collab.db
    .prepare(
      "INSERT INTO org_users (user_id, external_ref, employee_code, name, aliases_json, department_id, role_title, email, phone, status, source, updated_at) VALUES (?, ?, ?, ?, '[]', ?, ?, '', '', 'active', 'local', ?)",
    )
    .run("user-bob", "bob-ref", "E002", "李明", "dept-fin", "会计", now);

  // 双方各自的 pending 候选（证据分别指向本人文档 → 归属作者确定性推导）
  services.store.upsertPendingConcept({
    pending_key: "研发侧同义词",
    origin: "llm_discovery",
    run_id: "run-m18",
    name: "研发侧同义词",
    certification: "pending",
    owner_user_id: "user-alice",
    draft_summary: "研发侧的表述。",
    draft_key_points: [],
    draft_properties: {},
    evidence: [
      {
        document_id: "11111111-1111-4111-8111-111111111111",
        relative_path: "notes/alice.md",
        content_hash: "sha256:alice",
        locator: "L1",
        excerpt: "李明的架构笔记正文",
      },
    ],
    discovered_at: now,
  } as never);
  services.store.upsertPendingConcept({
    pending_key: "财务侧同义词",
    origin: "llm_discovery",
    run_id: "run-m18",
    name: "财务侧同义词",
    certification: "pending",
    owner_user_id: "user-bob",
    draft_summary: "财务侧的表述。",
    draft_key_points: [],
    draft_properties: {},
    evidence: [
      {
        document_id: "22222222-2222-4222-8222-222222222222",
        relative_path: "notes/bob.md",
        content_hash: "sha256:bob",
        locator: "L1",
        excerpt: "李明的会计笔记正文",
      },
    ],
    discovered_at: now,
  } as never);

  // Stage 2 跨作者同义归并组（合并两作者候选）
  // 剧本 21① 最常见形态：primary=A 作者文档词形、次词=B 作者文档词形（次词列表不含主词）
  services.store.insertSynonymCluster({
    cluster_id: "cluster-m18-cross",
    run_id: "run-m18",
    target_mode: "merge_pending",
    primary_key: "研发侧同义词",
    member_pending_keys: ["财务侧同义词"],
    rationale: "同一事物两种写法。",
    created_at: now,
  });
  return {
    services,
    cleanup: () => {
      services.collab.close();
      if ("close" in services.store && typeof services.store.close === "function") {
        services.store.close();
      }
      fs.rmSync(vault.dir, { recursive: true, force: true });
    },
  };
}

describe("M18 跨人网络效应（AC-R18-01，零假边红线）", () => {
  it("跨作者同义归并自动路由 Steward 提案：talos/proposals 既有机制、双端作者去重保序、部门消歧标签、幂等", async () => {
    const world = await seedGrowthWorld("cheeses-m18-growth-");
    const { services } = world;
    try {
      // 组合根 HTTP 发现链路（routes/ai.ts → talos.routeCrossAuthorSynonymClusters）
      const routed = services.talosGate.routeCrossAuthorSynonymClusters(LOCAL_OWNER_AUTH_CONTEXT);
      expect(routed).toBe(1);

      const proposals = services.triageQueue.listProposals(LOCAL_OWNER_AUTH_CONTEXT, {
        scope: "steward_queue",
      });
      const clusterProposal = proposals.items.find(
        (p) => p.target_kind === "cluster" && p.action_id === "cluster.accept",
      );
      expect(clusterProposal).toBeDefined();
      const snapshot = clusterProposal!.base_snapshot as Record<string, unknown>;
      // 键名契约（Web 消费面）：author_user_ids 双端作者、去重保序
      expect(snapshot.author_user_ids).toEqual(["user-alice", "user-bob"]);
      const provenance = snapshot.cross_user_provenance as {
        cross_author: boolean;
        routed_by: string;
        authors: Array<{ user_id: string; display_label: string | null }>;
        primary_name: string;
        member_names: string[];
      };
      expect(provenance.cross_author).toBe(true);
      expect(provenance.routed_by).toBe("stage2_discovery");
      expect(provenance.authors).toEqual([
        { user_id: "user-alice", display_label: "李明（研发部 · 架构师）" },
        { user_id: "user-bob", display_label: "李明（财务部 · 会计）" },
      ]);
      expect(provenance.member_names).toEqual(["研发侧同义词", "财务侧同义词"]);
      // patch_payload 严格保持 ClusterAcceptRequest 形态（不带展示性出处键）
      expect(Object.keys(clusterProposal!.patch_payload).sort()).toEqual(["mode"]);
      expect(clusterProposal!.patch_payload.mode).toBe("merge_pending");

      // 幂等：同组已有 pending 提案不重复建单
      expect(services.talosGate.routeCrossAuthorSynonymClusters(LOCAL_OWNER_AUTH_CONTEXT)).toBe(0);
    } finally {
      world.cleanup();
    }
  });

  it("DEF-2 回归：两词跨作者形态（primary=A 作者词、次词=B 作者词）必须路由 Steward 提案；同作者组不路由", async () => {
    const world = await seedGrowthWorld("cheeses-m18-growth-two-word-");
    const { services } = world;
    try {
      // 收口前缺陷复现形态：primary=A 作者词、member 仅 B 作者词——修复前作者集合恒 1，漏路由
      expect(services.talosGate.routeCrossAuthorSynonymClusters(LOCAL_OWNER_AUTH_CONTEXT)).toBe(1);
      const proposals = services.triageQueue.listProposals(LOCAL_OWNER_AUTH_CONTEXT, {
        scope: "steward_queue",
      });
      const routed = proposals.items.find((p) => p.target_kind === "cluster");
      expect(routed?.base_snapshot.author_user_ids).toEqual(["user-alice", "user-bob"]);

      // 同作者组（主词与次词均同一作者）→ 非跨作者，不建提案
      services.store.upsertPendingConcept({
        pending_key: "同作者次词",
        origin: "llm_discovery",
        run_id: "run-m18",
        name: "同作者次词",
        certification: "pending",
        owner_user_id: "user-alice",
        draft_summary: "同作者的另一表述。",
        draft_key_points: [],
        draft_properties: {},
        evidence: [
          {
            document_id: "11111111-1111-4111-8111-111111111111",
            relative_path: "notes/alice.md",
            content_hash: "sha256:alice",
            locator: "L1",
            excerpt: "李明的架构笔记正文",
          },
        ],
        discovered_at: new Date().toISOString(),
      } as never);
      services.store.insertSynonymCluster({
        cluster_id: "cluster-m18-same-author",
        run_id: "run-m18",
        target_mode: "merge_pending",
        primary_key: "研发侧同义词",
        member_pending_keys: ["同作者次词"],
        rationale: "同作者两种写法。",
        created_at: new Date().toISOString(),
      });
      expect(services.talosGate.routeCrossAuthorSynonymClusters(LOCAL_OWNER_AUTH_CONTEXT)).toBe(0);
    } finally {
      world.cleanup();
    }
  });

  it("零假边红线：跨作者归并/解析不产生任何候选关系与正式关系（确认前图谱 0 渲染语义不动）", async () => {
    const world = await seedGrowthWorld("cheeses-m18-zero-fake-");
    const { services } = world;
    try {
      services.talosGate.routeCrossAuthorSynonymClusters(LOCAL_OWNER_AUTH_CONTEXT);
      // 纯共现（两作者文档同名「李明」）没有产生任何边
      expect(services.store.listPendingRelations()).toEqual([]);
      expect(services.store.listRelations()).toEqual([]);
      // 解析器只读：对既有候选关系只做标注解析，绝不推导/插入边
      const relationProvenance = resolvePendingRelationCrossUserProvenance(services.store, {
        pending_rel_id: "rel-x",
        run_id: "run-m18",
        source_ref_kind: "pending",
        source_ref: "研发侧同义词",
        source_name: "研发侧同义词",
        target_ref_kind: "pending",
        target_ref: "财务侧同义词",
        target_name: "财务侧同义词",
        relation_type: "RELATED_TO",
        rationale: "语义相关。",
        evidence: [],
        owner_user_id: "user-alice",
        created_at: new Date().toISOString(),
      } as never);
      expect(relationProvenance.cross_author).toBe(true);
      expect(relationProvenance.author_user_ids).toEqual(["user-alice", "user-bob"]);
      expect(
        buildRelationProvenanceBaseSnapshot(relationProvenance).cross_user_provenance,
      ).toBeDefined();
      expect(
        buildRelationProvenanceBaseSnapshot({
          ...relationProvenance,
          cross_author: false,
          author_user_ids: ["user-alice"],
        }),
      ).toEqual({});
      expect(services.store.listPendingRelations()).toEqual([]);
    } finally {
      world.cleanup();
    }
  });

  it("纯函数层：collectCrossAuthorSynonymClusters 识别双作者、buildCrossAuthorClusterProposalInput 组装提案输入", async () => {
    const world = await seedGrowthWorld("cheeses-m18-pure-");
    const { services } = world;
    try {
      const clusters = collectCrossAuthorSynonymClusters(services.store);
      expect(clusters).toHaveLength(1);
      expect(clusters[0]!.cluster_id).toBe("cluster-m18-cross");
      expect(clusters[0]!.author_user_ids).toEqual(["user-alice", "user-bob"]);
      expect(clusters[0]!.member_names).toEqual(["研发侧同义词", "财务侧同义词"]);

      const input = buildCrossAuthorClusterProposalInput(services.store, clusters[0]!, {
        "user-alice": "李明（研发部 · 架构师）",
        "user-bob": null,
      });
      expect(input.target_kind).toBe("cluster");
      expect(input.action_id).toBe("cluster.accept");
      expect(input.patch_payload).toEqual({ mode: "merge_pending" });
      expect((input.base_snapshot as Record<string, unknown>).author_user_ids).toEqual([
        "user-alice",
        "user-bob",
      ]);
    } finally {
      world.cleanup();
    }
  });

  it("组织 PII 桥接：目录只读 + displayLabelOf（零软模板填表）；LLM 提示词/审计器零 import org-pii-bridge", async () => {
    const world = await seedGrowthWorld("cheeses-m18-org-bridge-");
    const { services } = world;
    try {
      const directory = readOrgUserDirectory(services.collab);
      expect(directory.users).toHaveLength(2);
      expect(directory.displayLabelOf("user-alice")).toBe("李明（研发部 · 架构师）");
      expect(directory.displayLabelOf("user-bob")).toBe("李明（财务部 · 会计）");
      expect(directory.displayLabelOf("unknown-user")).toBeNull();
      expect(directory.displayLabelOf(null)).toBeNull();
      expect(directory.findByUserId("user-bob")?.department_name).toBe("财务部");

      // PII 词源护栏（静态）：LLM 出域链路与审计器绝不引入组织目录桥
      const serverSrc = path.join(__dirname, "../../src");
      const forbiddenFiles = [
        "domains/ai/prompt-fence.ts",
        "domains/ai/discovery-llm-call.ts",
        "domains/ai/wiki-drafter-support.ts",
        "domains/ai/discovery-audit.ts",
        "domains/ai/pii-guard.ts",
      ];
      for (const rel of forbiddenFiles) {
        const source = fs.readFileSync(path.join(serverSrc, rel), "utf8");
        expect(source.includes("org-pii-bridge"), `${rel} 不得引入 org-pii-bridge`).toBe(false);
      }
    } finally {
      world.cleanup();
    }
  });

  it("GET /api/concepts/:id 返回挂载的跨人同义归并脱敏视图与候选关系双端端点作者 ID", async () => {
    const world = await seedGrowthWorld("cheeses-m18-concept-tabs-");
    const { services } = world;
    try {
      const conceptA = await services.ontology.createConcept(
        {
          name: "核心网关",
          summary: "研发部维护的统一网关概念。",
          key_points: [],
          aliases: [],
          tags: [],
          properties: {},
        },
        {
          kind: "user",
          account_id: "acc-alice",
          user_id: "user-alice",
          system_role: "owner",
          steward_domain_ids: [],
        },
      );
      const conceptB = await services.ontology.createConcept(
        {
          name: "费用核算",
          summary: "财务部维护的核算概念。",
          key_points: [],
          aliases: [],
          tags: [],
          properties: {},
        },
        {
          kind: "user",
          account_id: "acc-bob",
          user_id: "user-bob",
          system_role: "owner",
          steward_domain_ids: [],
        },
      );

      services.store.insertSynonymCluster({
        cluster_id: "cluster-attach-cross",
        run_id: "run-m18",
        target_mode: "attach_certified",
        primary_key: conceptA.concept.id,
        member_pending_keys: ["财务侧同义词"],
        rationale: "财务侧文档称其为财务侧同义词。",
        created_at: new Date().toISOString(),
      });
      services.store.insertPendingRelation({
        pending_rel_id: "rel-cross-certified",
        run_id: "run-m18",
        source_ref_kind: "concept",
        source_ref: conceptA.concept.id,
        source_name: "核心网关",
        target_ref_kind: "concept",
        target_ref: conceptB.concept.id,
        target_name: "费用核算",
        relation_type: "RELATED_TO",
        rationale: "跨部门语义关联。",
        evidence: [
          {
            document_id: "22222222-2222-4222-8222-222222222222",
            relative_path: "notes/bob.md",
            content_hash: "sha256:bob",
            locator: "L1",
            excerpt: "李明的财务笔记正文",
          },
        ],
        created_at: new Date().toISOString(),
      });

      const detail = services.ontology.getConceptDetail(conceptA.concept.id, {
        kind: "user",
        account_id: "acc-alice",
        user_id: "user-alice",
        system_role: "contributor",
        steward_domain_ids: [],
      });

      expect(detail.synonym_clusters).toHaveLength(1);
      expect(detail.synonym_clusters?.[0]?.cross_author).toBe(true);
      expect(detail.synonym_clusters?.[0]?.author_user_ids).toEqual(["user-alice", "user-bob"]);
      expect(JSON.stringify(detail.synonym_clusters)).not.toContain("notes/bob.md");

      expect(detail.pending_relations).toHaveLength(1);
      expect(detail.pending_relations?.[0]?.source_author_user_id).toBe("user-alice");
      expect(detail.pending_relations?.[0]?.target_author_user_id).toBe("user-bob");
    } finally {
      world.cleanup();
    }
  });
});
