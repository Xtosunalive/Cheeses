import fs from "node:fs";
import path from "node:path";
import { type Page, expect, test } from "@playwright/test";
import {
  API_PATHS,
  AuditChainVerifyResponseSchema,
  AuthSessionResponseSchema,
  CleanupListResponseSchema,
  ConceptDetailResponseSchema,
  ConceptTypesResponseSchema,
  ConceptTypesWriteResponseSchema,
  ConceptWriteResponseSchema,
  CreateRelationResponseSchema,
  DEFAULT_DOMAIN_DESCRIPTION,
  DEFAULT_DOMAIN_ID,
  DEFAULT_DOMAIN_NAME,
  DEFAULT_RELATION_TYPE_DEFS,
  DocumentsTreeResponseSchema,
  DomainWriteResponseSchema,
  ListConceptsResponseSchema,
  ListOrgUsersResponseSchema,
  OrgSyncResponseSchema,
  PutDomainStewardsResponseSchema,
  SPEC_VERSION,
  ScanLibraryResponseSchema,
  apiPathHelpers,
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
 * v3.0 M24 端到端全栈隔离回归（`剧本 25` / AC-R1-11、AC-R2-11~12、AC-R12-11、VAL-13）：
 * 1. 旧库零迁移加载：无 `concept_types` 的旧 `ontology.yaml` + 无 `type` 字段的旧 `concepts/*.md`
 *    启动扫盘 0 报错；`GET /api/concepts` 卡片保持 `groups/counts/tags` 结构，省略 `type` 等价未分类，
 *    同时携带 `updated_at` / `relations_count` / `evidence_count` 派生投影；
 * 2. 概念类型注册（VAL-13 / C 档仅 Owner）：
 *    - Owner 注册/更新/删除 `concept_types[]` 落盘 `ontology.yaml` 并入哈希审计链；
 *    - 重复 `key` 与新建概念提交未注册 `type` 均返 422（`details[0].rule === "VAL-13"`）且零副作用；
 *    - 非 Owner（Contributor / Domain Steward）写 `concept-types` 统一返 403 且磁盘零改写；
 * 3. 可选类型与双区正文零损：
 *    - 新建/编辑概念选用已注册类型且推荐属性键名留空可正常保存，frontmatter 正确写 `type`；
 *    - `PATCH /api/concepts/:id` 传 `type: null` 恢复未分类，概念 `## 说明与思考` 自由正文逐字节零损；
 * 4. 治理清理清单与互斥口径（AC-R2-12）：
 *    - `GET /api/assist/cleanup` 检出 `missing_summary` / `missing_evidence` / `isolated_node` / `isolated_subgraph`，
 *      且 `isolated_node (size=1)` 与 `isolated_subgraph (size>=2)` 严格互斥；
 *    - 修复缺简介概念与孤立概念后刷新清单，对应条目消退；
 * 5. 真浏览器闭环（含 `M24_CAPTURE_SCREENSHOTS=1` 浅/深双主题实拍）：
 *    - 概念表单选用类型后展示推荐属性键名提示且留空可保存；
 *    - 概念库切换只读「表格」视图，核验「类型 / 关系数 / 证据数」列、按域/类型筛选及点击行进入详情；
 *    - 打开概念类型抽屉与治理清理清单抽屉，经「去处理」直达修复并刷新验证消退。
 */

const LEGACY_KAFKA_ID = "c0000024-0000-4000-8000-000000000001";
const LEGACY_KAFKA_PATH = "concepts/legacy-kafka.md";
const LEGACY_MISSING_SUMMARY_ID = "c0000024-0000-4000-8000-000000000002";
const LEGACY_MISSING_SUMMARY_PATH = "concepts/legacy-missing-summary.md";

const LEGACY_FREE_BODY = [
  "## 说明与思考",
  "旧库概念在 v3.0 M24 零迁移加载后，切换可选类型与清空类型均不得改动自由正文任意字节。",
  "",
  "| 检查项 | 预期口径 |",
  "| :--- | :--- |",
  "| 缺省 type | 未分类，旧库零报错 |",
  "| 推荐属性 | 仅预填提示，留空不拦 |",
  "",
  "```markdown",
  "## 要点",
  "- 围栏代码块里的假要点标题必须逐字节原样保留",
  "```",
  "",
  "自由正文哨兵标记：KEEP_M24_FREE_BODY_EXACT_BYTES_2026",
].join("\n");

function conceptTypeByKeyPath(key: string): string {
  return `${API_PATHS.ONTOLOGY_CONCEPT_TYPES}/${encodeURIComponent(key)}`;
}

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

function extractFreeBodyFromDisk(rawMarkdown: string): string {
  const marker = "## 说明与思考";
  const idx = rawMarkdown.indexOf(marker);
  expect(idx, "磁盘概念页必须包含自由正文标题 ## 说明与思考").toBeGreaterThan(-1);
  return rawMarkdown.slice(idx).trimEnd();
}

function extractFrontmatterFromDisk(rawMarkdown: string): string {
  const match = /^---\r?\n([\s\S]*?)\r?\n---/.exec(rawMarkdown);
  expect(match, "磁盘概念页必须包含合法 YAML frontmatter").not.toBeNull();
  return match?.[1] ?? "";
}

/**
 * 构造无 `concept_types` 键的旧版合法 `ontology/ontology.yaml`（验证零迁移向后兼容）。
 */
function buildLegacyOntologyYamlWithoutConceptTypes(): string {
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

function buildLegacyConceptMarkdown(options: {
  readonly id: string;
  readonly name: string;
  readonly summary: string;
  readonly keyPoints: readonly string[];
  readonly freeBody?: string;
}): string {
  const keyPointsBlock =
    options.keyPoints.length > 0
      ? ["## 要点", ...options.keyPoints.map((pt) => `- ${pt}`), ""].join("\n")
      : "";

  return [
    "---",
    `spec_version: "${SPEC_VERSION}"`,
    `id: "${options.id}"`,
    "domain_ids:",
    `  - "${DEFAULT_DOMAIN_ID}"`,
    `name: "${options.name}"`,
    "aliases: []",
    `summary: "${options.summary}"`,
    "tags:",
    '  - "旧库基线"',
    'certification: "certified"',
    "ontology_version: 1",
    "properties: {}",
    "evidence: []",
    "---",
    "",
    `# ${options.name}`,
    "",
    keyPointsBlock,
    options.freeBody ?? "## 说明与思考\n旧库概念默认正文。\n",
    "",
  ].join("\n");
}

async function waitForOverlaysSettled(page: Page): Promise<void> {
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
}

// =============================================================================
// 剧本 25（API 与磁盘真身闭环）：旧库零迁移、VAL-13、双区正文零损与清理清单闭环
// =============================================================================

test.describe("v3.0 M24 剧本 25（API & 真身）：旧库零迁移、可选概念类型与清理清单闭环", () => {
  test.describe.configure({ mode: "serial" });

  let vault: IsolatedVault;
  let server: IsolatedServerHandle;
  let api: ApiClient;

  const noteRelPaths = ["notes/m24-architecture.md", "notes/m24-observability.md"] as const;
  let noteSnapshots: Map<string, FileSnapshot> = new Map();

  let brokerConceptId = "";
  let partitionConceptId = "";
  let isolatedConceptId = "";
  let fragmentAConceptId = "";
  let fragmentBConceptId = "";
  let typedConceptId = "";
  let typedConceptNotePath = "";
  let untypedConceptId = "";

  test.beforeAll(async () => {
    vault = createIsolatedVault({ seedNotes: false, seedInitialConcept: false });

    // 1. 播种旧库：ontology.yaml 省略 concept_types，concepts/*.md 省略 type
    writeTextFile(
      vault.dir,
      "ontology/ontology.yaml",
      buildLegacyOntologyYamlWithoutConceptTypes(),
    );
    writeTextFile(
      vault.dir,
      LEGACY_KAFKA_PATH,
      buildLegacyConceptMarkdown({
        id: LEGACY_KAFKA_ID,
        name: "Apache Kafka",
        summary: "高吞吐分布式事件流与顺序日志消息系统。",
        keyPoints: ["顺序磁盘写入支撑高吞吐"],
        freeBody: LEGACY_FREE_BODY,
      }),
    );
    writeTextFile(
      vault.dir,
      LEGACY_MISSING_SUMMARY_PATH,
      buildLegacyConceptMarkdown({
        id: LEGACY_MISSING_SUMMARY_ID,
        name: "缺简介旧概念",
        summary: "",
        keyPoints: [],
        freeBody: "## 说明与思考\n待补齐简介的旧库概念。\n",
      }),
    );
    writeTextFile(
      vault.dir,
      "notes/m24-architecture.md",
      [
        "# 消息系统架构备忘",
        "",
        "线上链路使用 [[Apache Kafka]] 串联 [[消息代理]] 与 [[分区副本]]，支撑异步削峰。",
        "",
      ].join("\n"),
    );
    writeTextFile(
      vault.dir,
      "notes/m24-observability.md",
      [
        "# 监控体系记录",
        "",
        "核心服务指标由 [[Prometheus 监控]] 采集，并记录版本与访问地址元数据。",
        "",
      ].join("\n"),
    );

    noteSnapshots = snapshotVaultFiles(vault.dir, noteRelPaths);

    server = await startIsolatedServer({ vaultDir: vault.dir });
    api = new ApiClient(server.baseUrl, vault);

    const scanRes = await api.expectSuccess(
      "POST",
      API_PATHS.LIBRARY_SCAN,
      ScanLibraryResponseSchema,
      {},
    );
    expect(scanRes.scanned_docs).toBe(noteRelPaths.length);
    expect(scanRes.invalid_concepts).toEqual([]);
  });

  test.afterAll(async () => {
    await server?.stop();
    vault?.cleanup();
  });

  test("零迁移加载无 type 的旧库 0 报错，概念卡片保留 groups/counts/tags 且含 updated_at (AC-R1-11)", async () => {
    const typesBefore = await api.expectSuccess(
      "GET",
      API_PATHS.ONTOLOGY_CONCEPT_TYPES,
      ConceptTypesResponseSchema,
    );
    expect(typesBefore.items).toEqual([]);
    expect(typesBefore.ontology_version).toBeGreaterThanOrEqual(1);

    const list = await api.expectSuccess("GET", API_PATHS.CONCEPTS, ListConceptsResponseSchema);
    expect(list.counts.invalid).toBe(0);
    expect(list.counts.certified).toBeGreaterThanOrEqual(2);
    expect(list.groups.length).toBeGreaterThanOrEqual(1);
    expect(Array.isArray(list.tags)).toBe(true);

    const kafkaCard = list.items.find((item) => item.id === LEGACY_KAFKA_ID);
    expect(kafkaCard, "旧库概念 Apache Kafka 必须无报错加载").toBeDefined();
    expect(kafkaCard?.format_status).toBe("valid");
    expect(kafkaCard?.type).toBeUndefined();
    expect(typeof kafkaCard?.updated_at).toBe("string");
    expect((kafkaCard?.updated_at ?? "").length).toBeGreaterThan(0);

    const missingSummaryCard = list.items.find((item) => item.id === LEGACY_MISSING_SUMMARY_ID);
    expect(
      missingSummaryCard,
      "旧库缺简介概念必须合法加载而非 format_status=invalid",
    ).toBeDefined();
    expect(missingSummaryCard?.format_status).toBe("valid");
    expect(missingSummaryCard?.type).toBeUndefined();

    assertSnapshotsUnchanged(vault.dir, noteSnapshots, "旧库零迁移加载与只读查询后");
  });

  test("Owner 注册/更新/删除可选概念类型写盘 ontology.yaml 与审计链，重复 key 被 VAL-13 422 拦截", async () => {
    const auditBefore = await api.expectSuccess(
      "GET",
      API_PATHS.AUDIT_CHAIN_VERIFY,
      AuditChainVerifyResponseSchema,
    );

    // 1. 注册 tool 类型（含推荐属性键名 version / url）
    const created = await api.expectSuccess(
      "POST",
      API_PATHS.ONTOLOGY_CONCEPT_TYPES,
      ConceptTypesWriteResponseSchema,
      {
        key: "tool",
        label: "工具",
        description: "研发、可观测与基础设施工具",
        suggested_property_keys: ["version", "url"],
      },
      [200],
    );
    expect(created.items.some((t) => t.key === "tool" && t.label === "工具")).toBe(true);
    const toolDef = created.items.find((t) => t.key === "tool");
    expect(toolDef?.suggested_property_keys).toEqual(["version", "url"]);

    // 核验真身 ontology.yaml 已原子落盘
    const ontologyDisk = fs.readFileSync(path.join(vault.dir, "ontology/ontology.yaml"), "utf8");
    expect(ontologyDisk).toContain("concept_types:");
    expect(ontologyDisk).toContain("tool");
    expect(ontologyDisk).toContain("suggested_property_keys");

    // 2. 重复 key 注册 → 422 VAL-13
    const dupErr = await api.expectError(
      "POST",
      API_PATHS.ONTOLOGY_CONCEPT_TYPES,
      422,
      {
        key: "tool",
        label: "重复工具",
        suggested_property_keys: ["owner"],
      },
      "VALIDATION_ERROR",
    );
    expect(dupErr.error.details?.[0]?.rule).toBe("VAL-13");

    // 3. PUT 更新与临时类型 DELETE 闭环
    const updated = await api.expectSuccess(
      "PUT",
      conceptTypeByKeyPath("tool"),
      ConceptTypesWriteResponseSchema,
      {
        label: "工程工具",
        description: "更新后的工具类型描述",
        suggested_property_keys: ["version", "url", "license"],
      },
      [200],
    );
    expect(updated.items.find((t) => t.key === "tool")?.label).toBe("工程工具");

    // 恢复为剧本标准文案 label=工具, suggested_property_keys=[version, url]
    const restored = await api.expectSuccess(
      "PUT",
      conceptTypeByKeyPath("tool"),
      ConceptTypesWriteResponseSchema,
      {
        label: "工具",
        description: "研发、可观测与基础设施工具",
        suggested_property_keys: ["version", "url"],
      },
      [200],
    );
    expect(restored.items.find((t) => t.key === "tool")?.suggested_property_keys).toEqual([
      "version",
      "url",
    ]);

    await api.expectSuccess(
      "POST",
      API_PATHS.ONTOLOGY_CONCEPT_TYPES,
      ConceptTypesWriteResponseSchema,
      { key: "temp_type", label: "临时类型", suggested_property_keys: [] },
      [200],
    );
    const afterDelete = await api.expectSuccess(
      "DELETE",
      conceptTypeByKeyPath("temp_type"),
      ConceptTypesWriteResponseSchema,
      undefined,
      [200],
    );
    expect(afterDelete.items.some((t) => t.key === "temp_type")).toBe(false);

    // 4. 所有写操作经 Command 入哈希审计链
    const auditAfter = await api.expectSuccess(
      "GET",
      API_PATHS.AUDIT_CHAIN_VERIFY,
      AuditChainVerifyResponseSchema,
    );
    expect(auditAfter.valid).toBe(true);
    expect(auditAfter.total_entries).toBeGreaterThan(auditBefore.total_entries);
    assertSnapshotsUnchanged(vault.dir, noteSnapshots, "概念类型增删改后");
  });

  test("新建概念校验 VAL-13 未注册类型返 422，选用已注册类型且推荐属性留空可保存并写盘 frontmatter (AC-R2-11)", async () => {
    const conceptsBefore = await api.expectSuccess(
      "GET",
      API_PATHS.CONCEPTS,
      ListConceptsResponseSchema,
    );

    // 未注册类型 → 422 VAL-13，零副作用
    const invalidTypeErr = await api.expectError(
      "POST",
      API_PATHS.CONCEPTS,
      422,
      {
        name: "非法类型概念",
        type: "unregistered_kind",
        summary: "测试未注册类型拦截。",
        key_points: ["应被 VAL-13 拦截"],
      },
      "VALIDATION_ERROR",
    );
    expect(invalidTypeErr.error.details?.[0]?.rule).toBe("VAL-13");

    const conceptsAfterErr = await api.expectSuccess(
      "GET",
      API_PATHS.CONCEPTS,
      ListConceptsResponseSchema,
    );
    expect(conceptsAfterErr.counts.certified).toBe(conceptsBefore.counts.certified);

    // 选用已注册类型 tool，刻意留空 properties: {}（不填推荐键 version/url）→ 成功落盘
    const createdTyped = await api.expectSuccess(
      "POST",
      API_PATHS.CONCEPTS,
      ConceptWriteResponseSchema,
      {
        name: "Prometheus 监控",
        type: "tool",
        summary: "云原生时序指标采集与告警监控工具。",
        key_points: ["基于 Pull 模型拉取暴露端点"],
        properties: {},
        domain_ids: [DEFAULT_DOMAIN_ID],
      },
      [200, 201],
    );
    typedConceptId = createdTyped.concept.id;
    typedConceptNotePath = createdTyped.concept.note_path;
    expect(createdTyped.concept.type).toBe("tool");
    expect(createdTyped.concept.properties).toEqual({});

    // 核验磁盘 frontmatter 正确保存 type: tool
    const diskText = fs.readFileSync(path.join(vault.dir, typedConceptNotePath), "utf8");
    const frontmatter = extractFrontmatterFromDisk(diskText);
    expect(frontmatter).toMatch(/^type:\s*["']?tool["']?\s*$/m);

    // 省略 type 新建概念 → 卡片无 type 字段（等价未分类）
    const createdUntyped = await api.expectSuccess(
      "POST",
      API_PATHS.CONCEPTS,
      ConceptWriteResponseSchema,
      {
        name: "无类型对照概念",
        summary: "未设置可选类型的普通领域概念。",
        key_points: ["验证省略 type 等价未分类"],
        domain_ids: [DEFAULT_DOMAIN_ID],
      },
      [200, 201],
    );
    untypedConceptId = createdUntyped.concept.id;
    expect(createdUntyped.concept.type).toBeUndefined();

    const listAfter = await api.expectSuccess(
      "GET",
      API_PATHS.CONCEPTS,
      ListConceptsResponseSchema,
    );
    const typedCard = listAfter.items.find((c) => c.id === typedConceptId);
    const untypedCard = listAfter.items.find((c) => c.id === untypedConceptId);
    expect(typedCard?.type).toBe("tool");
    expect(typedCard?.properties_count).toBe(0);
    expect(typeof typedCard?.updated_at).toBe("string");
    expect(untypedCard?.type).toBeUndefined();

    assertSnapshotsUnchanged(vault.dir, noteSnapshots, "新建带类型与无类型概念后");
  });

  test("编辑旧库概念切换 type 与 null 归零未分类，双区自由正文逐字节零损 (AC-R1-11 / AC-R2-11)", async () => {
    const detailBefore = await api.expectSuccess(
      "GET",
      apiPathHelpers.conceptById(LEGACY_KAFKA_ID),
      ConceptDetailResponseSchema,
    );
    expect(detailBefore.concept.type).toBeUndefined();

    // 1. PATCH 指定 type: "tool"（推荐属性仍留空 properties: {}）
    const patchedToTool = await api.expectSuccess(
      "PATCH",
      apiPathHelpers.conceptById(LEGACY_KAFKA_ID),
      ConceptWriteResponseSchema,
      {
        name: detailBefore.concept.name,
        type: "tool",
        summary: detailBefore.concept.summary,
        key_points: detailBefore.concept.key_points,
        properties: {},
        expected_file_sha256: detailBefore.file_sha256,
      },
      [200],
    );
    expect(patchedToTool.concept.type).toBe("tool");

    const diskAfterTool = fs.readFileSync(path.join(vault.dir, LEGACY_KAFKA_PATH), "utf8");
    expect(extractFrontmatterFromDisk(diskAfterTool)).toMatch(/^type:\s*["']?tool["']?\s*$/m);
    expect(extractFreeBodyFromDisk(diskAfterTool)).toBe(LEGACY_FREE_BODY);

    // 2. PATCH 传 type: null 解除分类
    const patchedToNull = await api.expectSuccess(
      "PATCH",
      apiPathHelpers.conceptById(LEGACY_KAFKA_ID),
      ConceptWriteResponseSchema,
      {
        name: patchedToTool.concept.name,
        type: null,
        summary: patchedToTool.concept.summary,
        key_points: patchedToTool.concept.key_points,
        properties: {},
        expected_file_sha256: patchedToTool.file_sha256,
      },
      [200],
    );
    expect(patchedToNull.concept.type).toBeUndefined();

    const diskAfterNull = fs.readFileSync(path.join(vault.dir, LEGACY_KAFKA_PATH), "utf8");
    expect(extractFrontmatterFromDisk(diskAfterNull)).not.toMatch(/^type\s*:/m);
    expect(extractFreeBodyFromDisk(diskAfterNull)).toBe(LEGACY_FREE_BODY);

    assertSnapshotsUnchanged(vault.dir, noteSnapshots, "编辑旧库概念切换类型后");
  });

  test("治理清理清单检出缺简介/孤立点/碎片子图且 size=1 与 size>=2 严格互斥，修复后对应条目消退 (AC-R2-12)", async () => {
    const createNode = async (name: string, summary: string) => {
      const res = await api.expectSuccess(
        "POST",
        API_PATHS.CONCEPTS,
        ConceptWriteResponseSchema,
        {
          name,
          summary,
          key_points: [`${name}核心说明`],
          domain_ids: [DEFAULT_DOMAIN_ID],
        },
        [200, 201],
      );
      return res.concept.id;
    };

    // 构造主连通分量（size = 3）：Apache Kafka -- 消息代理 -- 分区副本
    brokerConceptId = await createNode("消息代理", "负责接收、持久化与分发消息的中间节点。");
    partitionConceptId = await createNode("分区副本", "保障高可用与容错的分区多副本复制机制。");
    await api.expectSuccess("POST", API_PATHS.RELATIONS, CreateRelationResponseSchema, {
      source_id: LEGACY_KAFKA_ID,
      target_id: brokerConceptId,
      relation_type: "RELATED_TO",
      rationale: "Kafka 集群由多个消息代理组成",
    });
    await api.expectSuccess("POST", API_PATHS.RELATIONS, CreateRelationResponseSchema, {
      source_id: brokerConceptId,
      target_id: partitionConceptId,
      relation_type: "RELATED_TO",
      rationale: "消息代理承载各分区的副本状态",
    });

    // 构造 2 节点孤立连通子图（size = 2 < 3）：碎片节点甲 -- 碎片节点乙
    fragmentAConceptId = await createNode("碎片节点甲", "独立子图中的节点甲。");
    fragmentBConceptId = await createNode("碎片节点乙", "独立子图中的节点乙。");
    await api.expectSuccess("POST", API_PATHS.RELATIONS, CreateRelationResponseSchema, {
      source_id: fragmentAConceptId,
      target_id: fragmentBConceptId,
      relation_type: "RELATED_TO",
      rationale: "碎片子图内部互联关系",
    });

    // 构造孤立概念（size = 1，度 = 0）
    isolatedConceptId = await createNode("孤立待连概念", "尚未与任何其他概念建立关系的概念。");

    // 只读扫描清理清单
    const cleanupBefore = await api.expectSuccess(
      "GET",
      API_PATHS.ASSIST_CLEANUP,
      CleanupListResponseSchema,
    );
    expect(cleanupBefore.total).toBe(cleanupBefore.items.length);

    expect(
      cleanupBefore.items.some(
        (item) => item.kind === "missing_summary" && item.concept_id === LEGACY_MISSING_SUMMARY_ID,
      ),
      "清理清单必须检出缺简介概念",
    ).toBe(true);
    expect(
      cleanupBefore.items.some(
        (item) => item.kind === "isolated_node" && item.concept_id === isolatedConceptId,
      ),
      "清理清单必须检出零关系孤立点",
    ).toBe(true);
    expect(
      cleanupBefore.items.some(
        (item) =>
          item.kind === "isolated_subgraph" &&
          (item.concept_id === fragmentAConceptId || item.concept_id === fragmentBConceptId),
      ),
      "清理清单必须检出 2 节点孤立连通子图",
    ).toBe(true);
    expect(
      cleanupBefore.items.some((item) => item.kind === "missing_evidence"),
      "无证据概念应计入缺证据清理项",
    ).toBe(true);

    // AC-R2-12 互斥口径：size=1 孤立点与 size>=2 碎片子图零重叠
    const isolatedNodeIds = new Set(
      cleanupBefore.items
        .filter((item) => item.kind === "isolated_node")
        .map((item) => item.concept_id),
    );
    const subgraphIds = new Set(
      cleanupBefore.items
        .filter((item) => item.kind === "isolated_subgraph")
        .map((item) => item.concept_id),
    );
    for (const id of isolatedNodeIds) {
      expect(subgraphIds.has(id), `概念 ${id} 不得同时出现在孤立点与碎片子图`).toBe(false);
    }
    expect(isolatedNodeIds.has(fragmentAConceptId)).toBe(false);
    expect(isolatedNodeIds.has(fragmentBConceptId)).toBe(false);

    // 直达修复 1：补齐缺简介概念的 summary
    const missingDetail = await api.expectSuccess(
      "GET",
      apiPathHelpers.conceptById(LEGACY_MISSING_SUMMARY_ID),
      ConceptDetailResponseSchema,
    );
    await api.expectSuccess(
      "PATCH",
      apiPathHelpers.conceptById(LEGACY_MISSING_SUMMARY_ID),
      ConceptWriteResponseSchema,
      {
        name: missingDetail.concept.name,
        summary: "已通过治理清理清单直达补齐的清晰概念简介。",
        key_points: ["补齐后应从缺简介清理项消退"],
        expected_file_sha256: missingDetail.file_sha256,
      },
      [200],
    );

    // 直达修复 2：为孤立概念建立 1 条已确认关系连入主连通分量
    await api.expectSuccess("POST", API_PATHS.RELATIONS, CreateRelationResponseSchema, {
      source_id: isolatedConceptId,
      target_id: LEGACY_KAFKA_ID,
      relation_type: "RELATED_TO",
      rationale: "清理孤立点并挂入消息系统主簇",
    });

    // 刷新清理清单：已修复的缺简介与孤立点必须消退，未修复的碎片子图仍在
    const cleanupAfter = await api.expectSuccess(
      "GET",
      API_PATHS.ASSIST_CLEANUP,
      CleanupListResponseSchema,
    );
    expect(
      cleanupAfter.items.some(
        (item) => item.kind === "missing_summary" && item.concept_id === LEGACY_MISSING_SUMMARY_ID,
      ),
      "补齐简介后对应缺简介项必须消退",
    ).toBe(false);
    expect(
      cleanupAfter.items.some(
        (item) => item.kind === "isolated_node" && item.concept_id === isolatedConceptId,
      ),
      "建边连入主簇后对应孤立点项必须消退",
    ).toBe(false);
    expect(
      cleanupAfter.items.some(
        (item) =>
          item.kind === "isolated_subgraph" &&
          (item.concept_id === fragmentAConceptId || item.concept_id === fragmentBConceptId),
      ),
      "未修复的 2 节点碎片子图仍应保留在清理清单中",
    ).toBe(true);

    const audit = await api.expectSuccess(
      "GET",
      API_PATHS.AUDIT_CHAIN_VERIFY,
      AuditChainVerifyResponseSchema,
    );
    expect(audit.valid).toBe(true);
    assertSnapshotsUnchanged(vault.dir, noteSnapshots, "清理清单扫描与修复闭环后");
  });
});

// =============================================================================
// 剧本 25 权限回归（required 认证模式）：concept_types[] C 档仅 Owner 可写（非 Owner 403）
// =============================================================================

test.describe("v3.0 M24 剧本 25（权限门）：concept_types[] 仅 Owner 可写，非 Owner 返 403 且零改盘", () => {
  test("Contributor 与 Domain Steward 读 concept-types 放行，写 POST/PUT/DELETE 一律返 403", async () => {
    const bootstrapToken = "e2e-m24-owner-only-types-bootstrap";
    const vault = createIsolatedVault({ seedNotes: false, seedInitialConcept: false });
    writeTextFile(
      vault.dir,
      "ontology/ontology.yaml",
      buildLegacyOntologyYamlWithoutConceptTypes(),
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
          "emp-contrib,E241,Contrib,,研发组,工程师,contrib@example.com,13800138241,active",
          "emp-steward,E242,Steward,,架构组,域维护者,steward@example.com,13800138242,active",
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
        { name: "类型权限验证域", color: "teal" },
        [200, 201],
      );
      await ownerApi.expectSuccess(
        "PUT",
        apiPathHelpers.domainStewards(domainCreated.domain.id),
        PutDomainStewardsResponseSchema,
        { steward_user_ids: [stewardUserId] },
      );

      // Owner 注册一个类型后快照 ontology.yaml
      await ownerApi.expectSuccess(
        "POST",
        API_PATHS.ONTOLOGY_CONCEPT_TYPES,
        ConceptTypesWriteResponseSchema,
        {
          key: "tool",
          label: "工具",
          suggested_property_keys: ["version"],
        },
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
          API_PATHS.ONTOLOGY_CONCEPT_TYPES,
          ConceptTypesResponseSchema,
        );
        expect(
          list.items.some((t) => t.key === "tool"),
          `${roleName} 应可读类型列表`,
        ).toBe(true);

        // POST / PUT / DELETE 一律返 403 ROLE_FORBIDDEN
        await client.expectError(
          "POST",
          API_PATHS.ONTOLOGY_CONCEPT_TYPES,
          403,
          { key: "metric", label: "指标", suggested_property_keys: [] },
          "ROLE_FORBIDDEN",
        );
        await client.expectError(
          "PUT",
          conceptTypeByKeyPath("tool"),
          403,
          { label: "越权改名", suggested_property_keys: [] },
          "ROLE_FORBIDDEN",
        );
        await client.expectError(
          "DELETE",
          conceptTypeByKeyPath("tool"),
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

// =============================================================================
// 剧本 25 真浏览器全栈闭环（含 M24_CAPTURE_SCREENSHOTS=1 浅/深双主题实拍）
// =============================================================================

test.describe("v3.0 M24 剧本 25（真浏览器）：表格汇总、类型管理、属性预填提示与治理清理直达修复", () => {
  let stack: IsolatedFullStackHandle | undefined;

  test.afterEach(async () => {
    await stack?.stop();
    stack = undefined;
  });

  test("真浏览器核验表格汇总筛选、概念类型管理、新建属性预填提示与清理清单直达修复闭环", async ({
    page,
  }) => {
    stack = await startIsolatedFullStack({
      seedNotes: false,
      seedInitialConcept: false,
      prepareVault: (vaultDir) => {
        writeTextFile(
          vaultDir,
          "ontology/ontology.yaml",
          buildLegacyOntologyYamlWithoutConceptTypes(),
        );
        writeTextFile(
          vaultDir,
          LEGACY_MISSING_SUMMARY_PATH,
          buildLegacyConceptMarkdown({
            id: LEGACY_MISSING_SUMMARY_ID,
            name: "缺简介旧概念",
            summary: "",
            keyPoints: [],
            freeBody: "## 说明与思考\n待在清理清单直达补全简介的旧概念。\n",
          }),
        );
        writeTextFile(
          vaultDir,
          "notes/m24-ui-seed.md",
          [
            "# 可观测与消息架构笔记",
            "",
            "平台以 [[Apache Kafka]] 承载事件流，配合 [[消息代理]] 与 [[分区副本]]，由 [[Grafana 看板]] 做告警可视化。",
            "",
          ].join("\n"),
        );
      },
    });

    const api = new ApiClient(stack.apiBaseUrl, stack.vault);
    const noteSnapshots = snapshotVaultFiles(stack.vault.dir, ["notes/m24-ui-seed.md"]);

    await api.expectSuccess("POST", API_PATHS.LIBRARY_SCAN, ScanLibraryResponseSchema, {});

    // 获取已入库文档 ID 与内容哈希，为 Apache Kafka 挂载真实来源证据（核验表格证据数列）
    const docsTree = await api.expectSuccess(
      "GET",
      API_PATHS.DOCUMENTS_TREE,
      DocumentsTreeResponseSchema,
    );
    const seedDoc = docsTree.items.find((d) => d.relative_path === "notes/m24-ui-seed.md");
    expect(seedDoc, "扫盘后应注册 notes/m24-ui-seed.md").toBeDefined();
    if (!seedDoc) throw new Error("missing seed document");

    // 注册概念类型 tool（工具，推荐属性键名 version / url）
    await api.expectSuccess(
      "POST",
      API_PATHS.ONTOLOGY_CONCEPT_TYPES,
      ConceptTypesWriteResponseSchema,
      {
        key: "tool",
        label: "工具",
        description: "研发与监控工程工具",
        suggested_property_keys: ["version", "url"],
      },
      [200],
    );

    // 新建独立知识域，验证表格视图可按域与类型联合筛选
    const toolDomainRes = await api.expectSuccess(
      "POST",
      API_PATHS.DOMAINS,
      DomainWriteResponseSchema,
      {
        name: "工具域",
        description: "M24 表格按域筛选验证域",
        color: "teal",
      },
      [200, 201],
    );
    const toolDomainId = toolDomainRes.domain.id;

    // 构造概念：
    // - 主连通分量（size = 3）：Apache Kafka (type=tool, 1 关系, 1 证据, 工具域) -- 消息代理 -- 分区副本
    // - 2 节点碎片子图（size = 2）：碎片甲 -- 碎片乙
    // - 1 节点孤立点（size = 1）：孤立待修概念
    const kafkaCreated = await api.expectSuccess(
      "POST",
      API_PATHS.CONCEPTS,
      ConceptWriteResponseSchema,
      {
        name: "Apache Kafka",
        type: "tool",
        summary: "高吞吐分布式事件流与顺序日志消息系统。",
        key_points: ["顺序日志写入与分区消费组"],
        domain_ids: [toolDomainId],
        evidence: [
          {
            document_id: seedDoc.id,
            relative_path: seedDoc.relative_path,
            content_hash: seedDoc.content_hash,
            locator: "line:3",
            excerpt: "平台以 [[Apache Kafka]] 承载事件流",
          },
        ],
      },
      [200, 201],
    );
    const kafkaId = kafkaCreated.concept.id;

    const createUntyped = async (name: string, summary: string) => {
      const res = await api.expectSuccess(
        "POST",
        API_PATHS.CONCEPTS,
        ConceptWriteResponseSchema,
        {
          name,
          summary,
          key_points: [`${name}要点`],
          domain_ids: [DEFAULT_DOMAIN_ID],
        },
        [200, 201],
      );
      return res.concept.id;
    };

    const brokerId = await createUntyped("消息代理", "负责消息持久化与分发的集群节点。");
    const partitionId = await createUntyped("分区副本", "跨节点复制分区数据的容错机制。");
    const isolatedId = await createUntyped("孤立待修概念", "尚未与其他概念建立关系的孤立节点。");
    const fragAId = await createUntyped("碎片甲", "2 节点碎片子图成员甲。");
    const fragBId = await createUntyped("碎片乙", "2 节点碎片子图成员乙。");

    await api.expectSuccess("POST", API_PATHS.RELATIONS, CreateRelationResponseSchema, {
      source_id: kafkaId,
      target_id: brokerId,
      relation_type: "RELATED_TO",
      rationale: "Kafka 集群由多个消息代理组成",
    });
    await api.expectSuccess("POST", API_PATHS.RELATIONS, CreateRelationResponseSchema, {
      source_id: brokerId,
      target_id: partitionId,
      relation_type: "RELATED_TO",
      rationale: "消息代理管理分区副本",
    });
    await api.expectSuccess("POST", API_PATHS.RELATIONS, CreateRelationResponseSchema, {
      source_id: fragAId,
      target_id: fragBId,
      relation_type: "RELATED_TO",
      rationale: "碎片子图内部边",
    });

    // 进入概念库主视图
    await page.goto(`${stack.webBaseUrl}/#/glossary`, { waitUntil: "networkidle" });
    await navigateToView(page, "概念库");
    await expect(page.getByTestId("concepts-overview")).toBeVisible();

    // -------------------------------------------------------------------------
    // 1. 新建概念选用已注册类型：核验推荐属性键名预填提示且留空可保存（AC-R2-11）
    // -------------------------------------------------------------------------
    await page.getByTestId("btn-create-concept").click();
    const createModal = page.getByTestId("create-concept-dialog");
    await expect(createModal).toBeVisible();

    await createModal.getByTestId("create-concept-name-input").fill("Grafana 看板");
    await createModal
      .getByTestId("create-concept-summary-input")
      .fill("用于指标可视化与告警展示的监控工具。");

    // 选择可选概念类型「工具」
    const typeSelectInModal = createModal.getByTestId("create-concept-type-select");
    await expect(typeSelectInModal).toBeVisible();
    await typeSelectInModal.click();
    const toolOption = page
      .locator(".ant-select-dropdown:visible .ant-select-item-option")
      .filter({ hasText: "工具" })
      .first();
    await expect(toolOption).toBeVisible();
    await toolOption.click();

    // 验证推荐属性键名（version / url）出现在表单预填提示中，留空不填直接保存
    const propSuggestions = createModal.getByTestId("create-property-suggestions");
    await expect(propSuggestions).toBeVisible();
    await expect(propSuggestions).toContainText("version");
    await expect(propSuggestions).toContainText("url");

    await createModal.getByTestId("btn-submit-create-concept").click();
    await expect(createModal).toBeHidden({ timeout: 10_000 });

    // 创建后可能跳详情页，回到概念库列表
    await navigateToView(page, "概念库");
    await expect(page.getByTestId("concepts-overview")).toBeVisible();

    // -------------------------------------------------------------------------
    // 2. 切换概念库只读「表格」汇总视图（Segmented 控件）
    // -------------------------------------------------------------------------
    const tableSegment = page
      .getByTestId("concept-view-switch")
      .locator(".ant-segmented-item")
      .filter({ hasText: "表格" })
      .first();
    await expect(tableSegment).toBeVisible();
    await tableSegment.click();

    const tableView = page.getByTestId("concept-table-view");
    await expect(tableView).toBeVisible();
    const tableContainer = tableView.locator(".ant-table").first();
    await expect(tableContainer).toBeVisible();
    await expect(tableContainer.locator("thead")).toContainText("类型");
    await expect(tableContainer.locator("thead")).toContainText("关系数");
    await expect(tableContainer.locator("thead")).toContainText("证据数");

    // 核验表格行显示「工具」与「未分类」，以及 Apache Kafka 的关系数（1）与证据数（1）
    const kafkaRow = tableContainer.locator("tbody tr").filter({ hasText: "Apache Kafka" }).first();
    await expect(kafkaRow).toBeVisible();
    await expect(kafkaRow).toContainText("工具");
    await expect(kafkaRow).toContainText("工具域");

    const headerTexts = await tableContainer.locator("thead th").allInnerTexts();
    const relColIdx = headerTexts.findIndex((h) => h.includes("关系数"));
    const evColIdx = headerTexts.findIndex((h) => h.includes("证据数"));
    expect(relColIdx, "表格应含关系数列").toBeGreaterThan(-1);
    expect(evColIdx, "表格应含证据数列").toBeGreaterThan(-1);
    await expect(kafkaRow.locator("td").nth(relColIdx)).toHaveText(/^\s*1\s*$/);
    await expect(kafkaRow.locator("td").nth(evColIdx)).toHaveText(/^\s*1\s*$/);

    // v3.5 M32（验 4）：表格「关系数 / 证据数 / 更新时间」3 列为前端本地排序（不新增列表级排序）。
    // 点「关系数」表头：升序后关系数最少的行排首，再点降序后「消息代理」（2 条关系）排首，三击取消恢复原序
    const sortableHeaders = tableContainer.locator("thead th").filter({
      has: page.locator(".ant-table-column-sorter"),
    });
    await expect(sortableHeaders).toHaveText(["关系数", "证据数", "更新时间"]);
    const relationsHeader = tableContainer.locator("thead th").filter({ hasText: "关系数" });
    // scroll.x 开启固定表头时，表体首行是 AntD 的隐形列宽测量行，须排除
    const bodyRows = tableContainer.locator("tbody tr:not(.ant-table-measure-row)");
    const firstRowText = () => bodyRows.first().innerText();
    const firstRowBefore = await firstRowText();
    const firstRowRelations = () => bodyRows.first().locator("td").nth(relColIdx).innerText();
    await relationsHeader.click();
    await expect.poll(firstRowRelations).toMatch(/^\s*0\s*$/);
    await relationsHeader.click();
    await expect.poll(firstRowRelations).toMatch(/^\s*2\s*$/);
    await expect(bodyRows.first()).toContainText("消息代理");
    await relationsHeader.click();
    await expect.poll(firstRowText).toBe(firstRowBefore);

    // 「证据数」同为前端本地排序：以「Apache Kafka」（唯一 1 条证据）为锚，升序首行 0、降序首行 1，三击取消恢复原序
    const evidenceHeader = tableContainer.locator("thead th").filter({ hasText: "证据数" });
    const firstRowEvidence = () => bodyRows.first().locator("td").nth(evColIdx).innerText();
    await evidenceHeader.click();
    await expect.poll(firstRowEvidence).toMatch(/^\s*0\s*$/);
    await evidenceHeader.click();
    await expect.poll(firstRowEvidence).toMatch(/^\s*1\s*$/);
    await expect(bodyRows.first()).toContainText("Apache Kafka");
    await evidenceHeader.click();
    await expect.poll(firstRowText).toBe(firstRowBefore);

    // 「更新时间」：降序后首行为列表接口里 updated_at 最新者（并列时保持原序），三击取消恢复原序
    const listNow = await api.expectSuccess("GET", API_PATHS.CONCEPTS, ListConceptsResponseSchema);
    const updatedAtById = new Map(
      listNow.items.map((item) => [
        item.id,
        item.updated_at ? Date.parse(item.updated_at) : Number.NEGATIVE_INFINITY,
      ]),
    );
    const rowIds = () =>
      bodyRows.evaluateAll((rows) => rows.map((row) => row.getAttribute("data-concept-id") ?? ""));
    const newestId = (await rowIds()).reduce((best, id) =>
      (updatedAtById.get(id) ?? Number.NEGATIVE_INFINITY) >
      (updatedAtById.get(best) ?? Number.NEGATIVE_INFINITY)
        ? id
        : best,
    );
    const updatedHeader = tableContainer.locator("thead th").filter({ hasText: "更新时间" });
    await updatedHeader.click();
    await expect(updatedHeader).toHaveAttribute("aria-sort", "ascending");
    await updatedHeader.click();
    await expect(updatedHeader).toHaveAttribute("aria-sort", "descending");
    await expect(bodyRows.first()).toHaveAttribute("data-concept-id", newestId);
    await updatedHeader.click();
    await expect(updatedHeader).not.toHaveAttribute("aria-sort");
    await expect.poll(firstRowText).toBe(firstRowBefore);

    const brokerRow = tableContainer.locator("tbody tr").filter({ hasText: "消息代理" }).first();
    await expect(brokerRow).toBeVisible();
    await expect(brokerRow).toContainText("未分类");

    // -------------------------------------------------------------------------
    // 3. 按需浅/深双主题实拍（M24_CAPTURE_SCREENSHOTS=1）+ 类型抽屉与清理抽屉核验
    // -------------------------------------------------------------------------
    const captureDir =
      process.env.M24_CAPTURE_SCREENSHOTS === "1"
        ? path.resolve(process.cwd(), "docs/reviews/v3.0-m24-concept-types-preview")
        : null;
    if (captureDir) {
      fs.mkdirSync(captureDir, { recursive: true });
    }

    // v3.5 M32（ADR-110 ①）：概念类型入口下沉至左侧二级栏底部（testid 不变）；
    // 清理清单收进工具条「治理 ▾」下拉，须经菜单打开
    const openTypesDrawerButton = page.getByTestId("btn-open-concept-types-drawer");

    const verifyDrawersAndCapture = async (themeLabel: "light" | "dark") => {
      // 表格汇总视图实拍
      if (captureDir) {
        await waitForOverlaysSettled(page);
        await page.screenshot({
          path: path.join(captureDir, `m24-table-${themeLabel}.png`),
          animations: "disabled",
        });
      }

      // 概念类型管理抽屉
      await expect(openTypesDrawerButton).toBeVisible();
      await openTypesDrawerButton.click();
      const typesDrawer = page.getByTestId("concept-types-drawer");
      await expect(typesDrawer).toBeVisible();
      await expect(typesDrawer).toContainText("工具");
      await expect(typesDrawer).toContainText("tool");
      if (captureDir) {
        // 实拍前硬断言抽屉处于打开态并等稳定帧（防止截图抢在渲染帧前）
        await expect(page.locator(".ant-drawer-open")).toHaveCount(1);
        await page.waitForTimeout(300);
        await waitForOverlaysSettled(page);
        await page.screenshot({
          path: path.join(captureDir, `m24-types-drawer-${themeLabel}.png`),
          animations: "disabled",
        });
      }
      await page.locator(".ant-drawer-close:visible").last().click();
      await expect(typesDrawer).toBeHidden();

      // 治理清理清单抽屉（在修复前核验三类条目齐全并按需实拍）
      await openGovernanceMenuItem(page, "btn-open-cleanup-drawer");
      const cleanupDrawer = page.getByTestId("cleanup-list-drawer");
      await expect(cleanupDrawer).toBeVisible();
      await expect(cleanupDrawer.getByTestId("cleanup-section-missing_summary")).toContainText(
        "缺简介旧概念",
      );
      await expect(cleanupDrawer.getByTestId("cleanup-section-isolated_node")).toContainText(
        "孤立待修概念",
      );
      await expect(cleanupDrawer.getByTestId("cleanup-section-isolated_subgraph")).toBeVisible();
      if (captureDir) {
        await waitForOverlaysSettled(page);
        await page.screenshot({
          path: path.join(captureDir, `m24-cleanup-drawer-${themeLabel}.png`),
          animations: "disabled",
        });
      }
      await page.locator(".ant-drawer-close:visible").last().click();
      await expect(cleanupDrawer).toBeHidden();
    };

    await verifyDrawersAndCapture("light");

    // 切换深色主题核验抽屉与表格（按需 M24_CAPTURE_SCREENSHOTS=1 落盘深色实拍）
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
    await verifyDrawersAndCapture("dark");

    // -------------------------------------------------------------------------
    // 4. 表格按知识域筛选（工具域）+ 按类型筛选（工具）→ 仅留匹配子集；点击行直达概念详情
    // -------------------------------------------------------------------------
    const domainSidebar = page.getByTestId("glossary-domain-sidebar");
    await domainSidebar
      .getByTestId("glossary-domain-item")
      .filter({ hasText: "工具域" })
      .first()
      .click();
    const domainTableSegment = page
      .getByTestId("concept-view-switch")
      .locator(".ant-segmented-item")
      .filter({ hasText: "表格" })
      .first();
    await expect(domainTableSegment).toBeVisible();
    await domainTableSegment.click();
    const domainTable = page.getByTestId("concept-table-view").locator(".ant-table").first();
    await expect(domainTable.locator("tbody")).toContainText("Apache Kafka");
    await expect(domainTable.locator("tbody")).not.toContainText("消息代理");

    // 返回「全部概念」并切换表格，按类型筛选「工具」
    await domainSidebar.getByTestId("glossary-tree-all").click();
    await expect(tableSegment).toBeVisible();
    await tableSegment.click();

    const typeFilterSelect = page.getByTestId("concept-table-type-filter");
    await expect(typeFilterSelect).toBeVisible();
    await typeFilterSelect.click();
    const filterToolOption = page
      .locator(".ant-select-dropdown:visible .ant-select-item-option")
      .filter({ hasText: "工具" })
      .first();
    await expect(filterToolOption).toBeVisible();
    await filterToolOption.click();

    await expect(tableContainer.locator("tbody")).toContainText("Apache Kafka");
    await expect(tableContainer.locator("tbody")).toContainText("Grafana 看板");
    await expect(tableContainer.locator("tbody")).not.toContainText("消息代理");

    // 点击 Apache Kafka 表格行 → 打开概念详情页
    await tableContainer.locator("tbody tr").filter({ hasText: "Apache Kafka" }).first().click();
    await expect(page.getByText("高吞吐分布式事件流与顺序日志消息系统")).toBeVisible({
      timeout: 10_000,
    });

    // -------------------------------------------------------------------------
    // 5. 治理清理清单「去处理」直达修复 1 个缺简介概念 + 1 个孤立概念，刷新验证消退
    // -------------------------------------------------------------------------
    await navigateToView(page, "概念库");
    await openGovernanceMenuItem(page, "btn-open-cleanup-drawer");

    const cleanupDrawer = page.getByTestId("cleanup-list-drawer");
    await expect(cleanupDrawer).toBeVisible();

    const fixMissingBtn = cleanupDrawer.getByTestId(
      `btn-cleanup-fix-missing_summary-${LEGACY_MISSING_SUMMARY_ID}`,
    );
    await expect(fixMissingBtn).toBeVisible();
    await fixMissingBtn.click();
    await expect(cleanupDrawer).toBeHidden();

    // 断言已跳转至缺简介旧概念详情页
    await expect(page.getByText("缺简介旧概念").first()).toBeVisible({ timeout: 10_000 });

    // 执行修复：补齐缺简介旧概念的 summary + 为孤立待修概念建立关系
    const missingDetail = await api.expectSuccess(
      "GET",
      apiPathHelpers.conceptById(LEGACY_MISSING_SUMMARY_ID),
      ConceptDetailResponseSchema,
    );
    await api.expectSuccess(
      "PATCH",
      apiPathHelpers.conceptById(LEGACY_MISSING_SUMMARY_ID),
      ConceptWriteResponseSchema,
      {
        name: missingDetail.concept.name,
        summary: "经清理清单直达入口补齐后的正式简介。",
        key_points: ["补齐简介完成治理闭环"],
        expected_file_sha256: missingDetail.file_sha256,
      },
      [200],
    );
    await api.expectSuccess("POST", API_PATHS.RELATIONS, CreateRelationResponseSchema, {
      source_id: isolatedId,
      target_id: kafkaId,
      relation_type: "RELATED_TO",
      rationale: "经清理清单修复孤立点并连入主簇",
    });

    // 返回概念库并重开清理清单抽屉 + 点击重新扫描：核验已修复的两项消退
    await navigateToView(page, "概念库");
    await openGovernanceMenuItem(page, "btn-open-cleanup-drawer");
    await expect(cleanupDrawer).toBeVisible();

    await page.getByTestId("btn-refresh-cleanup").click();

    await expect(
      cleanupDrawer.locator(
        `[data-cleanup-kind="missing_summary"][data-concept-id="${LEGACY_MISSING_SUMMARY_ID}"]`,
      ),
    ).toHaveCount(0);
    await expect(
      cleanupDrawer.locator(`[data-cleanup-kind="isolated_node"][data-concept-id="${isolatedId}"]`),
    ).toHaveCount(0);
    await expect(cleanupDrawer.getByTestId("cleanup-section-isolated_subgraph")).toBeVisible();

    assertSnapshotsUnchanged(stack.vault.dir, noteSnapshots, "真浏览器剧本 25 全流程结束后");
  });
});
