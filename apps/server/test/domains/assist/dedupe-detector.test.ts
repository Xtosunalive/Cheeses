import fs from "node:fs";
import path from "node:path";
import { type ConceptWriteResponse, normalizeTerm } from "@cheeses/shared";
import { describe, expect, it } from "vitest";
import { createTempVault } from "../../../../../vitest.setup.js";
import { createApp } from "../../../src/app.js";
import { SqliteFtsReadModelStore } from "../../../src/core/sqlite-store.js";
import type {
  CleanupItem,
  CleanupKind,
  CleanupScanOptions,
} from "../../../src/domains/assist/index.js";
import { STALE_UPDATED_DAYS, scanCleanupItems } from "../../../src/domains/assist/index.js";

/**
 * v3.0 M23 去重候选探测器镜像单测（VAL-14）：concept↔pending exact_norm 主信号、
 * 短英文词 / 跨域强制标歧义、fts_neighbor 弱信号、ignored 指纹永不复现，
 * 以及清洁度扫描器 5 类判定（AC-R2-12）。
 */

const LOCAL_OWNER = {
  kind: "user" as const,
  account_id: "local-owner",
  user_id: "local-owner",
  system_role: "owner" as const,
  steward_domain_ids: [],
};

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

describe("AssistService.scanDedupe 去重候选探测（VAL-14）", () => {
  it("concept↔pending exact_norm 命中：ref_kind 对、recommended_action=attach_pending_to_concept", async () => {
    const vault = createTempVault("cheeses-assist-dedupe-attach-");
    writeVaultFile(
      vault.realDir,
      "notes/ml.md",
      "# 机器学习笔记\n\n相关概念见 [[机器学习]] 双链。\n",
    );
    const { services } = createApp({ libraryRealDir: vault.realDir, watcherEnabled: false });
    await services.documents.scanLibrary();

    const confirmed: ConceptWriteResponse = await services.command.confirmConcept({
      pending_key: normalizeTerm("机器学习"),
      name: "机器学习",
      summary: "从数据中学习规律的算法分支。",
      key_points: ["要点一"],
      aliases: [],
      tags: [],
      properties: {},
    });
    // 确认后 pending 已被剪枝，此处复植同名候选（对应他端文档再次双链入库的真实场景）
    const doc = services.store.listDocuments()[0]!;
    services.store.upsertPendingConcept({
      pending_key: normalizeTerm("机器学习"),
      origin: "wikilink",
      run_id: "",
      name: "机器学习",
      certification: "pending",
      evidence: [
        {
          document_id: doc.document.id,
          relative_path: doc.document.relative_path,
          content_hash: doc.document.content_hash,
          locator: "L3",
          excerpt: "相关概念见 [[机器学习]] 双链。",
        },
      ],
    });

    const scan = services.assist.scanDedupe({});
    const candidate = scan.items.find(
      (item) =>
        (item.left_ref.ref_kind === "concept" && item.right_ref.ref_kind === "pending") ||
        (item.left_ref.ref_kind === "pending" && item.right_ref.ref_kind === "concept"),
    );
    expect(candidate).toBeDefined();
    expect(candidate!.match_reason).toBe("exact_norm");
    expect(candidate!.score).toBe(1);
    expect(candidate!.recommended_action).toBe("attach_pending_to_concept");
    expect(candidate!.ambiguous).toBe(false);
    expect(candidate!.requires_steward_approval).toBe(false);
    const conceptSide =
      candidate!.left_ref.ref_kind === "concept" ? candidate!.left_ref : candidate!.right_ref;
    const pendingSide =
      candidate!.left_ref.ref_kind === "pending" ? candidate!.left_ref : candidate!.right_ref;
    expect(conceptSide.ref_id).toBe(confirmed.concept.id);
    expect(pendingSide.ref_id).toBe(normalizeTerm("机器学习"));
    expect(pendingSide.evidence_preview[0]?.document_id).toBe(doc.document.id);
    closeStore(services.store);
    vault.cleanup();
  });

  it("短英文词与跨知识域候选强制 ambiguous=true（禁止无脑批量合并）", async () => {
    const vault = createTempVault("cheeses-assist-dedupe-ambig-");
    writeVaultFile(vault.realDir, "notes/ai.md", "# AI\n\n见 [[AI]] 与 [[向量数据库]]。\n");
    const { services } = createApp({ libraryRealDir: vault.realDir, watcherEnabled: false });
    await services.documents.scanLibrary();

    await services.command.createConcept({
      name: "AI",
      summary: "人工智能总称。",
      key_points: ["要点一"],
      aliases: [],
      tags: [],
      properties: {},
      allow_duplicate_name: true,
    });
    const domainB = (
      await services.domains.createDomain(
        {
          name: "第二域",
          match_tags: [],
          linked_doc_ids: [],
          linked_dir_prefixes: [],
          linked_concept_ids: [],
        },
        LOCAL_OWNER,
      )
    ).domain;
    const vdb = await services.command.createConcept({
      name: "向量数据库",
      summary: "面向向量检索的数据库。",
      key_points: ["要点一"],
      domain_ids: [domainB.id],
      aliases: [],
      tags: [],
      properties: {},
      allow_duplicate_name: true,
    });
    const doc = services.store.listDocuments()[0]!;
    const evidence = [
      {
        document_id: doc.document.id,
        relative_path: doc.document.relative_path,
        content_hash: doc.document.content_hash,
        locator: "L3",
        excerpt: "见 [[AI]] 与 [[向量数据库]]。",
      },
    ];
    services.store.upsertPendingConcept({
      pending_key: normalizeTerm("AI"),
      origin: "wikilink",
      run_id: "",
      name: "AI",
      certification: "pending",
      evidence,
    });
    services.store.upsertPendingConcept({
      pending_key: normalizeTerm("向量数据库"),
      origin: "wikilink",
      run_id: "",
      name: "向量数据库",
      certification: "pending",
      evidence,
    });

    const scan = services.assist.scanDedupe({});
    const aiCandidate = scan.items.find(
      (item) =>
        item.ambiguity_reasons.includes("short_english_term") &&
        (item.left_ref.name === "AI" || item.right_ref.name === "AI"),
    );
    expect(aiCandidate).toBeDefined();
    expect(aiCandidate!.ambiguous).toBe(true);
    expect(aiCandidate!.ambiguity_reasons).toContain("short_english_term");
    expect(scan.ambiguous_count).toBeGreaterThanOrEqual(2);

    const crossDomainCandidate = scan.items.find(
      (item) =>
        item.ambiguity_reasons.includes("cross_domain") &&
        (item.left_ref.ref_id === vdb.concept.id || item.right_ref.ref_id === vdb.concept.id),
    );
    expect(crossDomainCandidate).toBeDefined();
    expect(crossDomainCandidate!.cross_domain).toBe(true);
    expect(crossDomainCandidate!.requires_steward_approval).toBe(true);
    closeStore(services.store);
    vault.cleanup();
  });

  it("fts_neighbor 弱信号：名称包含关系的近邻对记 0.6 分；domain_id 过滤生效", async () => {
    const vault = createTempVault("cheeses-assist-dedupe-fts-");
    writeVaultFile(vault.realDir, "notes/jwt.md", "# JWT\n\n见 [[JWT]] 与 [[JWT 令牌]]。\n");
    const { services } = createApp({ libraryRealDir: vault.realDir, watcherEnabled: false });
    await services.documents.scanLibrary();
    const jwt = await services.command.createConcept({
      name: "JWT",
      summary: "JSON Web Token 令牌格式。",
      key_points: ["要点一"],
      aliases: [],
      tags: [],
      properties: {},
      allow_duplicate_name: true,
    });
    const doc = services.store.listDocuments()[0]!;
    services.store.upsertPendingConcept({
      pending_key: normalizeTerm("JWT 令牌"),
      origin: "wikilink",
      run_id: "",
      name: "JWT 令牌",
      certification: "pending",
      evidence: [
        {
          document_id: doc.document.id,
          relative_path: doc.document.relative_path,
          content_hash: doc.document.content_hash,
          locator: "L3",
          excerpt: "见 [[JWT]] 与 [[JWT 令牌]]。",
        },
      ],
    });

    const scan = services.assist.scanDedupe({});
    const ftsCandidate = scan.items.find((item) => item.match_reason === "fts_neighbor");
    expect(ftsCandidate).toBeDefined();
    expect(ftsCandidate!.score).toBe(0.6);
    const sideIds = [ftsCandidate!.left_ref.ref_id, ftsCandidate!.right_ref.ref_id];
    expect(sideIds).toContain(jwt.concept.id);
    expect(sideIds).toContain(normalizeTerm("JWT 令牌"));

    const filtered = services.assist.scanDedupe({ domain_id: "no-such-domain" });
    expect(filtered.total).toBe(0);
    closeStore(services.store);
    vault.cleanup();
  });

  it("ignored 指纹永不复现：采纳侧忽略后重扫描不再出现该候选", async () => {
    const vault = createTempVault("cheeses-assist-dedupe-ignore-");
    writeVaultFile(vault.realDir, "notes/ml.md", "# ML\n\n相关概念见 [[机器学习]] 双链。\n");
    const { services } = createApp({ libraryRealDir: vault.realDir, watcherEnabled: false });
    await services.documents.scanLibrary();
    const confirmed = await services.command.confirmConcept({
      pending_key: normalizeTerm("机器学习"),
      name: "机器学习",
      summary: "从数据中学习规律的算法分支。",
      key_points: ["要点一"],
      aliases: [],
      tags: [],
      properties: {},
    });
    const doc = services.store.listDocuments()[0]!;
    services.store.upsertPendingConcept({
      pending_key: normalizeTerm("机器学习"),
      origin: "wikilink",
      run_id: "",
      name: "机器学习",
      certification: "pending",
      evidence: [
        {
          document_id: doc.document.id,
          relative_path: doc.document.relative_path,
          content_hash: doc.document.content_hash,
          locator: "L3",
          excerpt: "相关概念见 [[机器学习]] 双链。",
        },
      ],
    });

    const before = services.assist.scanDedupe({});
    expect(before.total).toBeGreaterThanOrEqual(1);
    const rejected = await services.assistAdoption.rejectDedupe(
      {
        left_ref_kind: "concept",
        left_ref_id: confirmed.concept.id,
        right_ref_kind: "pending",
        right_ref_id: normalizeTerm("机器学习"),
      },
      LOCAL_OWNER,
    );
    expect(rejected.rejected).toBe(true);
    expect(rejected.entry.kind).toBe("dedupe");

    const after = services.assist.scanDedupe({});
    expect(after.items.some((item) => item.fingerprint === rejected.fingerprint)).toBe(false);
    closeStore(services.store);
    vault.cleanup();
  });
});

describe("scanCleanupItems 清洁度扫描（AC-R2-12，零模型调用）", () => {
  it("missing_summary / missing_evidence / isolated_node / stale_updated 判定", async () => {
    const vault = createTempVault("cheeses-assist-cleanup-");
    const { services } = createApp({ libraryRealDir: vault.realDir, watcherEnabled: false });
    // 简介 / 证据空缺属落盘后漂移态，这里以内存投影模拟（扫描器只读 store，不重读磁盘）
    const emptyCreated = await services.command.createConcept({
      name: "空概念",
      summary: "占位简介（内存投影中置空）。",
      key_points: ["要点一"],
      aliases: [],
      tags: [],
      properties: {},
      allow_duplicate_name: true,
    });
    const emptyRuntime = services.store.getConceptById(emptyCreated.concept.id)!;
    services.store.setRuntimeConcept({
      ...emptyRuntime,
      concept: { ...emptyRuntime.concept, summary: "", evidence: [] },
    });
    const empty = { concept: { ...emptyRuntime.concept, summary: "", evidence: [] } };
    const a = await services.command.createConcept({
      name: "概念甲",
      summary: "甲的简介。",
      key_points: ["要点一"],
      aliases: [],
      tags: [],
      properties: {},
      allow_duplicate_name: true,
    });
    const b = await services.command.createConcept({
      name: "概念乙",
      summary: "乙的简介。",
      key_points: ["要点一"],
      aliases: [],
      tags: [],
      properties: {},
      allow_duplicate_name: true,
    });
    const c = await services.command.createConcept({
      name: "概念丙",
      summary: "丙的简介。",
      key_points: ["要点一"],
      aliases: [],
      tags: [],
      properties: {},
      allow_duplicate_name: true,
    });
    // 主分量：甲-乙；丙为孤立点
    await services.command.createRelation({
      source_id: a.concept.id,
      target_id: b.concept.id,
      relation_type: "RELATED_TO",
      rationale: "镜像单测显式关联。",
      evidence: [],
    });

    const items: CleanupItem[] = scanCleanupItems(services.store, {
      now: new Date("2020-01-01T00:00:00Z"),
    });
    const kindsOf = (conceptId: string): CleanupKind[] =>
      items.filter((item) => item.concept_id === conceptId).map((item) => item.kind);
    expect(kindsOf(empty.concept.id)).toEqual(
      expect.arrayContaining(["missing_summary", "missing_evidence", "isolated_node"]),
    );
    expect(kindsOf(a.concept.id)).toContain("missing_evidence");
    expect(kindsOf(c.concept.id)).toContain("isolated_node");
    // 甲-乙构成唯一 size=2 分量即主分量 → 不产 isolated_subgraph
    expect(items.filter((item) => item.kind === "isolated_subgraph")).toHaveLength(0);

    // stale_updated：概念页 mtime 早于注入 now 默认阈值（STALE_UPDATED_DAYS=90）以上
    const staleOptions: CleanupScanOptions = {
      now: new Date(Date.now() + (STALE_UPDATED_DAYS + 10) * 24 * 60 * 60 * 1000),
      libraryRealDir: vault.realDir,
    };
    const staleItems = scanCleanupItems(services.store, staleOptions);
    expect(staleItems.some((item) => item.kind === "stale_updated")).toBe(true);
    closeStore(services.store);
    vault.cleanup();
  });

  it("碎片子图：size=1 孤立点与 size≥2 碎片严格互斥，主分量不上报", async () => {
    const vault = createTempVault("cheeses-assist-cleanup-sub-");
    const { services } = createApp({ libraryRealDir: vault.realDir, watcherEnabled: false });
    const ids: string[] = [];
    for (const name of ["节点一", "节点二", "节点三", "节点四", "节点五"]) {
      const created = await services.command.createConcept({
        name,
        summary: `${name}的简介。`,
        key_points: ["要点一"],
        aliases: [],
        tags: [],
        properties: {},
        allow_duplicate_name: true,
      });
      ids.push(created.concept.id);
    }
    // 主分量：一-二-三；碎片：四-五（size=2）
    await services.command.createRelation({
      source_id: ids[0]!,
      target_id: ids[1]!,
      relation_type: "RELATED_TO",
      rationale: "主分量边一。",
      evidence: [],
    });
    await services.command.createRelation({
      source_id: ids[1]!,
      target_id: ids[2]!,
      relation_type: "RELATED_TO",
      rationale: "主分量边二。",
      evidence: [],
    });
    await services.command.createRelation({
      source_id: ids[3]!,
      target_id: ids[4]!,
      relation_type: "RELATED_TO",
      rationale: "碎片分量边。",
      evidence: [],
    });

    const items = scanCleanupItems(services.store);
    const subgraphs = items.filter((item) => item.kind === "isolated_subgraph");
    expect(subgraphs).toHaveLength(1);
    expect([ids[3], ids[4]]).toContain(subgraphs[0]!.concept_id);
    expect(items.some((item) => item.kind === "isolated_node")).toBe(false);
    closeStore(services.store);
    vault.cleanup();
  });
});
