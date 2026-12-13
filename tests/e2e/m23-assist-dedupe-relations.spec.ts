import fs from "node:fs";
import path from "node:path";
import { expect, test } from "@playwright/test";
import {
  API_PATHS,
  AuditChainVerifyResponseSchema,
  AuthSessionResponseSchema,
  ConceptDetailResponseSchema,
  ConceptWriteResponseSchema,
  CreateRelationResponseSchema,
  DEFAULT_DOMAIN_DESCRIPTION,
  DEFAULT_DOMAIN_ID,
  DEFAULT_DOMAIN_NAME,
  DEFAULT_RELATION_TYPE_DEFS,
  DedupeAcceptResponseSchema,
  type DedupeCandidate,
  DedupeRejectResponseSchema,
  DedupeScanResponseSchema,
  DomainWriteResponseSchema,
  GraphResponseSchema,
  ListConceptsResponseSchema,
  ListOrgUsersResponseSchema,
  OrgSyncResponseSchema,
  ProposalActionResponseSchema,
  PutDomainStewardsResponseSchema,
  RebuildIndexResponseSchema,
  RelationPreviewResponseSchema,
  type RelationSuggestion,
  RelationSuggestionAcceptResponseSchema,
  RelationSuggestionRejectResponseSchema,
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
  snapshotVaultFiles,
} from "./api-e2e-context.js";
import { navigateToView, openGovernanceMenuItem } from "./browser-helpers.js";
import {
  type IsolatedFullStackHandle,
  type IsolatedServerHandle,
  type IsolatedVault,
  createIsolatedVault,
  startIsolatedFullStack,
  startIsolatedServer,
  writeTextFile,
} from "./fixtures.js";

/**
 * v3.0 M23 端到端全栈隔离回归（`剧本 23` & `剧本 24` / Issue #54 / #55）：
 * 1. 剧本 23（VAL-14 / AC-R4-11~12 / EC-23）：
 *    - 按需触发确定性二级去重扫描（exact_norm + fts_neighbor），短英文词（长度 <= 3）与
 *      跨知识域候选对强制标 `ambiguous=true` 且附双方证据预览；
 *    - 强制批量合并包含歧义项被 VAL-14 422 整批拦截且零写副作用；
 *    - 单条采纳 1 组同义归并经 Command 写主概念 `aliases`/`evidence` 并入哈希审计链，
 *      原始 `.md` 与未选中概念逐字节零改动；
 *    - 拒绝 1 组误命中写 `decisions.yaml`（`kind=dedupe`），重扫与重建索引后永不复活；
 *    - 跨作者去重采纳经 TALOS 转目标域 Steward 变更提案（202），批准前磁盘零改动，批准后落盘。
 * 2. 剧本 24（VAL-15 / AC-R3-11~13 / EC-24）：
 *    - 主动触发共现/拓扑建图建议扫描：文档共现分与已确认边图拓扑分（共同邻居 / Adamic-Adar）
 *      双路严格隔离；仅产出 `ai_candidate: true` 关系类型；确认前图谱与 `relations.yaml` 零变化；
 *    - 写入前 1 跳预览准确返回新增边、受影响节点度变化、判环与类型允许标记且零写副作用；
 *    - 确认 1 条写 `relations.yaml`（`assertion_origin=ai_confirmed`）并入图谱与哈希审计链；
 *    - 拒绝 1 条写 `decisions.yaml`（`kind=relation_suggestion`），重扫与重建索引后永不复活；
 *    - 提交未注册类型、`ai_candidate: false` 类型、成环 `acyclic` 类型或自指端点一律返 422 且零副作用。
 */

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

function findDedupePair(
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

function findRelationPair(
  items: readonly RelationSuggestion[],
  conceptIdA: string,
  conceptIdB: string,
): RelationSuggestion | undefined {
  return items.find(
    (item) =>
      (item.source.concept_id === conceptIdA && item.target.concept_id === conceptIdB) ||
      (item.source.concept_id === conceptIdB && item.target.concept_id === conceptIdA),
  );
}

function buildOntologyYamlWithManualOnlyRelation(): string {
  const relationTypesYaml = [
    ...DEFAULT_RELATION_TYPE_DEFS,
    {
      key: "MANUAL_ONLY",
      display_name: "人工专控",
      acyclic: false,
      ai_candidate: false,
    },
  ]
    .map(
      (def) =>
        `  - key: ${def.key}\n    display_name: ${def.display_name}\n    acyclic: ${String(def.acyclic)}\n    ai_candidate: ${String(def.ai_candidate)}`,
    )
    .join("\n");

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

// =============================================================================
// 剧本 23：确定性二级去重候选与防误合并（单人本地隔离环境）
// =============================================================================

test.describe("v3.0 M23 剧本 23：确定性二级去重候选、歧义防批量误合并与采纳/忽略闭环", () => {
  test.describe.configure({ mode: "serial" });

  let vault: IsolatedVault;
  let server: IsolatedServerHandle;
  let api: ApiClient;

  const noteRelPaths = [
    "notes/sql-note.md",
    "notes/sql-followup.md",
    "notes/dedupe-false-hit.md",
  ] as const;

  let dataDomainId = "";
  let sqlTuningConceptId = "";
  let kgConceptId = "";
  let kgConceptNotePath = "";
  let bystanderConceptNotePath = "";
  let pipelineDefaultNotePath = "";
  let pipelineDataDomainNotePath = "";
  let baselineSnapshots: Map<string, FileSnapshot> = new Map();

  let shortWordCandidate: DedupeCandidate;
  let crossDomainCandidate: DedupeCandidate;
  let synonymCandidate: DedupeCandidate;
  let falseHitCandidate: DedupeCandidate;

  test.beforeAll(async () => {
    vault = createIsolatedVault({ seedNotes: false, seedInitialConcept: false });
    writeTextFile(
      vault.dir,
      "notes/sql-note.md",
      [
        "# SQL 调优笔记",
        "",
        "日常排查慢查询依赖 [[SQL]] 执行计划分析，并对照 [[SQL 调优]] 经验清单定位索引失效。",
        "",
      ].join("\n"),
    );
    writeTextFile(
      vault.dir,
      "notes/sql-followup.md",
      [
        "# 索引诊断补充",
        "",
        "第二篇复盘再次引用 [[SQL]] 语法特征，以及 [[知识图谱引擎]] 的图查询优化思路。",
        "",
      ].join("\n"),
    );
    writeTextFile(
      vault.dir,
      "notes/dedupe-false-hit.md",
      [
        "# 缓存架构备忘",
        "",
        "边缘节点使用 [[分布式缓存]] 与 [[分布式缓存代理]] 分担热点读取压力，两者边界清晰不应合并。",
        "",
      ].join("\n"),
    );

    server = await startIsolatedServer({ vaultDir: vault.dir });
    api = new ApiClient(server.baseUrl, vault);

    await api.expectSuccess("POST", API_PATHS.LIBRARY_SCAN, ScanLibraryResponseSchema, {});

    // 确认「SQL 调优」（保留短词「SQL」为 pending，制造 short_english_term 歧义候选）
    const sqlTuningConfirmed = await api.expectSuccess(
      "POST",
      API_PATHS.CONCEPTS_CONFIRM,
      ConceptWriteResponseSchema,
      {
        pending_key: normalizeTerm("SQL 调优"),
        name: "SQL 调优",
        summary: "面向关系型数据库的查询计划分析与索引优化实践。",
        key_points: ["优先核查执行计划与索引选择性"],
      },
      [200, 201],
    );
    sqlTuningConceptId = sqlTuningConfirmed.concept.id;

    // 确认「分布式缓存」（保留「分布式缓存代理」为 pending，作为待拒绝误命中对）
    await api.expectSuccess(
      "POST",
      API_PATHS.CONCEPTS_CONFIRM,
      ConceptWriteResponseSchema,
      {
        pending_key: normalizeTerm("分布式缓存"),
        name: "分布式缓存",
        summary: "跨节点部署的内存键值缓存集群。",
        key_points: ["降低底层存储热点读压"],
      },
      [200, 201],
    );

    // 新建同域已确认概念「知识图谱」（与 pending「知识图谱引擎」形成非歧义待采纳同义对）
    const kgCreated = await api.expectSuccess(
      "POST",
      API_PATHS.CONCEPTS,
      ConceptWriteResponseSchema,
      {
        name: "知识图谱",
        summary: "以实体与显式关系组织领域语义的结构化网络。",
        key_points: ["支持显式多跳推理与溯源"],
        domain_ids: [DEFAULT_DOMAIN_ID],
      },
      [200, 201],
    );
    kgConceptId = kgCreated.concept.id;
    kgConceptNotePath = kgCreated.concept.note_path;

    // 新建未选中旁观概念，用于验证单条采纳/拒绝时未选中概念 0 改动
    const bystander = await api.expectSuccess(
      "POST",
      API_PATHS.CONCEPTS,
      ConceptWriteResponseSchema,
      {
        name: "无关旁观概念",
        summary: "仅用于验证去重操作对未选中概念零副作用的对照条目。",
        key_points: ["不参与任何去重候选"],
        domain_ids: [DEFAULT_DOMAIN_ID],
      },
      [200, 201],
    );
    bystanderConceptNotePath = bystander.concept.note_path;

    // 新建独立知识域并在两个不同域下创建同名概念「数据管道」（VAL-01 软提醒放行，构造 cross_domain 歧义）
    const domainRes = await api.expectSuccess(
      "POST",
      API_PATHS.DOMAINS,
      DomainWriteResponseSchema,
      {
        name: "数据工程域",
        description: "M23 跨域去重候选验证专用域",
        color: "teal",
      },
      [200, 201],
    );
    dataDomainId = domainRes.domain.id;

    const pipelineDefault = await api.expectSuccess(
      "POST",
      API_PATHS.CONCEPTS,
      ConceptWriteResponseSchema,
      {
        name: "数据管道",
        summary: "默认知识域中用于编排批量数据抽取与清洗的流水线。",
        key_points: ["支持按阶段落盘校验"],
        domain_ids: [DEFAULT_DOMAIN_ID],
      },
      [200, 201],
    );
    pipelineDefaultNotePath = pipelineDefault.concept.note_path;

    const pipelineDataDomain = await api.expectSuccess(
      "POST",
      API_PATHS.CONCEPTS,
      ConceptWriteResponseSchema,
      {
        name: "数据管道",
        summary: "数据工程域中负责实时流式采集与路由的传输通道。",
        key_points: ["强调低延迟背压控制"],
        domain_ids: [dataDomainId],
      },
      [200, 201],
    );
    pipelineDataDomainNotePath = pipelineDataDomain.concept.note_path;

    baselineSnapshots = snapshotVaultFiles(vault.dir, [
      ...noteRelPaths,
      bystanderConceptNotePath,
      pipelineDefaultNotePath,
      pipelineDataDomainNotePath,
    ]);
  });

  test.afterAll(async () => {
    await server?.stop();
    vault?.cleanup();
  });

  test("确定性二级去重扫描标出短英文词与跨域歧义，附证据对比且零写副作用 (AC-R4-11~12)", async () => {
    const scan = await api.expectSuccess("GET", API_PATHS.ASSIST_DEDUPE, DedupeScanResponseSchema);

    expect(scan.total).toBe(scan.items.length);
    expect(scan.ambiguous_count).toBeGreaterThanOrEqual(2);

    const foundShortWord = findDedupePair(scan.items, "SQL", "SQL 调优");
    expect(foundShortWord, "应检出短英文词候选 SQL ↔ SQL 调优").toBeDefined();
    if (!foundShortWord) throw new Error("missing short word candidate");
    shortWordCandidate = foundShortWord;
    expect(shortWordCandidate.ambiguous).toBe(true);
    expect(shortWordCandidate.ambiguity_reasons).toContain("short_english_term");
    expect(shortWordCandidate.left_ref.evidence_preview.length).toBeGreaterThanOrEqual(1);
    expect(shortWordCandidate.right_ref.evidence_preview.length).toBeGreaterThanOrEqual(1);

    const foundCrossDomain = scan.items.find(
      (item) =>
        normalizeTerm(item.left_ref.name) === normalizeTerm("数据管道") &&
        normalizeTerm(item.right_ref.name) === normalizeTerm("数据管道"),
    );
    expect(foundCrossDomain, "应检出跨域同名 exact_norm 候选 数据管道 ↔ 数据管道").toBeDefined();
    if (!foundCrossDomain) throw new Error("missing cross domain candidate");
    crossDomainCandidate = foundCrossDomain;
    expect(crossDomainCandidate.match_reason).toBe("exact_norm");
    expect(crossDomainCandidate.score).toBe(1);
    expect(crossDomainCandidate.cross_domain).toBe(true);
    expect(crossDomainCandidate.ambiguous).toBe(true);
    expect(crossDomainCandidate.ambiguity_reasons).toContain("cross_domain");
    expect(crossDomainCandidate.requires_steward_approval).toBe(true);

    const foundSynonym = findDedupePair(scan.items, "知识图谱", "知识图谱引擎");
    expect(foundSynonym, "应检出非歧义近邻候选 知识图谱 ↔ 知识图谱引擎").toBeDefined();
    if (!foundSynonym) throw new Error("missing synonym candidate");
    synonymCandidate = foundSynonym;
    expect(synonymCandidate.match_reason).toBe("fts_neighbor");
    expect(synonymCandidate.ambiguous).toBe(false);
    expect(synonymCandidate.ambiguity_reasons).toEqual([]);
    expect(synonymCandidate.recommended_action).toBe("attach_pending_to_concept");

    const foundFalseHit = findDedupePair(scan.items, "分布式缓存", "分布式缓存代理");
    expect(foundFalseHit, "应检出待拒绝误命中候选 分布式缓存 ↔ 分布式缓存代理").toBeDefined();
    if (!foundFalseHit) throw new Error("missing false hit candidate");
    falseHitCandidate = foundFalseHit;
    expect(falseHitCandidate.ambiguous).toBe(false);

    // 按知识域筛选仅保留命该域的候选对
    const filtered = await api.expectSuccess(
      "GET",
      `${API_PATHS.ASSIST_DEDUPE}?domain_id=${encodeURIComponent(dataDomainId)}`,
      DedupeScanResponseSchema,
    );
    expect(filtered.items.some((i) => i.fingerprint === crossDomainCandidate.fingerprint)).toBe(
      true,
    );
    expect(filtered.items.some((i) => i.fingerprint === synonymCandidate.fingerprint)).toBe(false);

    assertSnapshotsUnchanged(vault.dir, baselineSnapshots, "只读去重扫描后");
  });

  test("强制批量合并歧义候选对被 VAL-14 整批 422 拦截且零写副作用 (EC-23)", async () => {
    const kgBefore = await api.expectSuccess(
      "GET",
      apiPathHelpers.conceptById(kgConceptId),
      ConceptDetailResponseSchema,
    );
    const sqlBefore = await api.expectSuccess(
      "GET",
      apiPathHelpers.conceptById(sqlTuningConceptId),
      ConceptDetailResponseSchema,
    );
    const pendingBefore = await api.expectSuccess(
      "GET",
      `${API_PATHS.CONCEPTS}?status=pending`,
      ListConceptsResponseSchema,
    );

    const err = await api.expectError(
      "POST",
      API_PATHS.ASSIST_DEDUPE_BATCH_ACCEPT,
      422,
      {
        items: [
          {
            fingerprint: shortWordCandidate.fingerprint,
            left_ref_kind: shortWordCandidate.left_ref.ref_kind,
            left_ref_id: shortWordCandidate.left_ref.ref_id,
            right_ref_kind: shortWordCandidate.right_ref.ref_kind,
            right_ref_id: shortWordCandidate.right_ref.ref_id,
          },
          {
            fingerprint: crossDomainCandidate.fingerprint,
            left_ref_kind: crossDomainCandidate.left_ref.ref_kind,
            left_ref_id: crossDomainCandidate.left_ref.ref_id,
            right_ref_kind: crossDomainCandidate.right_ref.ref_kind,
            right_ref_id: crossDomainCandidate.right_ref.ref_id,
          },
          {
            // 同批混入非歧义项，验证整批原子拦截零部分写入
            fingerprint: synonymCandidate.fingerprint,
            left_ref_kind: synonymCandidate.left_ref.ref_kind,
            left_ref_id: synonymCandidate.left_ref.ref_id,
            right_ref_kind: synonymCandidate.right_ref.ref_kind,
            right_ref_id: synonymCandidate.right_ref.ref_id,
          },
        ],
      },
      "VALIDATION_ERROR",
    );

    const details = err.error.details ?? [];
    expect(details.length).toBeGreaterThanOrEqual(2);
    expect(details.every((d) => d.rule === "VAL-14")).toBe(true);

    // 核验零副作用：概念 aliases 与 pending 列表均未发生变化
    const kgAfter = await api.expectSuccess(
      "GET",
      apiPathHelpers.conceptById(kgConceptId),
      ConceptDetailResponseSchema,
    );
    const sqlAfter = await api.expectSuccess(
      "GET",
      apiPathHelpers.conceptById(sqlTuningConceptId),
      ConceptDetailResponseSchema,
    );
    const pendingAfter = await api.expectSuccess(
      "GET",
      `${API_PATHS.CONCEPTS}?status=pending`,
      ListConceptsResponseSchema,
    );

    expect(kgAfter.concept.aliases).toEqual(kgBefore.concept.aliases);
    expect(kgAfter.file_sha256).toBe(kgBefore.file_sha256);
    expect(sqlAfter.concept.aliases).toEqual(sqlBefore.concept.aliases);
    expect(pendingAfter.counts.pending).toBe(pendingBefore.counts.pending);
    assertSnapshotsUnchanged(vault.dir, baselineSnapshots, "VAL-14 批量拦截后");
  });

  test("单条采纳同义归并经 Command 写主概念 aliases/evidence 与审计链，原文与未选中概念零改动", async () => {
    const kgBefore = await api.expectSuccess(
      "GET",
      apiPathHelpers.conceptById(kgConceptId),
      ConceptDetailResponseSchema,
    );
    const auditBefore = await api.expectSuccess(
      "GET",
      API_PATHS.AUDIT_CHAIN_VERIFY,
      AuditChainVerifyResponseSchema,
    );

    const accepted = await api.expectSuccess(
      "POST",
      API_PATHS.ASSIST_DEDUPE_ACCEPT,
      DedupeAcceptResponseSchema,
      {
        fingerprint: synonymCandidate.fingerprint,
        left_ref_kind: synonymCandidate.left_ref.ref_kind,
        left_ref_id: synonymCandidate.left_ref.ref_id,
        right_ref_kind: synonymCandidate.right_ref.ref_kind,
        right_ref_id: synonymCandidate.right_ref.ref_id,
        expected_file_sha256: kgBefore.file_sha256,
      },
      [200],
    );

    expect(accepted.queued).toBe(false);
    expect(accepted.applied_action).toBe("attach_pending_to_concept");
    expect(accepted.primary_concept?.id).toBe(kgConceptId);
    expect(accepted.primary_concept?.aliases).toContain("知识图谱引擎");
    expect(
      accepted.primary_concept?.evidence.some((ev) => ev.relative_path === "notes/sql-followup.md"),
    ).toBe(true);
    expect(accepted.ontology_version ?? 0).toBeGreaterThan(kgBefore.concept.ontology_version);

    // 核验磁盘主概念页已落盘 aliases，且被挂接的 pending 已清退
    const conceptDiskText = fs.readFileSync(path.join(vault.dir, kgConceptNotePath), "utf8");
    expect(conceptDiskText).toContain("知识图谱引擎");

    const pendingList = await api.expectSuccess(
      "GET",
      `${API_PATHS.CONCEPTS}?status=pending`,
      ListConceptsResponseSchema,
    );
    expect(pendingList.items.some((item) => item.name === "知识图谱引擎")).toBe(false);

    // 重扫去重候选：已采纳对不再复现
    const rescan = await api.expectSuccess(
      "GET",
      API_PATHS.ASSIST_DEDUPE,
      DedupeScanResponseSchema,
    );
    expect(rescan.items.some((item) => item.fingerprint === synonymCandidate.fingerprint)).toBe(
      false,
    );

    // 哈希审计链增长且全链完好
    const auditAfter = await api.expectSuccess(
      "GET",
      API_PATHS.AUDIT_CHAIN_VERIFY,
      AuditChainVerifyResponseSchema,
    );
    expect(auditAfter.valid).toBe(true);
    expect(auditAfter.total_entries).toBeGreaterThan(auditBefore.total_entries);

    // 原始笔记与未选中概念逐字节零改动
    assertSnapshotsUnchanged(vault.dir, baselineSnapshots, "单条去重采纳落盘后");
  });

  test("拒绝误命中写入 decisions.yaml kind=dedupe，重扫与重建索引后永不复活", async () => {
    const rejected = await api.expectSuccess(
      "POST",
      API_PATHS.ASSIST_DEDUPE_REJECT,
      DedupeRejectResponseSchema,
      {
        fingerprint: falseHitCandidate.fingerprint,
        left_ref_kind: falseHitCandidate.left_ref.ref_kind,
        left_ref_id: falseHitCandidate.left_ref.ref_id,
        right_ref_kind: falseHitCandidate.right_ref.ref_kind,
        right_ref_id: falseHitCandidate.right_ref.ref_id,
      },
      [200],
    );

    expect(rejected.rejected).toBe(true);
    expect(rejected.fingerprint).toBe(falseHitCandidate.fingerprint);
    expect(rejected.entry.kind).toBe("dedupe");
    expect(rejected.entry.fingerprint).toBe(falseHitCandidate.fingerprint);

    // 磁盘真身 ontology/decisions.yaml 持久化 kind=dedupe 指纹
    const decisionsPath = path.join(vault.dir, "ontology/decisions.yaml");
    expect(fs.existsSync(decisionsPath)).toBe(true);
    const decisionsText = fs.readFileSync(decisionsPath, "utf8");
    expect(decisionsText).toContain("dedupe");
    expect(decisionsText).toContain(falseHitCandidate.fingerprint);

    // 重扫不复现
    const afterReject = await api.expectSuccess(
      "GET",
      API_PATHS.ASSIST_DEDUPE,
      DedupeScanResponseSchema,
    );
    expect(
      afterReject.items.some((item) => item.fingerprint === falseHitCandidate.fingerprint),
    ).toBe(false);

    // 重建 index.sqlite 后仍从 decisions.yaml 恢复抑制，永不复活
    await api.expectSuccess(
      "POST",
      API_PATHS.LIBRARY_REBUILD_INDEX,
      RebuildIndexResponseSchema,
      {},
    );
    const afterRebuild = await api.expectSuccess(
      "GET",
      API_PATHS.ASSIST_DEDUPE,
      DedupeScanResponseSchema,
    );
    expect(
      afterRebuild.items.some((item) => item.fingerprint === falseHitCandidate.fingerprint),
    ).toBe(false);

    assertSnapshotsUnchanged(vault.dir, baselineSnapshots, "拒绝去重候选并重建索引后");
  });
});

// =============================================================================
// 剧本 23 补充：跨作者去重采纳经 TALOS 转 Steward 审批提案（required 认证模式）
// =============================================================================

test.describe("v3.0 M23 剧本 23（多人协作）：跨作者去重采纳转 Steward 提案与审批落盘", () => {
  test("Contributor 提交跨作者去重采纳返 202 派单域 Steward，审批前零改盘，批准后写入主概念 aliases", async () => {
    const bootstrapToken = "e2e-m23-cross-author-bootstrap";
    const vault = createIsolatedVault({ seedNotes: false, seedInitialConcept: false });
    writeTextFile(
      vault.dir,
      "members/alice/alice-bus.md",
      ["# 事件总线实践", "", "业务编排通过 [[事件总线]] 解耦上下游模块通知。", ""].join("\n"),
    );
    writeTextFile(
      vault.dir,
      "members/bob/bob-bus.md",
      [
        "# 事件总线引擎说明",
        "",
        "底层通道使用 [[事件总线引擎]] 配合 [[事件总线调度器]] 支撑高并发投递，另留 [[私有草稿总线]] 待整理。",
        "",
      ].join("\n"),
    );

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
          "emp-alice,E231,Alice,,平台组,工程师,alice@example.com,13800138231,active",
          "emp-bob,E232,Bob,,数据组,工程师,bob@example.com,13800138232,active",
          "emp-steward,E233,Steward,,架构组,域维护者,steward@example.com,13800138233,active",
        ].join("\n"),
      });

      const usersRes = await ownerApi.expectSuccess(
        "GET",
        API_PATHS.ORG_USERS,
        ListOrgUsersResponseSchema,
      );
      const aliceUserId = usersRes.users.find((u) => u.name === "Alice")?.user_id;
      const bobUserId = usersRes.users.find((u) => u.name === "Bob")?.user_id;
      const stewardUserId = usersRes.users.find((u) => u.name === "Steward")?.user_id;
      expect(aliceUserId).toBeDefined();
      expect(bobUserId).toBeDefined();
      expect(stewardUserId).toBeDefined();
      if (!aliceUserId || !bobUserId || !stewardUserId) {
        throw new Error("missing org users");
      }

      for (const account of [
        { user_id: aliceUserId, username: "alice", password: "AlicePass123!" },
        { user_id: bobUserId, username: "bob", password: "BobPass123!" },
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
        {
          name: "协作去重域",
          description: "M23 跨作者去重 Steward 审批验证域",
          color: "violet",
        },
        [200, 201],
      );
      const collabDomainId = domainCreated.domain.id;

      await ownerApi.expectSuccess(
        "PUT",
        apiPathHelpers.domainStewards(collabDomainId),
        PutDomainStewardsResponseSchema,
        { steward_user_ids: [stewardUserId] },
      );

      // 配置 member_source_dirs[] 锁定成员私有目录归属并扫盘，使两位作者各自确认带不同 created_by_user_id
      const ontologyPath = path.join(vault.dir, "ontology/ontology.yaml");
      const ontologyRaw = fs.readFileSync(ontologyPath, "utf8");
      const memberDirsYaml = [
        "member_source_dirs:",
        `  - user_id: "${aliceUserId}"`,
        '    path_prefix: "members/alice/"',
        `  - user_id: "${bobUserId}"`,
        '    path_prefix: "members/bob/"',
        "",
      ].join("\n");
      fs.writeFileSync(ontologyPath, `${ontologyRaw.trimEnd()}\n${memberDirsYaml}`, "utf8");

      await ownerApi.expectSuccess("POST", API_PATHS.LIBRARY_SCAN, ScanLibraryResponseSchema, {});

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

      const aliceApi = await loginAs("alice", "AlicePass123!");
      const bobApi = await loginAs("bob", "BobPass123!");
      const stewardApi = await loginAs("steward", "StewardPass123!");

      const aliceConcept = await aliceApi.expectSuccess(
        "POST",
        API_PATHS.CONCEPTS_CONFIRM,
        ConceptWriteResponseSchema,
        {
          pending_key: normalizeTerm("事件总线"),
          name: "事件总线",
          summary: "业务模块间异步事件解耦总线。",
          key_points: ["Alice 负责维护"],
          domain_ids: [collabDomainId],
        },
        [200, 201],
      );
      const bobConcept1 = await bobApi.expectSuccess(
        "POST",
        API_PATHS.CONCEPTS_CONFIRM,
        ConceptWriteResponseSchema,
        {
          pending_key: normalizeTerm("事件总线引擎"),
          name: "事件总线引擎",
          summary: "高并发异步事件分发底层引擎。",
          key_points: ["Bob 负责维护"],
          domain_ids: [collabDomainId],
        },
        [200, 201],
      );
      const bobConcept2 = await bobApi.expectSuccess(
        "POST",
        API_PATHS.CONCEPTS_CONFIRM,
        ConceptWriteResponseSchema,
        {
          pending_key: normalizeTerm("事件总线调度器"),
          name: "事件总线调度器",
          summary: "负责事件总线分片路由与调度的核心组件。",
          key_points: ["Bob 负责维护"],
          domain_ids: [collabDomainId],
        },
        [200, 201],
      );

      const primaryBeforeSnapshot = snapshotVaultFiles(vault.dir, [
        aliceConcept.concept.note_path,
        bobConcept1.concept.note_path,
      ]);

      // Alice 扫描去重：跨作者对标 cross_author=true + requires_steward_approval=true + 组织目录消歧标签
      // 且遵守 ADR-094：Alice 读投影严禁暴露 Bob 私有路径（relative_path 脱敏为 ""）
      const scan = await aliceApi.expectSuccess(
        "GET",
        API_PATHS.ASSIST_DEDUPE,
        DedupeScanResponseSchema,
      );
      expect(JSON.stringify(scan)).not.toContain("members/bob");
      const aliceRelScan = await aliceApi.expectSuccess(
        "GET",
        API_PATHS.ASSIST_RELATION_SUGGESTIONS,
        RelationSuggestionsResponseSchema,
      );
      expect(JSON.stringify(aliceRelScan)).not.toContain("members/bob");

      // P0-1 回归 A：Contributor Alice 强行采纳/批量采纳/忽略 Bob 私有 pending → 全拦 403 ROLE_FORBIDDEN
      const bobPrivatePendingKey = normalizeTerm("私有草稿总线");
      await aliceApi.expectError(
        "POST",
        API_PATHS.ASSIST_DEDUPE_ACCEPT,
        403,
        {
          left_ref_kind: "concept",
          left_ref_id: bobConcept1.concept.id,
          right_ref_kind: "pending",
          right_ref_id: bobPrivatePendingKey,
        },
        "ROLE_FORBIDDEN",
      );
      await aliceApi.expectError(
        "POST",
        API_PATHS.ASSIST_DEDUPE_BATCH_ACCEPT,
        403,
        {
          items: [
            {
              left_ref_kind: "concept",
              left_ref_id: bobConcept1.concept.id,
              right_ref_kind: "pending",
              right_ref_id: bobPrivatePendingKey,
            },
          ],
        },
        "ROLE_FORBIDDEN",
      );
      await aliceApi.expectError(
        "POST",
        API_PATHS.ASSIST_DEDUPE_REJECT,
        403,
        {
          left_ref_kind: "concept",
          left_ref_id: bobConcept1.concept.id,
          right_ref_kind: "pending",
          right_ref_id: bobPrivatePendingKey,
        },
        "ROLE_FORBIDDEN",
      );

      // P0-1 回归 B：Contributor Alice 强行采纳 Bob 同作者同域的两个已确认概念 → 绝不越权直行，转 202 Steward 提案
      const bobPairQueued = await aliceApi.expectSuccess(
        "POST",
        API_PATHS.ASSIST_DEDUPE_ACCEPT,
        DedupeAcceptResponseSchema,
        {
          left_ref_kind: "concept",
          left_ref_id: bobConcept1.concept.id,
          right_ref_kind: "concept",
          right_ref_id: bobConcept2.concept.id,
        },
        [202],
      );
      expect(bobPairQueued.queued).toBe(true);
      expect(bobPairQueued.proposal?.assignee_steward_ids).toContain(stewardUserId);
      assertSnapshotsUnchanged(vault.dir, primaryBeforeSnapshot, "越权防线触发后磁盘零改写");
      const crossAuthorPair = findDedupePair(scan.items, "事件总线", "事件总线引擎");
      expect(crossAuthorPair, "应检出跨作者近邻候选 事件总线 ↔ 事件总线引擎").toBeDefined();
      if (!crossAuthorPair) throw new Error("missing cross-author pair");

      expect(crossAuthorPair.cross_author).toBe(true);
      expect(crossAuthorPair.cross_domain).toBe(false);
      expect(crossAuthorPair.requires_steward_approval).toBe(true);
      const authorLabels = [
        crossAuthorPair.left_ref.author_label ?? "",
        crossAuthorPair.right_ref.author_label ?? "",
      ];
      expect(authorLabels.some((label) => label.includes("Alice"))).toBe(true);
      expect(authorLabels.some((label) => label.includes("Bob"))).toBe(true);

      // Contributor（Alice）发起单条采纳 → TALOS 转 202 Steward 变更提案，批准前主概念文件零改动
      const primarySide =
        crossAuthorPair.left_ref.ref_id === aliceConcept.concept.id ? "left" : "right";
      const queued = await aliceApi.expectSuccess(
        "POST",
        API_PATHS.ASSIST_DEDUPE_ACCEPT,
        DedupeAcceptResponseSchema,
        {
          fingerprint: crossAuthorPair.fingerprint,
          left_ref_kind: crossAuthorPair.left_ref.ref_kind,
          left_ref_id: crossAuthorPair.left_ref.ref_id,
          right_ref_kind: crossAuthorPair.right_ref.ref_kind,
          right_ref_id: crossAuthorPair.right_ref.ref_id,
          primary_side: primarySide,
        },
        [202],
      );

      expect(queued.queued).toBe(true);
      expect(queued.proposal).toBeDefined();
      expect(queued.proposal?.status).toBe("pending");
      expect(queued.proposal?.action_id).toBe("assist.dedupe_accept");
      expect(queued.proposal?.assignee_steward_ids).toContain(stewardUserId);
      assertSnapshotsUnchanged(vault.dir, primaryBeforeSnapshot, "Steward 审批前主概念页");

      // 目标域 Steward 单签批准后，主概念 aliases 正式落盘且审计链完好
      const approved = await stewardApi.expectSuccess(
        "POST",
        apiPathHelpers.governanceProposalApprove(queued.proposal!.proposal_id),
        ProposalActionResponseSchema,
        { comment: "跨作者同义归并核验通过" },
      );
      expect(approved.proposal.status).toBe("approved");

      const detailAfterApprove = await ownerApi.expectSuccess(
        "GET",
        apiPathHelpers.conceptById(aliceConcept.concept.id),
        ConceptDetailResponseSchema,
      );
      expect(detailAfterApprove.concept.aliases).toContain("事件总线引擎");

      const chain = await ownerApi.expectSuccess(
        "GET",
        API_PATHS.AUDIT_CHAIN_VERIFY,
        AuditChainVerifyResponseSchema,
      );
      expect(chain.valid).toBe(true);
    } finally {
      await server?.stop();
      vault.cleanup();
    }
  });
});

// =============================================================================
// 剧本 24：确定性共现/拓扑建图建议、写入前 1 跳预览与 VAL-15/VAL-02/VAL-04 校验
// =============================================================================

test.describe("v3.0 M23 剧本 24：共现/拓扑双路隔离建图建议、写入前预览与受控落盘", () => {
  test.describe.configure({ mode: "serial" });

  let vault: IsolatedVault;
  let server: IsolatedServerHandle;
  let api: ApiClient;

  let conceptAId = "";
  let conceptBId = "";
  let conceptCId = "";
  let conceptDId = "";
  let chainA2Id = "";
  let chainB2Id = "";
  let chainC2Id = "";
  let mcpBearer = "";

  let acSuggestion: RelationSuggestion;
  let adSuggestion: RelationSuggestion;

  const relationsYamlPath = "ontology/relations.yaml";

  async function callMcpGetConceptRelations(conceptId: string): Promise<string> {
    const res = await fetch(`${server.baseUrl}${API_PATHS.MCP_HTTP_ENDPOINT}`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
        authorization: `Bearer ${mcpBearer}`,
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: {
          name: "get_concept_relations",
          arguments: { concept_id: conceptId },
        },
      }),
    });
    expect(res.status).toBe(200);
    return res.text();
  }

  test.beforeAll(async () => {
    vault = createIsolatedVault({ seedNotes: false, seedInitialConcept: false });

    // 预置含自定义 ai_candidate: false 类型（MANUAL_ONLY）的 ontology.yaml
    writeTextFile(vault.dir, "ontology/ontology.yaml", buildOntologyYamlWithManualOnlyRelation());

    // 共现材料：A-C 同现于 cooccurrence-ac.md；A-D 同现于 cooccurrence-ad.md（A-D 无拓扑共同邻居）
    writeTextFile(
      vault.dir,
      "notes/cooccurrence-ac.md",
      [
        "# 削峰架构笔记",
        "",
        "高并发链路用 [[消息队列]] 承载流量波峰，实现 [[异步削峰]]。",
        "",
      ].join("\n"),
    );
    writeTextFile(
      vault.dir,
      "notes/cooccurrence-ad.md",
      ["# 存储底层备忘", "", "[[消息队列]] 的吞吐基线依托磁盘 [[顺序日志]] 写入能力。", ""].join(
        "\n",
      ),
    );

    server = await startIsolatedServer({ vaultDir: vault.dir });
    api = new ApiClient(server.baseUrl, vault);

    const createCertified = async (name: string, summary: string) => {
      const res = await api.expectSuccess(
        "POST",
        API_PATHS.CONCEPTS,
        ConceptWriteResponseSchema,
        {
          name,
          summary,
          key_points: [`${name}核心要点`],
          domain_ids: [DEFAULT_DOMAIN_ID],
        },
        [200, 201],
      );
      return res.concept.id;
    };

    conceptAId = await createCertified("消息队列", "解耦生产与消费的异步消息通道。");
    conceptBId = await createCertified("事件驱动架构", "基于领域事件触发松耦合协作的架构风格。");
    conceptCId = await createCertified("异步削峰", "通过缓冲队列平滑突发流量高峰的稳定性策略。");
    conceptDId = await createCertified("顺序日志", "仅追加写入磁盘以换取高顺序吞吐的数据结构。");

    // 另建 3 节点 BROADER 链（无共享文档）：验证纯拓扑建议 + acyclic 判环 422
    chainA2Id = await createCertified("层节点甲", "层级链路起点概念。");
    chainB2Id = await createCertified("层节点乙", "层级链路中间枢纽概念。");
    chainC2Id = await createCertified("层节点丙", "层级链路终点概念。");

    // 已确认显式边：A --RELATED_TO--> B --RELATED_TO--> C（A 与 C 共享唯一已确认共同邻居 B）
    await api.expectSuccess("POST", API_PATHS.RELATIONS, CreateRelationResponseSchema, {
      source_id: conceptAId,
      target_id: conceptBId,
      relation_type: "RELATED_TO",
      rationale: "消息队列支撑事件驱动架构落地",
    });
    await api.expectSuccess("POST", API_PATHS.RELATIONS, CreateRelationResponseSchema, {
      source_id: conceptBId,
      target_id: conceptCId,
      relation_type: "RELATED_TO",
      rationale: "事件驱动架构常见异步削峰场景",
    });

    // 已确认 BROADER 链：A2 --BROADER--> B2 --BROADER--> C2
    await api.expectSuccess("POST", API_PATHS.RELATIONS, CreateRelationResponseSchema, {
      source_id: chainA2Id,
      target_id: chainB2Id,
      relation_type: "BROADER",
      rationale: "层节点甲归属层节点乙",
    });
    await api.expectSuccess("POST", API_PATHS.RELATIONS, CreateRelationResponseSchema, {
      source_id: chainB2Id,
      target_id: chainC2Id,
      relation_type: "BROADER",
      rationale: "层节点乙归属层节点丙",
    });

    // 扫描笔记使 RuntimeDocument.wikilinks 命中已确认概念，产出共现信号
    await api.expectSuccess("POST", API_PATHS.LIBRARY_SCAN, ScanLibraryResponseSchema, {});

    // 开放专用 MCP 域与令牌以验证「确认前 MCP 0 渲染未确认边、确认后立即可见」
    const openDom = await api.expectSuccess(
      "POST",
      API_PATHS.DOMAINS,
      DomainWriteResponseSchema,
      {
        name: "架构开放域",
        linked_concept_ids: [conceptAId, conceptBId, conceptCId, conceptDId],
      },
      [200, 201],
    );
    const policyRes = await fetch(`${server.baseUrl}${API_PATHS.SETTINGS_ACCESS_POLICY}`, {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ mcp_exposure: { allowed_domain_ids: [openDom.domain.id] } }),
    });
    expect(policyRes.status).toBe(200);
    const tokenRes = await fetch(`${server.baseUrl}${API_PATHS.MCP_TOKENS}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name: "m23-e2e-mcp", scoped_domain_ids: [openDom.domain.id] }),
    });
    expect(tokenRes.status).toBe(200);
    mcpBearer = ((await tokenRes.json()) as { token: string }).token;
  });

  test.afterAll(async () => {
    await server?.stop();
    vault?.cleanup();
  });

  test("双路隔离扫描仅推荐 ai_candidate=true 类型，且确认前图谱与 relations.yaml 零变化 (AC-R3-11 / AC-R3-13)", async () => {
    const relationsBefore = snapshotVaultFiles(vault.dir, [relationsYamlPath]);

    const suggestions = await api.expectSuccess(
      "GET",
      API_PATHS.ASSIST_RELATION_SUGGESTIONS,
      RelationSuggestionsResponseSchema,
    );

    // 仅暴露 ai_candidate !== false 的已注册关系类型，排除 MANUAL_ONLY
    const allowedKeys = suggestions.allowed_relation_types.map((t) => t.key);
    expect(allowedKeys).toContain("RELATED_TO");
    expect(allowedKeys).toContain("BROADER");
    expect(allowedKeys).not.toContain("MANUAL_ONLY");

    for (const item of suggestions.items) {
      expect(item.allowed_relation_types).not.toContain("MANUAL_ONLY");
      expect(item.allowed_relation_types).toContain(item.recommended_relation_type);
    }

    // A ↔ C：双路同时命中（文档共现 >= 1 + 已确认共同邻居 B = 1 + Adamic-Adar > 0）
    const foundAC = findRelationPair(suggestions.items, conceptAId, conceptCId);
    expect(foundAC, "应检出消息队列 ↔ 异步削峰建图建议").toBeDefined();
    if (!foundAC) throw new Error("missing A-C suggestion");
    acSuggestion = foundAC;
    expect(acSuggestion.cooccurrence.shared_doc_count).toBeGreaterThanOrEqual(1);
    expect(acSuggestion.cooccurrence.score).toBeGreaterThan(0);
    expect(acSuggestion.topology.common_neighbor_count).toBe(1);
    expect(acSuggestion.topology.common_neighbor_names).toContain("事件驱动架构");
    expect(acSuggestion.topology.adamic_adar).toBeGreaterThan(0);
    expect(acSuggestion.topology.score).toBeGreaterThan(0);
    expect(acSuggestion.combined_score).toBeGreaterThan(0);

    // A ↔ D：纯文档共现，验证共现绝不混入图拓扑打分（topology === 0）
    const foundAD = findRelationPair(suggestions.items, conceptAId, conceptDId);
    expect(foundAD, "应检出消息队列 ↔ 顺序日志纯共现建图建议").toBeDefined();
    if (!foundAD) throw new Error("missing A-D suggestion");
    adSuggestion = foundAD;
    expect(adSuggestion.cooccurrence.shared_doc_count).toBeGreaterThanOrEqual(1);
    expect(adSuggestion.cooccurrence.score).toBeGreaterThan(0);
    expect(adSuggestion.topology.common_neighbor_count).toBe(0);
    expect(adSuggestion.topology.score).toBe(0);

    // A2 ↔ C2：纯已确认边图拓扑（0 共享文档，共同邻居 B2 = 1）
    const foundA2C2 = findRelationPair(suggestions.items, chainA2Id, chainC2Id);
    expect(foundA2C2, "应检出层节点甲 ↔ 层节点丙纯拓扑建图建议").toBeDefined();
    expect(foundA2C2?.cooccurrence.shared_doc_count).toBe(0);
    expect(foundA2C2?.cooccurrence.score).toBe(0);
    expect(foundA2C2?.topology.common_neighbor_count).toBe(1);
    expect(foundA2C2?.topology.common_neighbor_names).toContain("层节点乙");
    expect(foundA2C2?.topology.score ?? 0).toBeGreaterThan(0);

    // 确认前：relations.yaml 逐字节不变，图谱与 MCP 均 0 渲染未确认建议边
    assertSnapshotsUnchanged(vault.dir, relationsBefore, "只读建图建议扫描后");
    const graphBefore = await api.expectSuccess("GET", API_PATHS.GRAPH, GraphResponseSchema);
    const hasACInGraph = graphBefore.edges.some(
      (e) =>
        (e.source_id === conceptAId && e.target_id === conceptCId) ||
        (e.source_id === conceptCId && e.target_id === conceptAId),
    );
    expect(hasACInGraph).toBe(false);

    const mcpBefore = await callMcpGetConceptRelations(conceptAId);
    expect(mcpBefore).toContain("事件驱动架构");
    expect(mcpBefore).not.toContain("异步削峰");
    expect(mcpBefore).not.toContain("顺序日志");
  });

  test("写入前 1 跳预览返回新增边、邻接度变化、判环与类型标记，多次调用幂等且零写副作用 (AC-R3-12)", async () => {
    const relationsBefore = snapshotVaultFiles(vault.dir, [relationsYamlPath]);
    const previewQuery = `?source_id=${encodeURIComponent(conceptAId)}&target_id=${encodeURIComponent(conceptCId)}&relation_type=RELATED_TO`;

    const preview1 = await api.expectSuccess(
      "GET",
      `${API_PATHS.ASSIST_RELATION_PREVIEW}${previewQuery}`,
      RelationPreviewResponseSchema,
    );
    const preview2 = await api.expectSuccess(
      "GET",
      `${API_PATHS.ASSIST_RELATION_PREVIEW}${previewQuery}`,
      RelationPreviewResponseSchema,
    );
    expect(preview2).toEqual(preview1);

    expect(preview1.proposed_edge).toMatchObject({
      source_id: conceptAId,
      target_id: conceptCId,
      relation_type: "RELATED_TO",
      is_new: true,
    });
    expect(preview1.would_create_cycle).toBe(false);
    expect(preview1.already_exists).toBe(false);
    expect(preview1.relation_type_allowed).toBe(true);

    const sourceNode = preview1.affected_nodes.find((n) => n.concept_id === conceptAId);
    const targetNode = preview1.affected_nodes.find((n) => n.concept_id === conceptCId);
    const commonNode = preview1.affected_nodes.find((n) => n.concept_id === conceptBId);
    expect(sourceNode).toMatchObject({ role: "source", existing_degree: 1, delta_degree: 1 });
    expect(targetNode).toMatchObject({ role: "target", existing_degree: 1, delta_degree: 1 });
    expect(commonNode).toMatchObject({
      role: "common_neighbor",
      existing_degree: 2,
      delta_degree: 0,
    });
    expect(preview1.one_hop_edges.some((e) => e.is_new)).toBe(true);
    expect(preview1.one_hop_edges.some((e) => !e.is_new)).toBe(true);

    // 预览成环边与禁建议类型：只读如实回报布尔标记，不抛 422、零写副作用
    const cyclePreview = await api.expectSuccess(
      "GET",
      `${API_PATHS.ASSIST_RELATION_PREVIEW}?source_id=${encodeURIComponent(chainC2Id)}&target_id=${encodeURIComponent(chainA2Id)}&relation_type=BROADER`,
      RelationPreviewResponseSchema,
    );
    expect(cyclePreview.would_create_cycle).toBe(true);
    expect(cyclePreview.relation_type_allowed).toBe(true);

    const disallowedPreview = await api.expectSuccess(
      "GET",
      `${API_PATHS.ASSIST_RELATION_PREVIEW}?source_id=${encodeURIComponent(conceptAId)}&target_id=${encodeURIComponent(conceptCId)}&relation_type=MANUAL_ONLY`,
      RelationPreviewResponseSchema,
    );
    expect(disallowedPreview.relation_type_allowed).toBe(false);

    assertSnapshotsUnchanged(vault.dir, relationsBefore, "写入前预览调用后");
  });

  test("确认 1 条写 relations.yaml (ai_confirmed) 并入图谱与审计链，拒绝 1 条写 decisions.yaml 重建后不复活", async () => {
    const auditBefore = await api.expectSuccess(
      "GET",
      API_PATHS.AUDIT_CHAIN_VERIFY,
      AuditChainVerifyResponseSchema,
    );

    const accepted = await api.expectSuccess(
      "POST",
      API_PATHS.ASSIST_RELATION_ACCEPT,
      RelationSuggestionAcceptResponseSchema,
      {
        fingerprint: acSuggestion.fingerprint,
        source_id: conceptAId,
        target_id: conceptCId,
        relation_type: "RELATED_TO",
        rationale: "拓扑共同邻居与文档共现一致，人工确认建边",
      },
      [200],
    );

    expect(accepted.queued).toBe(false);
    expect(accepted.relation).toBeDefined();
    expect(accepted.relation?.assertion_origin).toBe("ai_confirmed");
    expect(accepted.relation?.source_id).toBe(conceptAId);
    expect(accepted.relation?.target_id).toBe(conceptCId);
    expect(accepted.relation?.relation_type).toBe("RELATED_TO");

    // 磁盘 relations.yaml 落盘且标注 assertion_origin: ai_confirmed
    const relationsYaml = fs.readFileSync(path.join(vault.dir, relationsYamlPath), "utf8");
    expect(relationsYaml).toContain(accepted.relation!.id);
    expect(relationsYaml).toContain("ai_confirmed");

    // 图谱与 MCP 立即可见该确认边（未确认的 A↔D 仍 0 泄漏）
    const graphAfter = await api.expectSuccess("GET", API_PATHS.GRAPH, GraphResponseSchema);
    expect(
      graphAfter.edges.some(
        (e) =>
          e.source_id === conceptAId &&
          e.target_id === conceptCId &&
          e.relation_type === "RELATED_TO",
      ),
    ).toBe(true);
    const mcpAfter = await callMcpGetConceptRelations(conceptAId);
    expect(mcpAfter).toContain("异步削峰");
    expect(mcpAfter).not.toContain("顺序日志");

    // 哈希审计链增长且全链完好
    const auditAfter = await api.expectSuccess(
      "GET",
      API_PATHS.AUDIT_CHAIN_VERIFY,
      AuditChainVerifyResponseSchema,
    );
    expect(auditAfter.valid).toBe(true);
    expect(auditAfter.total_entries).toBeGreaterThan(auditBefore.total_entries);

    // 拒绝 A ↔ D 建议 → 写 decisions.yaml kind=relation_suggestion，重扫与重建索引后均不复活
    const rejected = await api.expectSuccess(
      "POST",
      API_PATHS.ASSIST_RELATION_REJECT,
      RelationSuggestionRejectResponseSchema,
      {
        fingerprint: adSuggestion.fingerprint,
        source_id: adSuggestion.source.concept_id,
        target_id: adSuggestion.target.concept_id,
        relation_type: adSuggestion.recommended_relation_type,
      },
      [200],
    );
    expect(rejected.rejected).toBe(true);
    expect(rejected.entry.kind).toBe("relation_suggestion");

    const decisionsText = fs.readFileSync(path.join(vault.dir, "ontology/decisions.yaml"), "utf8");
    expect(decisionsText).toContain("relation_suggestion");
    expect(decisionsText).toContain(rejected.entry.fingerprint);

    const rescanAfter = await api.expectSuccess(
      "GET",
      API_PATHS.ASSIST_RELATION_SUGGESTIONS,
      RelationSuggestionsResponseSchema,
    );
    expect(findRelationPair(rescanAfter.items, conceptAId, conceptCId)).toBeUndefined();
    expect(findRelationPair(rescanAfter.items, conceptAId, conceptDId)).toBeUndefined();

    await api.expectSuccess(
      "POST",
      API_PATHS.LIBRARY_REBUILD_INDEX,
      RebuildIndexResponseSchema,
      {},
    );
    const rescanAfterRebuild = await api.expectSuccess(
      "GET",
      API_PATHS.ASSIST_RELATION_SUGGESTIONS,
      RelationSuggestionsResponseSchema,
    );
    expect(findRelationPair(rescanAfterRebuild.items, conceptAId, conceptDId)).toBeUndefined();
  });

  test("VAL-15 / VAL-02 / VAL-04 写前拦截：未注册类型、ai_candidate=false、成环 acyclic 与自指均返 422 且零副作用 (EC-24)", async () => {
    const relationsBefore = snapshotVaultFiles(vault.dir, [relationsYamlPath]);

    // 1. 未注册关系类型 → 422 VAL-15
    const unregisteredErr = await api.expectError(
      "POST",
      API_PATHS.ASSIST_RELATION_ACCEPT,
      422,
      {
        source_id: conceptAId,
        target_id: conceptDId,
        relation_type: "UNREGISTERED_REL",
        rationale: "尝试提交未注册关系类型",
      },
      "VALIDATION_ERROR",
    );
    expect(unregisteredErr.error.details?.some((d) => d.rule === "VAL-15")).toBe(true);

    // 2. 已注册但 ai_candidate: false 类型 → 422 VAL-15
    const disallowedErr = await api.expectError(
      "POST",
      API_PATHS.ASSIST_RELATION_ACCEPT,
      422,
      {
        source_id: conceptAId,
        target_id: conceptDId,
        relation_type: "MANUAL_ONLY",
        rationale: "尝试提交禁止建议的关系类型",
      },
      "VALIDATION_ERROR",
    );
    expect(disallowedErr.error.details?.some((d) => d.rule === "VAL-15")).toBe(true);

    // 3. 成环 acyclic 关系（A2 -> B2 -> C2 已存在，提交 C2 -> A2 BROADER）→ 422 VAL-02
    const cycleErr = await api.expectError(
      "POST",
      API_PATHS.ASSIST_RELATION_ACCEPT,
      422,
      {
        source_id: chainC2Id,
        target_id: chainA2Id,
        relation_type: "BROADER",
        rationale: "尝试闭合层级有向环",
      },
      "VALIDATION_ERROR",
    );
    expect(cycleErr.error.details?.some((d) => d.rule === "VAL-02")).toBe(true);

    // 4. 自指非法端点 → 422 VAL-04
    const selfLoopErr = await api.expectError(
      "POST",
      API_PATHS.ASSIST_RELATION_ACCEPT,
      422,
      {
        source_id: conceptAId,
        target_id: conceptAId,
        relation_type: "RELATED_TO",
        rationale: "尝试提交自指关系",
      },
      "VALIDATION_ERROR",
    );
    expect(selfLoopErr.error.details?.some((d) => d.rule === "VAL-04")).toBe(true);

    // 所有 422 拦截均零写副作用
    assertSnapshotsUnchanged(vault.dir, relationsBefore, "VAL-15/VAL-02/VAL-04 422 拦截后");
  });
});

// =============================================================================
// 剧本 23–24 真浏览器交互验证（含按需浅/深双主题实拍）
// =============================================================================

test.describe("v3.0 M23 剧本 23–24：概念库去重抽屉、建图建议双路评分与写入前预览浏览器闭环", () => {
  let stack: IsolatedFullStackHandle | undefined;

  test.afterEach(async () => {
    await stack?.stop();
    stack = undefined;
  });

  test("真浏览器核验去重候选歧义警示、建图建议双路隔离评分与只读写入前预览", async ({ page }) => {
    stack = await startIsolatedFullStack({
      seedNotes: false,
      seedInitialConcept: false,
      prepareVault: (vaultDir) => {
        writeTextFile(
          vaultDir,
          "notes/m23-ui-seed.md",
          [
            "# 系统设计摘录",
            "",
            "在网关与数据层之间，常见 [[SQL]] 与 [[SQL 调优]]、[[知识图谱]] 与 [[知识图谱引擎]]。",
            "高并发链路同时使用 [[消息队列]] 与 [[异步削峰]]。",
            "",
          ].join("\n"),
        );
      },
    });

    const api = new ApiClient(stack.apiBaseUrl, stack.vault);
    await api.expectSuccess("POST", API_PATHS.LIBRARY_SCAN, ScanLibraryResponseSchema, {});

    // 构造概念：SQL 调优（与待确认 SQL 触发短英文词歧义）、知识图谱（与知识图谱引擎触发非歧义）、
    // 消息队列 + 事件驱动架构 + 异步削峰（构造共现 + 共同邻居双路建图建议）
    const createC = async (name: string, summary: string) => {
      const res = await api.expectSuccess(
        "POST",
        API_PATHS.CONCEPTS,
        ConceptWriteResponseSchema,
        { name, summary, key_points: [`${name}要点`], domain_ids: [DEFAULT_DOMAIN_ID] },
        [200, 201],
      );
      return res.concept.id;
    };
    await createC("SQL 调优", "针对关系数据库查询执行计划的性能优化方法。");
    await createC("知识图谱", "以实体和关系组织的结构化语义知识网络。");
    const mqId = await createC("消息队列", "解耦生产与消费的异步消息通道。");
    const edaId = await createC("事件驱动架构", "基于领域事件触发松耦合协作的架构风格。");
    const peakId = await createC("异步削峰", "通过缓冲队列平滑突发流量高峰的稳定性策略。");

    await api.expectSuccess("POST", API_PATHS.RELATIONS, CreateRelationResponseSchema, {
      source_id: mqId,
      target_id: edaId,
      relation_type: "RELATED_TO",
      rationale: "消息队列支撑事件驱动架构",
    });
    await api.expectSuccess("POST", API_PATHS.RELATIONS, CreateRelationResponseSchema, {
      source_id: edaId,
      target_id: peakId,
      relation_type: "RELATED_TO",
      rationale: "事件驱动架构常见异步削峰",
    });
    await api.expectSuccess("POST", API_PATHS.LIBRARY_SCAN, ScanLibraryResponseSchema, {});

    const relationsBefore = snapshotVaultFiles(stack.vault.dir, ["ontology/relations.yaml"]);

    // v3.5 M32（ADR-110 ①）：治理请求全程留痕——进页面与展开菜单均不得触发去重 / 建图扫描
    const assistRequests: string[] = [];
    page.on("request", (req) => {
      const pathname = new URL(req.url()).pathname;
      if (pathname.startsWith("/api/assist/")) assistRequests.push(pathname);
    });

    await page.goto(`${stack.webBaseUrl}/#/glossary`, { waitUntil: "networkidle" });
    await navigateToView(page, "概念库");
    // 治理入口收进「治理 ▾」：折叠态 0 待处理角标、菜单项不可见、进页面零治理请求
    const governanceTrigger = page.getByTestId("btn-open-governance-menu");
    await expect(governanceTrigger).toBeVisible();
    await expect(governanceTrigger.locator(".ant-badge")).toHaveCount(0);
    await expect(page.getByTestId("btn-open-dedupe-drawer")).toBeHidden();
    expect(assistRequests).toEqual([]);
    // 展开菜单只查询清理清单计数（守 AC-R3-11），去重 / 建图此刻仍不扫描
    await governanceTrigger.click();
    await expect(page.getByTestId("btn-open-dedupe-drawer")).toBeVisible();
    await expect(page.getByTestId("btn-open-relation-drawer")).toBeVisible();
    await expect(page.getByTestId("governance-cleanup-count")).toBeVisible();
    expect(assistRequests).toEqual([API_PATHS.ASSIST_CLEANUP]);
    await page.keyboard.press("Escape");
    await expect(page.getByTestId("btn-open-dedupe-drawer")).toBeHidden();

    const captureDir =
      process.env.M23_CAPTURE_SCREENSHOTS === "1"
        ? path.resolve(process.cwd(), "docs/reviews/v3.0-m23-assist-preview")
        : null;
    if (captureDir) {
      fs.mkdirSync(captureDir, { recursive: true });
    }

    const waitForOverlaysSettled = async () => {
      await expect
        .poll(
          () =>
            page.evaluate(
              () =>
                document.querySelectorAll(
                  ".ant-drawer-enter, .ant-drawer-appear, .ant-zoom-enter, .ant-zoom-appear, .ant-fade-enter, .ant-fade-appear",
                ).length,
            ),
          { timeout: 5_000 },
        )
        .toBe(0);
    };

    const verifyDrawersForTheme = async (themeLabel: "light" | "dark") => {
      // 1. 去重候选抽屉
      await openGovernanceMenuItem(page, "btn-open-dedupe-drawer");
      const dedupeDrawer = page.getByTestId("dedupe-drawer");
      await expect(dedupeDrawer).toBeVisible();
      await expect(dedupeDrawer.getByTestId("dedupe-candidate-row").first()).toBeVisible();
      // v3.1 返工轮 2：歧义提示按真实命中原因分项人话展示（此刻抽屉内为短词候选；
      // 跨域句式由 apps/web/test/glossary/dedupe-drawer.test.tsx 夹具覆盖）
      await expect(dedupeDrawer).toContainText("短英文词易撞义，禁批量合并，请展开对比后逐条裁决");
      if (captureDir) {
        await waitForOverlaysSettled();
        await page.screenshot({
          path: path.join(captureDir, `m23-dedupe-${themeLabel}.png`),
          animations: "disabled",
        });
      }
      await page.locator(".ant-drawer-close").last().click();
      await expect(dedupeDrawer).toBeHidden();

      // 2. 建图建议抽屉 + 写入前预览弹窗
      await openGovernanceMenuItem(page, "btn-open-relation-drawer");
      const relDrawer = page.getByTestId("relation-suggestion-drawer");
      await expect(relDrawer).toBeVisible();
      const firstRow = relDrawer.getByTestId("relation-suggestion-row").first();
      await expect(firstRow).toBeVisible();
      await expect(relDrawer).toContainText("文档共现分");
      await expect(relDrawer).toContainText("已确认边图拓扑分");
      if (captureDir) {
        await waitForOverlaysSettled();
        await page.screenshot({
          path: path.join(captureDir, `m23-relations-${themeLabel}.png`),
          animations: "disabled",
        });
      }

      await firstRow.getByRole("button", { name: "写入前预览" }).click();
      const previewModal = page.getByTestId("relation-preview-modal");
      await expect(previewModal).toBeVisible();
      await expect(previewModal.getByTestId("relation-preview-card")).toBeVisible();
      await expect(previewModal).toContainText("预览为只读操作，零写入副作用");
      if (captureDir) {
        await waitForOverlaysSettled();
        await page.screenshot({
          path: path.join(captureDir, `m23-relation-preview-${themeLabel}.png`),
          animations: "disabled",
        });
      }
      await page
        .locator(".ant-modal-footer")
        .getByRole("button", { name: /取\s*消/ })
        .click();
      await expect(previewModal).toBeHidden();
      await page.locator(".ant-drawer-close").last().click();
      await expect(relDrawer).toBeHidden();
    };

    // 浅色主题核验 + 可选实拍
    await verifyDrawersForTheme("light");
    // 切换深色主题（三态循环直至 html.dark 生效）核验 + 可选实拍
    for (let i = 0; i < 3; i += 1) {
      const isDark = await page.evaluate(() => document.documentElement.classList.contains("dark"));
      if (isDark) break;
      await page.getByTestId("action-toggle-theme").click();
    }
    await expect
      .poll(() => page.evaluate(() => document.documentElement.classList.contains("dark")), {
        timeout: 5_000,
      })
      .toBe(true);
    await verifyDrawersForTheme("dark");

    // 全程仅只读预览，relations.yaml 逐字节零改动
    assertSnapshotsUnchanged(stack.vault.dir, relationsBefore, "浏览器只读查看与预览后");
  });
});
