import fs from "node:fs";
import path from "node:path";
import { CheesesError, type ConceptWriteResponse, normalizeTerm } from "@cheeses/shared";
import { describe, expect, it } from "vitest";
import { createTempVault } from "../../../../../vitest.setup.js";
import { createApp } from "../../../src/app.js";
import { SqliteFtsReadModelStore } from "../../../src/core/sqlite-store.js";

/**
 * v3.0 M23 去重候选探测器镜像单测（VAL-14）：concept↔pending exact_norm 主信号、
 * 短英文词 / 跨域强制标歧义、fts_neighbor 弱信号、ignored 指纹永不复现，
 * （v3.0 M24 卫生归位：清洁度扫描 5 类判定单测已移至同目录 `cleanup-scanner.test.ts`。）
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

describe("AssistService.scanDedupe alias_glossary 召回路（v3.1 M25，ADR-104 / VAL-17）", () => {
  async function createNamedConcept(
    services: ReturnType<typeof createApp>["services"],
    name: string,
  ) {
    return services.command.createConcept({
      name,
      summary: `${name}的别名桥接镜像单测简介。`,
      key_points: ["要点一"],
      aliases: [],
      tags: [],
      properties: {},
      allow_duplicate_name: true,
    });
  }

  it("入表桥接同簇：canonical 与别名两概念入词典后 match_reason=alias_glossary、score=1；删表后不再命中", async () => {
    const vault = createTempVault("cheeses-assist-dedupe-glossary-");
    const { services } = createApp({ libraryRealDir: vault.realDir, watcherEnabled: false });
    const canonicalConcept = await createNamedConcept(services, "Kubernetes");
    const aliasConcept = await createNamedConcept(services, "K8s 集群");

    // 入表前：名称不等值、非包含近邻 → 无任何候选
    const before = services.assist.scanDedupe({});
    expect(
      before.items.filter((item) =>
        [item.left_ref.ref_id, item.right_ref.ref_id].every((id) =>
          [canonicalConcept.concept.id, aliasConcept.concept.id].includes(id),
        ),
      ),
    ).toHaveLength(0);

    await services.aliasGlossary.upsertAliasGlossaryEntry(
      { canonical: "Kubernetes", aliases: ["K8s 集群"], description: "容器编排平台" },
      LOCAL_OWNER,
    );
    const bridged = services.assist.scanDedupe({});
    const candidate = bridged.items.find(
      (item) =>
        [item.left_ref.ref_id, item.right_ref.ref_id].includes(canonicalConcept.concept.id) &&
        [item.left_ref.ref_id, item.right_ref.ref_id].includes(aliasConcept.concept.id),
    );
    expect(candidate).toBeDefined();
    expect(candidate!.match_reason).toBe("alias_glossary");
    expect(candidate!.score).toBe(1);
    expect(candidate!.recommended_action).toBe("merge_certified_alias");
    expect(candidate!.ambiguous).toBe(false);

    // 删表项后：桥接对不再命中
    await services.aliasGlossary.removeAliasGlossaryEntry("Kubernetes", LOCAL_OWNER);
    const afterRemoval = services.assist.scanDedupe({});
    expect(
      afterRemoval.items.filter((item) =>
        [item.left_ref.ref_id, item.right_ref.ref_id].every((id) =>
          [canonicalConcept.concept.id, aliasConcept.concept.id].includes(id),
        ),
      ),
    ).toHaveLength(0);
    closeStore(services.store);
    vault.cleanup();
  });

  it("无表项覆盖的 ≤3 短英文歧义词仍 ambiguous=true，批量合并整批 422（VAL-14 不回退）", async () => {
    const vault = createTempVault("cheeses-assist-dedupe-glossary-short-");
    writeVaultFile(vault.realDir, "notes/ai.md", "# AI\n\n见 [[AI]] 双链。\n");
    const { services } = createApp({ libraryRealDir: vault.realDir, watcherEnabled: false });
    await services.documents.scanLibrary();
    // 词典仅覆盖无关规范词：短英文词 AI 无表项覆盖
    await services.aliasGlossary.upsertAliasGlossaryEntry(
      { canonical: "Kubernetes", aliases: ["K8s 集群"] },
      LOCAL_OWNER,
    );
    const concept = await services.command.createConcept({
      name: "AI",
      summary: "人工智能总称。",
      key_points: ["要点一"],
      aliases: [],
      tags: [],
      properties: {},
      allow_duplicate_name: true,
    });
    const doc = services.store.listDocuments()[0]!;
    const pendingKey = normalizeTerm("AI");
    services.store.upsertPendingConcept({
      pending_key: pendingKey,
      origin: "wikilink",
      run_id: "",
      name: "AI",
      certification: "pending",
      evidence: [
        {
          document_id: doc.document.id,
          relative_path: doc.document.relative_path,
          content_hash: doc.document.content_hash,
          locator: "L3",
          excerpt: "见 [[AI]] 双链。",
        },
      ],
    });

    const scan = services.assist.scanDedupe({});
    const aiCandidate = scan.items.find(
      (item) => item.left_ref.ref_id === concept.concept.id && item.right_ref.ref_id === pendingKey,
    );
    expect(aiCandidate).toBeDefined();
    expect(aiCandidate!.match_reason).toBe("exact_norm");
    expect(aiCandidate!.ambiguous).toBe(true);
    expect(aiCandidate!.ambiguity_reasons).toContain("short_english_term");

    const versionBefore = services.store.getMeta().currentOntologyVersion;
    let thrown: unknown = null;
    await services.assistAdoption
      .batchAcceptDedupe(
        [
          {
            left_ref_kind: "concept",
            left_ref_id: concept.concept.id,
            right_ref_kind: "pending",
            right_ref_id: pendingKey,
          },
        ],
        LOCAL_OWNER,
      )
      .catch((err) => {
        thrown = err;
      });
    expect(thrown).toBeInstanceOf(CheesesError);
    expect((thrown as CheesesError).status).toBe(422);
    expect(JSON.stringify(thrown)).toContain("VAL-14");
    // 零写副作用：候选仍在、版本未 bump
    expect(services.store.getPendingConcept(pendingKey)).toBeDefined();
    expect(services.store.getMeta().currentOntologyVersion).toBe(versionBefore);
    closeStore(services.store);
    vault.cleanup();
  });

  it("与 exact_norm 同碰时保留 exact_norm（强信号优先级 exact_norm > alias_glossary）", async () => {
    const vault = createTempVault("cheeses-assist-dedupe-glossary-priority-");
    writeVaultFile(vault.realDir, "notes/k8s.md", "# K8s\n\n见 [[K8s]] 双链。\n");
    const { services } = createApp({ libraryRealDir: vault.realDir, watcherEnabled: false });
    await services.documents.scanLibrary();
    // 词典 canonical 与概念名等值：同名对同时命中 exact_norm 与 alias_glossary 桥接
    await services.aliasGlossary.upsertAliasGlossaryEntry(
      { canonical: "K8s", aliases: ["K8s 集群"] },
      LOCAL_OWNER,
    );
    const concept = await services.command.createConcept({
      name: "K8s",
      summary: "容器编排工具简称。",
      key_points: ["要点一"],
      aliases: [],
      tags: [],
      properties: {},
      allow_duplicate_name: true,
    });
    const doc = services.store.listDocuments()[0]!;
    const pendingKey = normalizeTerm("K8s");
    services.store.upsertPendingConcept({
      pending_key: pendingKey,
      origin: "wikilink",
      run_id: "",
      name: "K8s",
      certification: "pending",
      evidence: [
        {
          document_id: doc.document.id,
          relative_path: doc.document.relative_path,
          content_hash: doc.document.content_hash,
          locator: "L3",
          excerpt: "见 [[K8s]] 双链。",
        },
      ],
    });

    const scan = services.assist.scanDedupe({});
    const candidate = scan.items.find(
      (item) => item.left_ref.ref_id === concept.concept.id && item.right_ref.ref_id === pendingKey,
    );
    expect(candidate).toBeDefined();
    expect(candidate!.match_reason).toBe("exact_norm");
    expect(candidate!.score).toBe(1);
    closeStore(services.store);
    vault.cleanup();
  });

  it("词典背书豁免短词歧义（v3.1 返工轮 2 / #69）：入表后 exact 碰撞短词对 ambiguous=false 可批量合并；删表即恢复歧义", async () => {
    const vault = createTempVault("cheeses-assist-dedupe-glossary-waive-");
    writeVaultFile(vault.realDir, "notes/ai.md", "# AI\n\n见 [[AI]] 双链。\n");
    const { services } = createApp({ libraryRealDir: vault.realDir, watcherEnabled: false });
    await services.documents.scanLibrary();
    // 词典背书：短英文词 AI 归到规范词「人工智能」
    await services.aliasGlossary.upsertAliasGlossaryEntry(
      { canonical: "人工智能", aliases: ["AI"] },
      LOCAL_OWNER,
    );
    const concept = await services.command.createConcept({
      name: "AI",
      summary: "人工智能总称。",
      key_points: ["要点一"],
      aliases: [],
      tags: [],
      properties: {},
      allow_duplicate_name: true,
    });
    const doc = services.store.listDocuments()[0]!;
    const pendingKey = normalizeTerm("AI");
    services.store.upsertPendingConcept({
      pending_key: pendingKey,
      origin: "wikilink",
      run_id: "",
      name: "AI",
      certification: "pending",
      evidence: [
        {
          document_id: doc.document.id,
          relative_path: doc.document.relative_path,
          content_hash: doc.document.content_hash,
          locator: "L3",
          excerpt: "见 [[AI]] 双链。",
        },
      ],
    });

    const assertPair = () =>
      services.assist
        .scanDedupe({})
        .items.find(
          (item) =>
            item.left_ref.ref_id === concept.concept.id && item.right_ref.ref_id === pendingKey,
        );

    // 入表：exact_norm 优先级仍胜出，但词典背书豁免短词歧义 → 可批量合并
    const bridged = assertPair();
    expect(bridged).toBeDefined();
    expect(bridged!.match_reason).toBe("exact_norm");
    expect(bridged!.ambiguous).toBe(false);
    expect(bridged!.ambiguity_reasons).not.toContain("short_english_term");

    // 删表项：背书失效，护栏回归——同名碰撞短词对重新 ambiguous=true
    await services.aliasGlossary.removeAliasGlossaryEntry("人工智能", LOCAL_OWNER);
    const stripped = assertPair();
    expect(stripped).toBeDefined();
    expect(stripped!.match_reason).toBe("exact_norm");
    expect(stripped!.ambiguous).toBe(true);
    expect(stripped!.ambiguity_reasons).toContain("short_english_term");

    // 重新入表后批量合并整批成功（pending 被吸收）
    await services.aliasGlossary.upsertAliasGlossaryEntry(
      { canonical: "人工智能", aliases: ["AI"] },
      LOCAL_OWNER,
    );
    const okBatch = await services.assistAdoption.batchAcceptDedupe(
      [
        {
          left_ref_kind: "concept",
          left_ref_id: concept.concept.id,
          right_ref_kind: "pending",
          right_ref_id: pendingKey,
        },
      ],
      LOCAL_OWNER,
    );
    expect(okBatch.applied_count).toBe(1);
    expect(services.store.getPendingConcept(pendingKey)).toBeUndefined();
    closeStore(services.store);
    vault.cleanup();
  });
});
