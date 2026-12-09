import fs from "node:fs";
import path from "node:path";
import { expect, test } from "@playwright/test";
import {
  API_PATHS,
  AliasGlossaryResponseSchema,
  AliasGlossaryWriteResponseSchema,
  AuditChainVerifyResponseSchema,
  AuthSessionResponseSchema,
  ConceptDetailResponseSchema,
  ConceptGroupSummariesResponseSchema,
  ConceptTypesWriteResponseSchema,
  ConceptWriteResponseSchema,
  CreateRelationResponseSchema,
  DEFAULT_DOMAIN_DESCRIPTION,
  DEFAULT_DOMAIN_ID,
  DEFAULT_DOMAIN_NAME,
  DEFAULT_RELATION_TYPE_DEFS,
  type DedupeCandidate,
  DedupeScanResponseSchema,
  DocumentsTreeResponseSchema,
  DomainWriteResponseSchema,
  FarClusterHintsResponseSchema,
  GraphComponentsResponseSchema,
  ListConceptsResponseSchema,
  ListOrgUsersResponseSchema,
  ListPendingRelationsResponseSchema,
  OrgSyncResponseSchema,
  PutDomainStewardsResponseSchema,
  RelationImpactPreviewResponseSchema,
  RelationSuggestionsResponseSchema,
  SPEC_VERSION,
  ScanLibraryResponseSchema,
  apiPathHelpers,
  normalizeTerm,
} from "../../packages/shared/src/index.js";
import {
  ApiClient,
  type FileSnapshot,
  buildAuthModeExtraEnv,
  collectAllFilesRelative,
  snapshotVaultFiles,
} from "./api-e2e-context.js";
import {
  type IsolatedServerHandle,
  type IsolatedVault,
  createIsolatedVault,
  startIsolatedServer,
  writeTextFile,
} from "./fixtures.js";

/**
 * v3.1 M25 端到端全栈隔离回归·API & 真身分卷（`剧本 26` / 验 1–验 4 自动化绑定，ADR-104 / VAL-15 / VAL-17）。
 * 与本目录 `m25-alias-glossary-assist-insights.browser.spec.ts`（`剧本 27` 真浏览器与双主题实拍）
 * 互为分卷；两卷合计覆盖 `docs/releases/v3.1.md` 第三节验 1～验 4 的自动化绑定面，验 5
 * （`pnpm verify` + 隔离双跑全绿）由 B 阶段全量隔离双跑承担（本 A 阶段不运行 `pnpm test:e2e`）。
 * 本卷覆盖：
 * 1. 旧库零迁移（验 1 前半）：`ontology.yaml` 无 `alias_glossary` 启动扫盘 0 报错；
 *    `GET /api/ontology/alias-glossary` 返空表 + `ontology_version`；
 * 2. Owner 增/改/删表项（验 1）：落盘 `ontology.yaml#alias_glossary[]`、`ontology_version` 递增、
 *    哈希审计链可验证；canonical 重复 / 别名与规范词撞名返 422 `VAL-17` 且磁盘与版本零变化；
 * 3. 权限门（验 1）：Contributor 与 Domain Steward 读放行、写 POST/PUT/DELETE 一律 403 且逐字节零改盘；
 * 4. 去重桥接闭环（验 1 后半）：两彼此未互写 `aliases` 的概念经同一 canonical 桥接进同簇
 *    （`match_reason === "alias_glossary"`、`ambiguous === false`）；删表项后重扫不命中；
 *    无表项覆盖的 ≤3 短英文词对仍 `ambiguous=true` 且批量合并强传返 422；
 * 5. 窗口共现与行号下钻（验 2）：`L{n}` 行号证据命中 `window_cooccurrence.hits`
 *    （line/locator/excerpt 下钻）；`combined_score === round(0.5×共现 + 0.5×拓扑)` 逐字节正交
 *    （窗口级零加权）；越界行号证据文档级共现保留、窗口级降级；全程 0 未确认边泄漏；
 * 6. 多跳影响预览（验 3）：3 跳链与含环图 BFS（max_hops 截断 `truncated`、显式 visited 环截断）、
 *    `repointed_relations`、`hop_distribution` 全档；调用前后全库真身文件逐字节零写副作用；
 * 7. 图谱洞察（验 4 后半）：多分量布局分量数/`is_largest`；最大分量内 ≥5 跳远簇命中、相邻对不命中、
 *    响应无任何「推荐关系类型」字段；
 * 8. 分组汇总（验 4 前半）：`by_type`（含 `uncategorized` 殿后组）与 `by_lifecycle`
 *    （启用中/已退役）组级三计数与概念列表逐项对账。
 */

const RETIRED_CONCEPT_ID = "c0000025-0000-4000-8000-000000000001";
const RETIRED_CONCEPT_PATH = "concepts/retired-archived.md";

const WINDOW_NOTE_REL_PATH = "notes/m25-window.md";
const OUTLIER_NOTE_REL_PATH = "notes/m25-outlier.md";

const GLOSSARY_CANONICAL = "消息队列";
const GLOSSARY_ALIASES = ["消息中间件", "MessageQueue"];

function assertSnapshotsUnchanged(
  vaultDir: string,
  before: ReadonlyMap<string, FileSnapshot>,
  context: string,
): void {
  for (const [relPath, snap] of before) {
    const absPath = path.join(vaultDir, relPath);
    const current = fs.readFileSync(absPath);
    expect(Buffer.compare(current, snap.bytes), `${context}: ${relPath} 必须逐字节保持不变`).toBe(
      0,
    );
  }
}

/** 全库真身文件快照（仅排除 `.cheeses/` 派生索引目录；用于只读接口零写副作用断言）。 */
function snapshotAllTruthFiles(vaultDir: string): Map<string, FileSnapshot> {
  const relPaths = collectAllFilesRelative(vaultDir).filter((rel) => !rel.startsWith(".cheeses/"));
  return snapshotVaultFiles(vaultDir, relPaths);
}

/**
 * 构造无 `concept_types` 与无 `alias_glossary` 的旧版合法 `ontology/ontology.yaml`
 * （v3.0 M24 + v3.1 M25 双零迁移向后兼容基线）。
 */
function buildLegacyOntologyYamlWithoutM25Blocks(): string {
  const relationTypesYaml = DEFAULT_RELATION_TYPE_DEFS.map(
    (def) =>
      `  - key: ${def.key}\n    display_name: ${def.display_name}\n    acyclic: ${String(def.acyclic)}\n    ai_candidate: ${String(def.ai_candidate)}`,
  ).join("\n");

  return [
    `spec_version: "${SPEC_VERSION}"`,
    "ontology_version: 1",
    "domains:",
    `  - id: "${DEFAULT_DOMAIN_ID}"`,
    `    name: "${DEFAULT_DOMAIN_NAME}"`,
    `    description: "${DEFAULT_DOMAIN_DESCRIPTION}"`,
    '    color: "sky"',
    "    match_tags: []",
    "    linked_doc_ids: []",
    "    linked_dir_prefixes: []",
    "rules: []",
    "tags: []",
    "source_roots: []",
    "ignore_paths: []",
    "relation_types:",
    relationTypesYaml,
    "",
  ].join("\n");
}

/** 构造带 `lifecycle: "retired"` 的旧库已退役概念页（仅参与生命周期分组汇总核验）。 */
function buildRetiredConceptMarkdown(): string {
  return [
    "---",
    `spec_version: "${SPEC_VERSION}"`,
    `id: "${RETIRED_CONCEPT_ID}"`,
    "domain_ids:",
    `  - "${DEFAULT_DOMAIN_ID}"`,
    'name: "退役归档概念"',
    "aliases: []",
    'summary: "已退役生命周期的旧概念，仅参与生命周期分组汇总核验。"',
    "tags: []",
    'certification: "certified"',
    'lifecycle: "retired"',
    "ontology_version: 1",
    "properties: {}",
    "evidence: []",
    "---",
    "",
    "# 退役归档概念",
    "",
    "## 说明与思考",
    "该概念已退役，不进入去重 / 建图 / 图谱分量等活跃集派生，仅保留在分组汇总里。",
    "",
  ].join("\n");
}

/** 扫盘注册后的种子文档记录（证据引用三要素）。 */
interface SeedDocRecord {
  readonly id: string;
  readonly relative_path: string;
  readonly content_hash: string;
}

function requireSeedDoc(doc: SeedDocRecord | undefined, label: string): SeedDocRecord {
  expect(doc, `${label}必须在 beforeAll 扫盘后就绪`).toBeDefined();
  if (!doc) throw new Error(`missing seed document: ${label}`);
  return doc;
}

function aliasGlossaryByCanonicalPath(canonical: string): string {
  return `${API_PATHS.ONTOLOGY_ALIAS_GLOSSARY}/${encodeURIComponent(canonical)}`;
}

function impactPreviewUrl(sourceId: string, targetId: string, maxHops: number): string {
  const params = new URLSearchParams({
    source_id: sourceId,
    target_id: targetId,
    relation_type: "RELATED_TO",
    max_hops: String(maxHops),
  });
  return `${API_PATHS.ASSIST_RELATION_IMPACT_PREVIEW}?${params.toString()}`;
}

/** 按规范化名称（无向）在去重候选里定位指定概念对。 */
function findDedupePairByName(
  items: readonly DedupeCandidate[],
  nameA: string,
  nameB: string,
): DedupeCandidate | undefined {
  const a = normalizeTerm(nameA);
  const b = normalizeTerm(nameB);
  return items.find((item) => {
    const left = normalizeTerm(item.left_ref.name);
    const right = normalizeTerm(item.right_ref.name);
    return (left === a && right === b) || (left === b && right === a);
  });
}

// =============================================================================
// 剧本 26（API 与磁盘真身闭环）：别名词典、去重桥接、窗口共现、多跳预览与只读洞察
// =============================================================================

test.describe("v3.1 M25 剧本 26（API & 真身）：别名词典、去重桥接、窗口共现与只读洞察", () => {
  test.describe.configure({ mode: "serial" });

  let vault: IsolatedVault;
  let server: IsolatedServerHandle;
  let api: ApiClient;

  let windowDoc: SeedDocRecord | undefined;
  let outlierDoc: SeedDocRecord | undefined;

  let bridgedConceptIdA = "";
  let bridgedConceptIdB = "";
  let shortWordConceptId = "";
  let shortWordPairConceptId = "";

  let windowConceptId = "";
  let windowPairConceptId = "";
  const windowConceptExcerpt =
    "消息链路里 中台网关 与 事件总线 同段出现，承担协议转换与异步分发职责。";
  let outlierConceptId = "";
  let outlierPairConceptId = "";

  const chainNames = [
    "链路源点",
    "链路中继甲",
    "链路中继乙",
    "链路中继丙",
    "链路中继丁",
    "链路远端",
  ];
  const chainIds: string[] = [];
  const cycleNames = ["环上枢纽", "环上成员甲", "环上成员乙"];
  const cycleIds: string[] = [];
  const isolatedIds: string[] = [];

  const noteRelPaths = [WINDOW_NOTE_REL_PATH, OUTLIER_NOTE_REL_PATH, RETIRED_CONCEPT_PATH] as const;
  let noteSnapshots: Map<string, FileSnapshot> = new Map();

  async function createConcept(input: {
    readonly name: string;
    readonly summary: string;
    readonly type?: string;
    readonly evidence?: readonly {
      readonly document_id: string;
      readonly relative_path: string;
      readonly content_hash: string;
      readonly locator: string;
      readonly excerpt: string;
    }[];
  }): Promise<string> {
    const res = await api.expectSuccess(
      "POST",
      API_PATHS.CONCEPTS,
      ConceptWriteResponseSchema,
      {
        name: input.name,
        summary: input.summary,
        key_points: [`${input.name}核心要点（虚构占位）。`],
        ...(input.type ? { type: input.type } : {}),
        ...(input.evidence ? { evidence: input.evidence } : {}),
        domain_ids: [DEFAULT_DOMAIN_ID],
      },
      [200, 201],
    );
    return res.concept.id;
  }

  async function createRelation(
    sourceId: string,
    targetId: string,
    rationale: string,
  ): Promise<void> {
    await api.expectSuccess("POST", API_PATHS.RELATIONS, CreateRelationResponseSchema, {
      source_id: sourceId,
      target_id: targetId,
      relation_type: "RELATED_TO",
      rationale,
    });
  }

  test.beforeAll(async () => {
    vault = createIsolatedVault({ seedNotes: false, seedInitialConcept: false });

    // 播种旧库：ontology.yaml 同时省略 concept_types 与 alias_glossary（双零迁移基线）
    writeTextFile(vault.dir, "ontology/ontology.yaml", buildLegacyOntologyYamlWithoutM25Blocks());
    writeTextFile(vault.dir, RETIRED_CONCEPT_PATH, buildRetiredConceptMarkdown());
    writeTextFile(
      vault.dir,
      WINDOW_NOTE_REL_PATH,
      [
        "# 平台集成备忘",
        "",
        "消息链路里 中台网关 与 事件总线 同段出现，承担协议转换与异步分发职责。",
        "事件总线由下游消费者分别接入告警与归档通道。",
        "",
      ].join("\n"),
    );
    writeTextFile(
      vault.dir,
      OUTLIER_NOTE_REL_PATH,
      [
        "# 隔离主题摘录",
        "",
        "隔离主题甲的证据占位摘录（虚构）。",
        "本篇短摘录仅用于验证越界行号证据的窗口级降级，正文刻意保持极短。",
        "",
      ].join("\n"),
    );

    noteSnapshots = snapshotVaultFiles(vault.dir, noteRelPaths);

    server = await startIsolatedServer({ vaultDir: vault.dir });
    api = new ApiClient(server.baseUrl, vault);

    // 启动扫盘 0 报错（旧库缺 alias_glossary / concept_types 均零迁移加载）
    const scanRes = await api.expectSuccess(
      "POST",
      API_PATHS.LIBRARY_SCAN,
      ScanLibraryResponseSchema,
      {},
    );
    expect(scanRes.scanned_docs).toBe(2);
    expect(scanRes.invalid_concepts).toEqual([]);

    const docsTree = await api.expectSuccess(
      "GET",
      API_PATHS.DOCUMENTS_TREE,
      DocumentsTreeResponseSchema,
    );
    const foundWindowDoc = docsTree.items.find((d) => d.relative_path === WINDOW_NOTE_REL_PATH);
    const foundOutlierDoc = docsTree.items.find((d) => d.relative_path === OUTLIER_NOTE_REL_PATH);
    expect(foundWindowDoc, "扫盘后应注册窗口共现笔记").toBeDefined();
    expect(foundOutlierDoc, "扫盘后应注册越界行号笔记").toBeDefined();
    if (!foundWindowDoc || !foundOutlierDoc) throw new Error("missing seed documents");
    windowDoc = {
      id: foundWindowDoc.id,
      relative_path: foundWindowDoc.relative_path,
      content_hash: foundWindowDoc.content_hash,
    };
    outlierDoc = {
      id: foundOutlierDoc.id,
      relative_path: foundOutlierDoc.relative_path,
      content_hash: foundOutlierDoc.content_hash,
    };
  });

  test.afterAll(async () => {
    await server?.stop();
    vault?.cleanup();
  });

  test("旧库零迁移：无 alias_glossary 启动扫盘 0 报错，GET alias-glossary 返空表与本体版本 (验1)", async () => {
    const glossary = await api.expectSuccess(
      "GET",
      API_PATHS.ONTOLOGY_ALIAS_GLOSSARY,
      AliasGlossaryResponseSchema,
    );
    expect(glossary.items).toEqual([]);
    expect(glossary.ontology_version).toBeGreaterThanOrEqual(1);

    const list = await api.expectSuccess("GET", API_PATHS.CONCEPTS, ListConceptsResponseSchema);
    expect(list.counts.invalid).toBe(0);
    expect(list.counts.certified).toBeGreaterThanOrEqual(1);
    const retiredCard = list.items.find((item) => item.id === RETIRED_CONCEPT_ID);
    expect(retiredCard, "旧库退役概念必须零报错加载").toBeDefined();
    expect(retiredCard?.format_status).toBe("valid");

    assertSnapshotsUnchanged(vault.dir, noteSnapshots, "旧库零迁移加载与只读查询后");
  });

  test("Owner 增/改/删别名词典表项落盘审计链，VAL-17 重复 canonical 与别名撞名 422 零副作用 (验1)", async () => {
    const auditBefore = await api.expectSuccess(
      "GET",
      API_PATHS.AUDIT_CHAIN_VERIFY,
      AuditChainVerifyResponseSchema,
    );
    const glossaryBefore = await api.expectSuccess(
      "GET",
      API_PATHS.ONTOLOGY_ALIAS_GLOSSARY,
      AliasGlossaryResponseSchema,
    );

    // 1. 新增表项（保留给去重桥接用例）：落盘 + ontology_version 递增
    const created = await api.expectSuccess(
      "POST",
      API_PATHS.ONTOLOGY_ALIAS_GLOSSARY,
      AliasGlossaryWriteResponseSchema,
      {
        canonical: GLOSSARY_CANONICAL,
        aliases: GLOSSARY_ALIASES,
        description: "消息中间件规范词（M25 剧本 26 虚构占位）",
      },
      [200],
    );
    expect(created.items.some((e) => e.canonical === GLOSSARY_CANONICAL)).toBe(true);
    expect(created.ontology_version).toBe(glossaryBefore.ontology_version + 1);

    const ontologyDisk = fs.readFileSync(path.join(vault.dir, "ontology/ontology.yaml"), "utf8");
    expect(ontologyDisk).toContain("alias_glossary:");
    expect(ontologyDisk).toContain(GLOSSARY_CANONICAL);
    expect(ontologyDisk).toContain("MessageQueue");

    // 2. 临时表项 PUT / DELETE 闭环
    const tempCreated = await api.expectSuccess(
      "POST",
      API_PATHS.ONTOLOGY_ALIAS_GLOSSARY,
      AliasGlossaryWriteResponseSchema,
      { canonical: "遗留系统", aliases: ["老系统"] },
      [200],
    );
    expect(tempCreated.items.some((e) => e.canonical === "遗留系统")).toBe(true);

    const tempUpdated = await api.expectSuccess(
      "PUT",
      aliasGlossaryByCanonicalPath("遗留系统"),
      AliasGlossaryWriteResponseSchema,
      { aliases: ["老系统", "旧系统"], description: "曾用名合并占位" },
      [200],
    );
    expect(tempUpdated.items.find((e) => e.canonical === "遗留系统")?.aliases).toEqual([
      "老系统",
      "旧系统",
    ]);

    const tempDeleted = await api.expectSuccess(
      "DELETE",
      aliasGlossaryByCanonicalPath("遗留系统"),
      AliasGlossaryWriteResponseSchema,
      undefined,
      [200],
    );
    expect(tempDeleted.items.some((e) => e.canonical === "遗留系统")).toBe(false);

    // 3. 所有写操作经 Command 队列入哈希审计链
    const auditAfter = await api.expectSuccess(
      "GET",
      API_PATHS.AUDIT_CHAIN_VERIFY,
      AuditChainVerifyResponseSchema,
    );
    expect(auditAfter.valid).toBe(true);
    expect(auditAfter.total_entries).toBeGreaterThan(auditBefore.total_entries);

    // 4. VAL-17：canonical 重复 / 别名与既有规范词撞名一律 422，磁盘与版本零变化
    const ontologyBefore422 = snapshotVaultFiles(vault.dir, ["ontology/ontology.yaml"]);
    const versionBefore422 = (
      await api.expectSuccess("GET", API_PATHS.ONTOLOGY_ALIAS_GLOSSARY, AliasGlossaryResponseSchema)
    ).ontology_version;

    const dupErr = await api.expectError(
      "POST",
      API_PATHS.ONTOLOGY_ALIAS_GLOSSARY,
      422,
      { canonical: GLOSSARY_CANONICAL, aliases: ["重复规范词别名"] },
      "VALIDATION_ERROR",
    );
    expect(dupErr.error.details?.[0]?.rule).toBe("VAL-17");

    const collideErr = await api.expectError(
      "POST",
      API_PATHS.ONTOLOGY_ALIAS_GLOSSARY,
      422,
      { canonical: "网关中台", aliases: [GLOSSARY_CANONICAL] },
      "VALIDATION_ERROR",
    );
    expect(collideErr.error.details?.[0]?.rule).toBe("VAL-17");

    const versionAfter422 = (
      await api.expectSuccess("GET", API_PATHS.ONTOLOGY_ALIAS_GLOSSARY, AliasGlossaryResponseSchema)
    ).ontology_version;
    expect(versionAfter422).toBe(versionBefore422);
    assertSnapshotsUnchanged(vault.dir, ontologyBefore422, "VAL-17 422 拦截后 ontology.yaml");

    const glossaryKept = await api.expectSuccess(
      "GET",
      API_PATHS.ONTOLOGY_ALIAS_GLOSSARY,
      AliasGlossaryResponseSchema,
    );
    expect(glossaryKept.items.map((e) => e.canonical)).toEqual([GLOSSARY_CANONICAL]);
    assertSnapshotsUnchanged(vault.dir, noteSnapshots, "别名词典增删改闭环后");
  });

  test("去重桥接闭环：alias_glossary 同 canonical 同簇且非歧义，删表项后不命中，短英文词对仍 422 禁批量合并 (验1)", async () => {
    bridgedConceptIdA = await createConcept({
      name: "消息中间件",
      summary: "面向异步解耦的中间件族称，用于验证别名词典桥接召回。",
    });
    bridgedConceptIdB = await createConcept({
      name: "MessageQueue",
      summary: "消息队列的英文写法占位，与中文族称互未写 aliases。",
    });
    shortWordConceptId = await createConcept({
      name: "API",
      summary: "短英文缩写词，验证无表项覆盖时仍标歧义。",
    });
    shortWordPairConceptId = await createConcept({
      name: "API 网关",
      summary: "协议入口网关，与缩写词构成包含关系近邻。",
    });

    // 1. 桥接召回：两概念名称映射到同一 canonical → 同簇强信号且非歧义
    const scan = await api.expectSuccess("GET", API_PATHS.ASSIST_DEDUPE, DedupeScanResponseSchema);
    const bridged = findDedupePairByName(scan.items, "消息中间件", "MessageQueue");
    expect(bridged, "别名词典桥接对必须进同一去重簇").toBeDefined();
    if (!bridged) throw new Error("missing alias_glossary bridged candidate");
    expect(bridged.match_reason).toBe("alias_glossary");
    expect(bridged.score).toBe(1);
    expect(bridged.ambiguous).toBe(false);
    expect(bridged.ambiguity_reasons).toEqual([]);
    expect(
      [bridged.left_ref.ref_id, bridged.right_ref.ref_id].sort(),
      "桥接对两端必须是两个消息队列概念",
    ).toEqual([bridgedConceptIdA, bridgedConceptIdB].sort());

    // 2. 短英文词对（无表项覆盖）仍歧义
    const shortPair = findDedupePairByName(scan.items, "API", "API 网关");
    expect(shortPair, "短英文词对必须仍被近邻召回").toBeDefined();
    if (!shortPair) throw new Error("missing short english candidate");
    expect(shortPair.ambiguous).toBe(true);
    expect(shortPair.ambiguity_reasons).toContain("short_english_term");

    // 3. 强传批量合并（歧义对 + 非歧义桥接对混批）→ VAL-14 整批 422 且零写副作用
    const truthBefore = snapshotAllTruthFiles(vault.dir);
    const toPairPayload = (candidate: NonNullable<typeof bridged>) => ({
      fingerprint: candidate.fingerprint,
      left_ref_kind: candidate.left_ref.ref_kind,
      left_ref_id: candidate.left_ref.ref_id,
      right_ref_kind: candidate.right_ref.ref_kind,
      right_ref_id: candidate.right_ref.ref_id,
    });
    const batchErr = await api.expectError(
      "POST",
      API_PATHS.ASSIST_DEDUPE_BATCH_ACCEPT,
      422,
      { items: [toPairPayload(shortPair), toPairPayload(bridged)] },
      "VALIDATION_ERROR",
    );
    const batchDetails = batchErr.error.details ?? [];
    expect(batchDetails.length).toBeGreaterThanOrEqual(1);
    expect(batchDetails.every((d) => d.rule === "VAL-14")).toBe(true);
    assertSnapshotsUnchanged(vault.dir, truthBefore, "批量合并 422 整批拦截后");

    // 4. 删除表项 → 重扫桥接对不再命中；短英文词对仍歧义
    const removed = await api.expectSuccess(
      "DELETE",
      aliasGlossaryByCanonicalPath(GLOSSARY_CANONICAL),
      AliasGlossaryWriteResponseSchema,
      undefined,
      [200],
    );
    expect(removed.items.some((e) => e.canonical === GLOSSARY_CANONICAL)).toBe(false);

    const rescan = await api.expectSuccess(
      "GET",
      API_PATHS.ASSIST_DEDUPE,
      DedupeScanResponseSchema,
    );
    expect(
      findDedupePairByName(rescan.items, "消息中间件", "MessageQueue"),
      "删表项后桥接对不得复现",
    ).toBeUndefined();
    const shortPairAfter = findDedupePairByName(rescan.items, "API", "API 网关");
    expect(shortPairAfter).toBeDefined();
    expect(shortPairAfter?.ambiguous).toBe(true);

    const audit = await api.expectSuccess(
      "GET",
      API_PATHS.AUDIT_CHAIN_VERIFY,
      AuditChainVerifyResponseSchema,
    );
    expect(audit.valid).toBe(true);
    assertSnapshotsUnchanged(vault.dir, noteSnapshots, "去重桥接与删表项闭环后");
  });

  test("窗口共现与行号下钻：L 行号证据命中 window_cooccurrence，combined_score 公式正交，越界行号降级，0 未确认边泄漏 (验2)", async () => {
    const winDoc = requireSeedDoc(windowDoc, "窗口共现笔记");
    const outDoc = requireSeedDoc(outlierDoc, "越界行号笔记");
    windowConceptId = await createConcept({
      name: "中台网关",
      summary: "统一协议入口的网关层，用于验证窗口级共现与行号下钻。",
      evidence: [
        {
          document_id: winDoc.id,
          relative_path: winDoc.relative_path,
          content_hash: winDoc.content_hash,
          locator: "L3",
          excerpt: windowConceptExcerpt,
        },
      ],
    });
    windowPairConceptId = await createConcept({
      name: "事件总线",
      summary: "进程间异步事件分发通道，与网关概念相邻行共现。",
      evidence: [
        {
          document_id: winDoc.id,
          relative_path: winDoc.relative_path,
          content_hash: winDoc.content_hash,
          locator: "L4",
          excerpt: "事件总线由下游消费者分别接入告警与归档通道。",
        },
      ],
    });
    outlierConceptId = await createConcept({
      name: "隔离主题甲",
      summary: "异常行号降级验证概念甲，证据行号在文档真实行数内。",
      evidence: [
        {
          document_id: outDoc.id,
          relative_path: outDoc.relative_path,
          content_hash: outDoc.content_hash,
          locator: "L3",
          excerpt: "隔离主题甲的证据占位摘录（虚构）。",
        },
      ],
    });
    outlierPairConceptId = await createConcept({
      name: "隔离主题乙",
      summary: "异常行号降级验证概念乙，证据行号越界（L99 超出文档实际行数）。",
      evidence: [
        {
          document_id: outDoc.id,
          relative_path: outDoc.relative_path,
          content_hash: outDoc.content_hash,
          locator: "L99",
          excerpt: "本篇短摘录仅用于验证越界行号证据的窗口级降级，正文刻意保持极短。",
        },
      ],
    });

    // 只读扫描零写副作用 + 0 未确认边泄漏基线
    const truthBefore = snapshotAllTruthFiles(vault.dir);
    const pendingBefore = await api.expectSuccess(
      "GET",
      API_PATHS.RELATIONS_PENDING,
      ListPendingRelationsResponseSchema,
    );
    expect(pendingBefore.total).toBe(0);

    const suggestions = await api.expectSuccess(
      "GET",
      API_PATHS.ASSIST_RELATION_SUGGESTIONS,
      RelationSuggestionsResponseSchema,
    );
    expect(suggestions.total).toBe(suggestions.items.length);

    // 1. 相邻行（L3 / L4）→ 窗口级共现命中，行号下钻字段齐备
    const windowSuggestion = suggestions.items.find(
      (item) =>
        (item.source.concept_id === windowConceptId &&
          item.target.concept_id === windowPairConceptId) ||
        (item.source.concept_id === windowPairConceptId &&
          item.target.concept_id === windowConceptId),
    );
    expect(windowSuggestion, "相邻行共现对必须产出建图建议").toBeDefined();
    if (!windowSuggestion) throw new Error("missing window co-occurrence suggestion");
    expect(windowSuggestion.window_cooccurrence).toBeDefined();
    const windowScore = windowSuggestion.window_cooccurrence;
    expect(windowScore?.shared_window_count).toBeGreaterThanOrEqual(1);
    expect(windowScore?.score).toBeGreaterThan(0);
    const hit = windowScore?.hits.find((h) => h.document_id === winDoc.id);
    expect(hit, "窗口命中必须携带共享文档的行号下钻").toBeDefined();
    expect(hit?.line).toBe(3);
    expect(hit?.locator).toBe("L3");
    expect(hit?.relative_path).toBe(WINDOW_NOTE_REL_PATH);
    expect(hit?.excerpt).toBe(windowConceptExcerpt);

    // 2. 正交断言：combined_score 严格等于 0.5×文档级共现 + 0.5×拓扑（窗口级零加权）
    const recomputed =
      Math.round(
        0.5 * (windowSuggestion.cooccurrence.score + windowSuggestion.topology.score) * 1000,
      ) / 1000;
    expect(windowSuggestion.combined_score).toBe(recomputed);
    expect(windowSuggestion.cooccurrence.shared_doc_count).toBe(1);
    expect(windowSuggestion.topology.common_neighbor_count).toBe(0);

    // 3. 越界行号（L99）对：文档级共现保留、窗口级安全降级省略
    const outlierSuggestion = suggestions.items.find(
      (item) =>
        (item.source.concept_id === outlierConceptId &&
          item.target.concept_id === outlierPairConceptId) ||
        (item.source.concept_id === outlierPairConceptId &&
          item.target.concept_id === outlierConceptId),
    );
    expect(outlierSuggestion, "越界行号对仍保留文档级共现建议").toBeDefined();
    if (!outlierSuggestion) throw new Error("missing outlier suggestion");
    expect(outlierSuggestion.cooccurrence.shared_doc_count).toBe(1);
    expect(outlierSuggestion.cooccurrence.score).toBeGreaterThan(0);
    expect(outlierSuggestion.window_cooccurrence, "越界行号不得产出窗口级共现").toBeUndefined();

    // 4. 0 未确认边泄漏：无 pending 关系、真身文件逐字节零变化、建议对均非既有边
    const pendingAfter = await api.expectSuccess(
      "GET",
      API_PATHS.RELATIONS_PENDING,
      ListPendingRelationsResponseSchema,
    );
    expect(pendingAfter.total).toBe(0);
    assertSnapshotsUnchanged(vault.dir, truthBefore, "只读建图建议扫描后");
    assertSnapshotsUnchanged(vault.dir, noteSnapshots, "窗口共现扫描后笔记零损");
  });

  test("多跳影响预览：3 跳链 max_hops 截断与含环图 visited 截断，重指清单与全库真身零写副作用 (验3)", async () => {
    for (const name of chainNames) {
      chainIds.push(
        await createConcept({ name, summary: `${name}（多跳影响预览链路虚构节点）。` }),
      );
    }
    for (let i = 0; i < chainIds.length - 1; i++) {
      await createRelation(
        chainIds[i]!,
        chainIds[i + 1]!,
        `链路段 ${i + 1}：${chainNames[i]}→${chainNames[i + 1]}`,
      );
    }
    for (const name of cycleNames) {
      cycleIds.push(await createConcept({ name, summary: `${name}（含环图虚构节点）。` }));
    }
    await createRelation(cycleIds[0]!, cycleIds[1]!, "环上边：枢纽→成员甲");
    await createRelation(cycleIds[1]!, cycleIds[2]!, "环上边：成员甲→成员乙");
    await createRelation(cycleIds[2]!, cycleIds[0]!, "环上边：成员乙→枢纽（RELATED_TO 允许成环）");

    const truthBefore = snapshotAllTruthFiles(vault.dir);
    const relationsBefore = snapshotVaultFiles(vault.dir, ["ontology/relations.yaml"]);

    // 1. 3 跳链 max_hops=3：全下游 + 跳数分布；第 3 跳节点仍有未访问邻居 → truncated
    const impact3 = await api.expectSuccess(
      "GET",
      impactPreviewUrl(chainIds[0]!, chainIds[1]!, 3),
      RelationImpactPreviewResponseSchema,
    );
    expect(impact3.affected_nodes.map((n) => n.concept_id)).toEqual([
      chainIds[2],
      chainIds[3],
      chainIds[4],
    ]);
    expect(impact3.affected_nodes.map((n) => n.hop)).toEqual([1, 2, 3]);
    expect(impact3.hop_distribution).toEqual([
      { hop: 1, count: 1 },
      { hop: 2, count: 1 },
      { hop: 3, count: 1 },
    ]);
    expect(impact3.truncated).toBe(true);
    expect(impact3.affected_nodes.some((n) => n.concept_id === chainIds[5])).toBe(false);
    // 重指清单零排除（终验裁决 #64 硬伤 1）：与端点相邻的既有边全列出，
    // 含与查询同三元组的 (c0, c1) 既有边。
    expect(impact3.repointed_relations).toHaveLength(2);
    const chainRepointed = impact3.repointed_relations.map((r) => [r.source_id, r.target_id]);
    expect(chainRepointed).toContainEqual([chainIds[0], chainIds[1]]);
    expect(chainRepointed).toContainEqual([chainIds[1], chainIds[2]]);

    // 2. max_hops=2：截断在第 2 跳，远端节点不入集
    const impact2 = await api.expectSuccess(
      "GET",
      impactPreviewUrl(chainIds[0]!, chainIds[1]!, 2),
      RelationImpactPreviewResponseSchema,
    );
    expect(impact2.affected_nodes.map((n) => n.concept_id)).toEqual([chainIds[2], chainIds[3]]);
    expect(impact2.hop_distribution).toEqual([
      { hop: 1, count: 1 },
      { hop: 2, count: 1 },
    ]);
    expect(impact2.truncated).toBe(true);

    // 3. 含环图：显式 visited 环截断，有限返回且 hop 分布含 0 计数档
    const impactCycle = await api.expectSuccess(
      "GET",
      impactPreviewUrl(cycleIds[0]!, cycleIds[1]!, 3),
      RelationImpactPreviewResponseSchema,
    );
    expect(impactCycle.affected_nodes.map((n) => n.concept_id)).toEqual([cycleIds[2]]);
    expect(impactCycle.truncated).toBe(false);
    expect(impactCycle.hop_distribution).toEqual([
      { hop: 1, count: 1 },
      { hop: 2, count: 0 },
      { hop: 3, count: 0 },
    ]);
    expect(impactCycle.repointed_relations).toHaveLength(3);
    const repointedPairs = impactCycle.repointed_relations.map((r) => [r.source_id, r.target_id]);
    expect(repointedPairs).toContainEqual([cycleIds[0], cycleIds[1]]);
    expect(repointedPairs).toContainEqual([cycleIds[1], cycleIds[2]]);
    expect(repointedPairs).toContainEqual([cycleIds[2], cycleIds[0]]);

    // 4. 预览阶段 0 写副作用 + relations.yaml 未新增边（0 未确认边泄漏）
    assertSnapshotsUnchanged(vault.dir, truthBefore, "多跳影响预览调用后全库真身");
    assertSnapshotsUnchanged(vault.dir, relationsBefore, "多跳影响预览调用后 relations.yaml");
    const pending = await api.expectSuccess(
      "GET",
      API_PATHS.RELATIONS_PENDING,
      ListPendingRelationsResponseSchema,
    );
    expect(pending.total).toBe(0);
  });

  test("图谱分量与远簇提示：多分量布局 is_largest 正确，≥5 跳命中与相邻对不命中，响应零推荐关系类型字段 (验4)", async () => {
    isolatedIds.push(
      await createConcept({ name: "孤岛概念甲", summary: "孤立点分量成员甲（虚构）。" }),
    );
    isolatedIds.push(
      await createConcept({ name: "孤岛概念乙", summary: "孤立点分量成员乙（虚构）。" }),
    );

    // 1. 多分量布局：主分量（6 节点链）+ 碎片环（3 节点）+ 本用例孤立点×2 + 前序用例
    //    未连边概念的单点分量×8（消息中间件/MessageQueue/API/API 网关/中台网关/事件总线/
    //    隔离主题甲/隔离主题乙）→ 合计 12 个连通分量
    const components = await api.expectSuccess(
      "GET",
      API_PATHS.ASSIST_GRAPH_COMPONENTS,
      GraphComponentsResponseSchema,
    );
    expect(components.component_count).toBe(12);
    expect(components.largest_size).toBe(6);
    expect(components.components[0]?.size).toBe(6);
    expect(components.components[1]?.size).toBe(3);
    expect(components.components.slice(2).every((c) => c.size === 1)).toBe(true);
    expect(components.components[0]?.is_largest).toBe(true);
    expect(components.components.slice(1).every((c) => !c.is_largest)).toBe(true);
    expect(components.components[0]?.concept_ids.slice().sort()).toEqual([...chainIds].sort());
    expect(components.components[1]?.concept_ids.slice().sort()).toEqual([...cycleIds].sort());
    const singletonIds = components.components.slice(2).flatMap((c) => c.concept_ids);
    expect(singletonIds).toHaveLength(10);
    for (const id of isolatedIds) {
      expect(singletonIds, "本用例孤立点必须各占一个 size=1 分量").toContain(id);
    }

    // 2. 远簇提示：最大分量内唯一 ≥5 跳对（链路两端），相邻对与碎片/孤立点不命中
    const hints = await api.expectSuccess(
      "GET",
      API_PATHS.ASSIST_FAR_CLUSTER_HINTS,
      FarClusterHintsResponseSchema,
    );
    expect(hints.threshold_hops).toBe(4);
    expect(hints.total).toBe(hints.items.length);
    expect(hints.items).toHaveLength(1);
    const hint = hints.items[0];
    expect(new Set([hint?.left_concept_id, hint?.right_concept_id])).toEqual(
      new Set([chainIds[0], chainIds[5]]),
    );
    expect(hint?.shortest_path_hops).toBe(5);
    expect(
      hints.items.some(
        (item) =>
          (item.left_concept_id === chainIds[0] && item.right_concept_id === chainIds[1]) ||
          (item.left_concept_id === chainIds[1] && item.right_concept_id === chainIds[0]),
      ),
      "相邻 1 跳对不得产出远簇提示",
    ).toBe(false);

    // 3. 纯只读红线：不断言应连、不产出建议关系类型（字段白名单 + 全响应关键词扫描）
    for (const item of hints.items) {
      expect(Object.keys(item).sort()).toEqual([
        "left_concept_id",
        "left_name",
        "right_concept_id",
        "right_name",
        "shortest_path_hops",
      ]);
    }
    const serializedHints = JSON.stringify(hints);
    expect(serializedHints).not.toContain("relation_type");
    expect(serializedHints).not.toContain("recommend");

    assertSnapshotsUnchanged(vault.dir, noteSnapshots, "图谱只读洞察扫描后笔记零损");
  });

  test("分组汇总：by_type 含 uncategorized 殿后组、by_lifecycle 覆盖启用中/已退役，三计数与概念列表逐项对账 (验4)", async () => {
    // 1. 注册概念类型并创建带类型概念 + 1 条关系（类型组/未分类组各有计数）
    const typeCreated = await api.expectSuccess(
      "POST",
      API_PATHS.ONTOLOGY_CONCEPT_TYPES,
      ConceptTypesWriteResponseSchema,
      {
        key: "tool",
        label: "工具",
        description: "M25 分组汇总验证类型",
        suggested_property_keys: [],
      },
      [200],
    );
    expect(typeCreated.items.some((t) => t.key === "tool")).toBe(true);

    const outDoc = requireSeedDoc(outlierDoc, "越界行号笔记");

    const typedConceptId = await createConcept({
      name: "类型化标杆概念",
      summary: "带可选类型的分组汇总标杆概念。",
      type: "tool",
      evidence: [
        {
          document_id: outDoc.id,
          relative_path: outDoc.relative_path,
          content_hash: outDoc.content_hash,
          locator: "L4",
          excerpt: "本篇短摘录仅用于验证越界行号证据的窗口级降级，正文刻意保持极短。",
        },
      ],
    });
    await createRelation(typedConceptId, bridgedConceptIdA, "分组汇总对账用跨组关系（虚构）");

    // 2. 拉取分组汇总与概念列表，按同一成员集逐项对账
    const summaries = await api.expectSuccess(
      "GET",
      API_PATHS.ASSIST_CONCEPT_GROUP_SUMMARIES,
      ConceptGroupSummariesResponseSchema,
    );
    const list = await api.expectSuccess("GET", API_PATHS.CONCEPTS, ListConceptsResponseSchema);
    const certifiedCards = list.items.filter((card) => card.certification === "certified");

    interface ExpectedGroup {
      group_key: string;
      label: string;
      concept_count: number;
      relation_count_total: number;
      evidence_count_total: number;
    }
    const byType = new Map<string, ExpectedGroup>();
    const activeGroup: ExpectedGroup = {
      group_key: "active",
      label: "启用中",
      concept_count: 0,
      relation_count_total: 0,
      evidence_count_total: 0,
    };
    const retiredGroup: ExpectedGroup = {
      group_key: "retired",
      label: "已退役",
      concept_count: 0,
      relation_count_total: 0,
      evidence_count_total: 0,
    };
    for (const card of certifiedCards) {
      const typeKey = card.type ?? "uncategorized";
      const bucket = byType.get(typeKey) ?? {
        group_key: typeKey,
        label: typeKey === "uncategorized" ? "未分类" : "工具",
        concept_count: 0,
        relation_count_total: 0,
        evidence_count_total: 0,
      };
      bucket.concept_count += 1;
      bucket.relation_count_total += card.relations_count;
      bucket.evidence_count_total += card.evidence_count;
      byType.set(typeKey, bucket);

      const lifecycleBucket = card.id === RETIRED_CONCEPT_ID ? retiredGroup : activeGroup;
      lifecycleBucket.concept_count += 1;
      lifecycleBucket.relation_count_total += card.relations_count;
      lifecycleBucket.evidence_count_total += card.evidence_count;
    }

    // by_type：已注册类型组在前、uncategorized 殿后；组级三计数与列表逐项对账
    expect(summaries.by_type.map((g) => g.group_key)).toEqual(["tool", "uncategorized"]);
    const expectedTool = byType.get("tool");
    const expectedUncategorized = byType.get("uncategorized");
    expect(expectedTool).toBeDefined();
    expect(expectedUncategorized).toBeDefined();
    expect(summaries.by_type[0]).toMatchObject({
      group_key: "tool",
      label: "工具",
      concept_count: expectedTool?.concept_count,
      relation_count_total: expectedTool?.relation_count_total,
      evidence_count_total: expectedTool?.evidence_count_total,
    });
    expect(summaries.by_type[1]).toMatchObject({
      group_key: "uncategorized",
      label: "未分类",
      concept_count: expectedUncategorized?.concept_count,
      relation_count_total: expectedUncategorized?.relation_count_total,
      evidence_count_total: expectedUncategorized?.evidence_count_total,
    });

    // by_lifecycle：active 恒先于 retired；已退役组恰好覆盖退役概念一枚
    expect(summaries.by_lifecycle.map((g) => g.group_key)).toEqual(["active", "retired"]);
    expect(summaries.by_lifecycle[0]).toMatchObject({ ...activeGroup });
    expect(summaries.by_lifecycle[1]).toMatchObject({
      group_key: "retired",
      label: "已退役",
      concept_count: 1,
      relation_count_total: 0,
      evidence_count_total: 0,
    });
    expect(activeGroup.concept_count).toBe(certifiedCards.length - 1);

    // 3. 与概念详情对账：类型化标杆概念详情携带 type=tool
    const typedDetail = await api.expectSuccess(
      "GET",
      apiPathHelpers.conceptById(typedConceptId),
      ConceptDetailResponseSchema,
    );
    expect(typedDetail.concept.type).toBe("tool");

    assertSnapshotsUnchanged(vault.dir, noteSnapshots, "分组汇总对账后笔记零损");
  });
});

// =============================================================================
// 剧本 26 权限回归（required 认证模式）：alias_glossary[] C 档仅 Owner 可写（非 Owner 403）
// =============================================================================

test.describe("v3.1 M25 剧本 26（权限门）：alias_glossary[] 仅 Owner 可写，非 Owner 返 403 且零改盘", () => {
  test("Contributor 与 Domain Steward 读 alias-glossary 放行，写 POST/PUT/DELETE 一律返 403 且逐字节零改盘", async () => {
    const bootstrapToken = "e2e-m25-owner-only-glossary-bootstrap";
    const vault = createIsolatedVault({ seedNotes: false, seedInitialConcept: false });
    writeTextFile(vault.dir, "ontology/ontology.yaml", buildLegacyOntologyYamlWithoutM25Blocks());

    let server: IsolatedServerHandle | undefined;
    try {
      server = await startIsolatedServer({
        vaultDir: vault.dir,
        extraEnv: buildAuthModeExtraEnv({ authMode: "required", bootstrapToken }),
      });

      const ownerApi = new ApiClient(server.baseUrl, vault);
      await ownerApi.expectSuccess(
        "POST",
        API_PATHS.AUTH_BOOTSTRAP_OWNER,
        AuthSessionResponseSchema,
        {
          bootstrap_token: bootstrapToken,
          username: "owner",
          password: "OwnerPass123!",
          name: "主理人",
          email: "owner@example.com",
        },
        [200, 201],
        { captureSetCookie: true },
      );

      await ownerApi.expectSuccess("POST", API_PATHS.ORG_SYNC, OrgSyncResponseSchema, {
        format: "csv",
        payload: [
          "external_ref,employee_code,name,aliases,department,role_title,email,phone,status",
          "emp-contrib,E251,Contrib,,研发组,工程师,contrib@example.com,13800138251,active",
          "emp-steward,E252,Steward,,架构组,域维护者,steward@example.com,13800138252,active",
        ].join("\n"),
      });

      const usersRes = await ownerApi.expectSuccess(
        "GET",
        API_PATHS.ORG_USERS,
        ListOrgUsersResponseSchema,
      );
      const contribUserId = usersRes.users.find((u) => u.name === "Contrib")?.user_id;
      const stewardUserId = usersRes.users.find((u) => u.name === "Steward")?.user_id;
      expect(contribUserId).toBeDefined();
      expect(stewardUserId).toBeDefined();
      if (!contribUserId || !stewardUserId) throw new Error("missing org users");

      for (const account of [
        { user_id: contribUserId, username: "contrib", password: "ContribPass123!" },
        { user_id: stewardUserId, username: "steward", password: "StewardPass123!" },
      ]) {
        const res = await ownerApi.request("POST", API_PATHS.ORG_ACCOUNTS, {
          ...account,
          system_role: "contributor",
        });
        expect([200, 201]).toContain(res.status);
      }

      const domainCreated = await ownerApi.expectSuccess(
        "POST",
        API_PATHS.DOMAINS,
        DomainWriteResponseSchema,
        { name: "词典权限验证域", color: "teal" },
        [200, 201],
      );
      await ownerApi.expectSuccess(
        "PUT",
        apiPathHelpers.domainStewards(domainCreated.domain.id),
        PutDomainStewardsResponseSchema,
        { steward_user_ids: [stewardUserId] },
      );

      // Owner 登记一个表项后快照 ontology.yaml
      await ownerApi.expectSuccess(
        "POST",
        API_PATHS.ONTOLOGY_ALIAS_GLOSSARY,
        AliasGlossaryWriteResponseSchema,
        { canonical: "权限验证规范词", aliases: ["权限验证别名"] },
        [200],
      );
      const ontologyBefore = snapshotVaultFiles(vault.dir, ["ontology/ontology.yaml"]);

      const loginAs = async (username: string, password: string): Promise<ApiClient> => {
        const client = new ApiClient(server!.baseUrl, vault);
        await client.expectSuccess(
          "POST",
          API_PATHS.AUTH_LOGIN,
          AuthSessionResponseSchema,
          { username, password },
          [200],
          { captureSetCookie: true },
        );
        return client;
      };

      const contribApi = await loginAs("contrib", "ContribPass123!");
      const stewardApi = await loginAs("steward", "StewardPass123!");

      for (const [roleName, client] of [
        ["Contributor", contribApi],
        ["Domain Steward", stewardApi],
      ] as const) {
        // 读接口对全部已认证身份开放
        const list = await client.expectSuccess(
          "GET",
          API_PATHS.ONTOLOGY_ALIAS_GLOSSARY,
          AliasGlossaryResponseSchema,
        );
        expect(
          list.items.some((e) => e.canonical === "权限验证规范词"),
          `${roleName} 应可读别名词典`,
        ).toBe(true);

        // POST / PUT / DELETE 一律返 403 ROLE_FORBIDDEN
        await client.expectError(
          "POST",
          API_PATHS.ONTOLOGY_ALIAS_GLOSSARY,
          403,
          { canonical: "越权规范词", aliases: ["越权别名"] },
          "ROLE_FORBIDDEN",
        );
        await client.expectError(
          "PUT",
          aliasGlossaryByCanonicalPath("权限验证规范词"),
          403,
          { aliases: ["越权改别名"] },
          "ROLE_FORBIDDEN",
        );
        await client.expectError(
          "DELETE",
          aliasGlossaryByCanonicalPath("权限验证规范词"),
          403,
          undefined,
          "ROLE_FORBIDDEN",
        );
      }

      assertSnapshotsUnchanged(vault.dir, ontologyBefore, "非 Owner 403 拦截后 ontology.yaml");
    } finally {
      await server?.stop();
      vault.cleanup();
    }
  });
});
