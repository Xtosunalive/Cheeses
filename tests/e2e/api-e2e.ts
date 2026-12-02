import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  API_PATHS,
  AcknowledgeDocumentResponseSchema,
  type ApiErrorEnvelope,
  ApiErrorEnvelopeSchema,
  ConceptDetailResponseSchema,
  ConceptWriteResponseSchema,
  CreateRelationResponseSchema,
  DeleteRelationResponseSchema,
  DocumentDetailResponseSchema,
  GraphResponseSchema,
  ListConceptsResponseSchema,
  ListDocumentsResponseSchema,
  MAX_SOURCE_FILE_BYTES,
  PendingConceptDetailResponseSchema,
  RebuildIndexResponseSchema,
  RegisterDocumentResponseSchema,
  RejectConceptResponseSchema,
  ScanLibraryResponseSchema,
  SystemStatusResponseSchema,
  apiPathHelpers,
  conceptFingerprint,
} from "../../packages/shared/src/index.js";
import {
  INITIAL_KAFKA_CONCEPT_ID,
  INITIAL_KAFKA_FREE_BODY,
  INITIAL_KAFKA_NOTE_PATH,
  type IsolatedServerHandle,
  type IsolatedVault,
  SAMPLE_NOTES,
  assertNoPathLeakage,
  createIsolatedVault,
  runServerExpectExit,
  sha256File,
  snapshotFiles,
  startIsolatedServer,
  writeTextFile,
} from "./fixtures.js";

interface SafeParseSchema<T> {
  safeParse(
    input: unknown,
  ):
    | { readonly success: true; readonly data: T }
    | { readonly success: false; readonly error: { readonly message: string } };
}

interface HttpJsonResult {
  readonly status: number;
  readonly rawText: string;
  readonly json: unknown;
}

class ApiClient {
  constructor(
    private readonly baseUrl: string,
    private readonly vault: Pick<IsolatedVault, "dir" | "realDir">,
  ) {}

  async request(
    method: "GET" | "POST" | "PATCH" | "DELETE",
    routePath: string,
    body?: unknown,
  ): Promise<HttpJsonResult> {
    const headers: Record<string, string> = {};
    let serializedBody: string | undefined;
    if (body !== undefined) {
      headers["content-type"] = "application/json";
      serializedBody = JSON.stringify(body);
    }

    const res = await fetch(`${this.baseUrl}${routePath}`, {
      method,
      headers,
      body: serializedBody,
      signal: AbortSignal.timeout(15_000),
    });

    const rawText = await res.text();
    assertNoPathLeakage(rawText, this.vault, `${method} ${routePath} (HTTP ${res.status})`);

    let parsed: unknown;
    try {
      parsed = rawText.length > 0 ? JSON.parse(rawText) : null;
    } catch (err) {
      throw new Error(
        `${method} ${routePath} (HTTP ${res.status}) 返回了非 JSON 响应: ${rawText.slice(0, 300)}`,
        { cause: err },
      );
    }

    return { status: res.status, rawText, json: parsed };
  }

  async expectSuccess<T>(
    method: "GET" | "POST" | "PATCH" | "DELETE",
    routePath: string,
    schema: SafeParseSchema<T>,
    body?: unknown,
    allowedStatuses: readonly number[] = [200, 201],
  ): Promise<T> {
    const res = await this.request(method, routePath, body);
    assert.ok(
      allowedStatuses.includes(res.status),
      `预期 ${method} ${routePath} 返回 ${allowedStatuses.join("/")}，实际 HTTP ${res.status}: ${res.rawText}`,
    );
    const parsed = schema.safeParse(res.json);
    assert.ok(
      parsed.success,
      `${method} ${routePath} 响应体不符合 Zod 契约: ${parsed.success ? "" : parsed.error.message}\n原始响应: ${res.rawText}`,
    );
    return parsed.data;
  }

  async expectError(
    method: "GET" | "POST" | "PATCH" | "DELETE",
    routePath: string,
    expectedStatus: number,
    body?: unknown,
    expectedCode?: string,
  ): Promise<ApiErrorEnvelope> {
    const res = await this.request(method, routePath, body);
    assert.equal(
      res.status,
      expectedStatus,
      `预期 ${method} ${routePath} 返回 HTTP ${expectedStatus}，实际 HTTP ${res.status}: ${res.rawText}`,
    );
    const parsed = ApiErrorEnvelopeSchema.safeParse(res.json);
    assert.ok(
      parsed.success,
      `${method} ${routePath} (HTTP ${res.status}) 错误信封不符合 ApiErrorEnvelopeSchema: ${parsed.success ? "" : parsed.error.message}\n原始响应: ${res.rawText}`,
    );
    if (expectedCode) {
      assert.equal(
        parsed.data.error.code,
        expectedCode,
        `预期错误码 ${expectedCode}，实际 ${parsed.data.error.code}: ${res.rawText}`,
      );
    }
    return parsed.data;
  }
}

interface CaseResult {
  readonly name: string;
  readonly passed: boolean;
  readonly error?: string;
  readonly durationMs: number;
}

function collectAllFilesRelative(rootDir: string): string[] {
  const results: string[] = [];
  const walk = (currentDir: string): void => {
    const entries = fs.readdirSync(currentDir, { withFileTypes: true });
    for (const entry of entries) {
      const fullPath = path.join(currentDir, entry.name);
      if (entry.isDirectory()) {
        walk(fullPath);
      } else if (entry.isFile()) {
        results.push(path.relative(rootDir, fullPath).split(path.sep).join("/"));
      }
    }
  };
  walk(rootDir);
  return results;
}

export async function runApiE2E(): Promise<{
  passed: number;
  failed: number;
  results: CaseResult[];
}> {
  const results: CaseResult[] = [];

  const runCase = async (name: string, fn: () => Promise<void>): Promise<void> => {
    const start = Date.now();
    try {
      await fn();
      results.push({ name, passed: true, durationMs: Date.now() - start });
      console.log(`  [PASS] ${name} (${Date.now() - start}ms)`);
    } catch (err) {
      const message = err instanceof Error ? (err.stack ?? err.message) : String(err);
      results.push({ name, passed: false, error: message, durationMs: Date.now() - start });
      console.error(`  [FAIL] ${name} (${Date.now() - start}ms)\n    ${message}`);
    }
  };

  console.log("=== cheeses 0.1 Red-Team API E2E Suite ===");

  // -------------------------------------------------------------------------
  // Case 0: Fail-Closed Boot & Honest Empty Vault (AC-R7-01, AC-R7-02)
  // -------------------------------------------------------------------------
  await runCase(
    "0. 启动 fail-closed (缺/无效 CHEESES_LIBRARY_DIR) 与空库状态 (AC-R7-01/02)",
    async () => {
      // Missing CHEESES_LIBRARY_DIR -> non-zero exit
      const missingEnv = await runServerExpectExit({ CHEESES_LIBRARY_DIR: undefined });
      assert.notEqual(
        missingEnv.exitCode,
        0,
        `缺 CHEESES_LIBRARY_DIR 启动必须非零退出，实际 exitCode=${String(missingEnv.exitCode)}`,
      );
      assert.match(
        `${missingEnv.stdout}\n${missingEnv.stderr}`,
        /CHEESES_LIBRARY_DIR/,
        "缺环境变量退出信息必须包含 CHEESES_LIBRARY_DIR 提示",
      );

      // Non-existent CHEESES_LIBRARY_DIR -> non-zero exit
      const nonExistentDir = path.join(os.tmpdir(), `cheeses-does-not-exist-${Date.now()}`);
      const invalidEnv = await runServerExpectExit({ CHEESES_LIBRARY_DIR: nonExistentDir });
      assert.notEqual(
        invalidEnv.exitCode,
        0,
        `不存在目录启动必须非零退出，实际 exitCode=${String(invalidEnv.exitCode)}`,
      );

      // Honest empty vault check
      const emptyVault = createIsolatedVault();
      let emptyServer: IsolatedServerHandle | undefined;
      try {
        emptyServer = await startIsolatedServer({ vaultDir: emptyVault.dir });
        const api = new ApiClient(emptyServer.baseUrl, emptyVault);
        const status = await api.expectSuccess(
          "GET",
          API_PATHS.SYSTEM_STATUS,
          SystemStatusResponseSchema,
        );
        assert.equal(status.library_name, emptyVault.name);
        assert.equal(status.load_error, null);
        assert.equal(status.counts.docs, 0);
        assert.equal(status.counts.concepts, 0);
        assert.equal(status.counts.pending_concepts, 0);
        assert.equal(status.counts.relations, 0);
      } finally {
        await emptyServer?.stop();
        emptyVault.cleanup();
      }
    },
  );

  // -------------------------------------------------------------------------
  // Main Isolated Vault for Golden Scenarios 1-5 + Red-Team Security Suite
  // -------------------------------------------------------------------------
  const vault = createIsolatedVault({
    seedNotes: true,
    seedInitialConcept: true,
    seedExcludedNoise: true,
  });

  const externalTempDir = fs.mkdtempSync(path.join(os.tmpdir(), "cheeses-e2e-outside-"));
  const externalNotePath = path.join(externalTempDir, "outside.md");
  fs.writeFileSync(externalNotePath, "# Outside Vault\n[[越界外部概念]]\n", "utf8");

  let server: IsolatedServerHandle | undefined;

  // Shared state across sequential golden scenarios
  let dlqConceptId = "";
  let conceptCId = "";
  let conceptDId = "";
  let conceptDNotePath = "";
  let draftConceptId = "";
  let kafkaDocId = "";
  let relationKafkaToDlqId = "";
  let relationKafkaToDId = "";
  let kafkaCurrentFileSha = "";

  try {
    const sampleNotePaths = Object.keys(SAMPLE_NOTES);
    const preScanSnapshots = snapshotFiles(vault.dir, sampleNotePaths);

    server = await startIsolatedServer({ vaultDir: vault.dir });
    const api = new ApiClient(server.baseUrl, vault);

    // -----------------------------------------------------------------------
    // Golden Scenario 1: 入池、双链生长、知识粒度与驳回
    // -----------------------------------------------------------------------
    await runCase(
      "剧本 1: 扫盘目录隔离、原文零变动、AST 跳过代码块、知识粒度 422、确认落盘、驳回与图谱直显要点",
      async () => {
        const scan1 = await api.expectSuccess(
          "POST",
          API_PATHS.LIBRARY_SCAN,
          ScanLibraryResponseSchema,
        );
        assert.equal(scan1.scanned_docs, 3, "应仅扫描 3 篇纯 Markdown 原始笔记");
        assert.equal(scan1.drifted_count, 0);
        assert.equal(scan1.auto_removed_docs.length, 0);
        assert.equal(scan1.invalid_concepts.length, 0);

        // Verify documents list excludes concepts/, ontology/, .obsidian/, .git/, and non-.md (AC-R1-01, EC-05)
        const docs = await api.expectSuccess(
          "GET",
          API_PATHS.DOCUMENTS,
          ListDocumentsResponseSchema,
        );
        assert.equal(docs.total, 3);
        assert.equal(docs.drifted_count, 0);
        const docPaths = docs.items.map((d) => d.relative_path).sort();
        assert.deepEqual(docPaths, ["notes/draft.md", "notes/kafka.md", "notes/redis.md"]);
        for (const item of docs.items) {
          assert.equal(item.status, "synced");
          assert.equal(item.content_hash, item.acknowledged_hash);
        }

        const kafkaDoc = docs.items.find((d) => d.relative_path === "notes/kafka.md");
        assert.ok(kafkaDoc, "必须找到 notes/kafka.md");
        kafkaDocId = kafkaDoc.id;

        // Idempotent second scan (EC-01)
        const scan2 = await api.expectSuccess(
          "POST",
          API_PATHS.LIBRARY_SCAN,
          ScanLibraryResponseSchema,
        );
        assert.equal(scan2.scanned_docs, 3);
        assert.equal(scan2.drifted_count, 0);
        const docsAfterRescan = await api.expectSuccess(
          "GET",
          API_PATHS.DOCUMENTS,
          ListDocumentsResponseSchema,
        );
        assert.equal(docsAfterRescan.total, 3);
        assert.equal(
          docsAfterRescan.items.find((d) => d.relative_path === "notes/kafka.md")?.id,
          kafkaDocId,
          "重复扫描同一路径不应重置文档 UUID",
        );

        // Verify original notes are byte-for-byte untouched and zero copies exist (AC-R1-02)
        for (const [relPath, snap] of preScanSnapshots.entries()) {
          const currentBytes = fs.readFileSync(path.join(vault.dir, relPath));
          assert.equal(
            Buffer.compare(currentBytes, snap.bytes),
            0,
            `原始文档 ${relPath} 磁盘字节被意外修改`,
          );
          assert.equal(sha256File(path.join(vault.dir, relPath)), snap.sha256);
        }
        const allVaultFiles = collectAllFilesRelative(vault.dir);
        assert.equal(
          allVaultFiles.filter((f) => f.includes(".cheeses/")).length,
          0,
          "0.1 不得生成 .cheeses/ 原文副本或持久化库",
        );
        const kafkaBytes = preScanSnapshots.get("notes/kafka.md")!.bytes;
        const copiesOfKafka = allVaultFiles.filter((rel) => {
          const buf = fs.readFileSync(path.join(vault.dir, rel));
          return Buffer.compare(buf, kafkaBytes) === 0;
        });
        assert.deepEqual(copiesOfKafka, ["notes/kafka.md"], "库内绝不能出现原始笔记副本");

        // Verify pending concepts: contains 死信队列 & 测试噪音词, ignores code-block & excluded dirs, 0 co-occurrence relations
        const pendingList = await api.expectSuccess(
          "GET",
          `${API_PATHS.CONCEPTS}?status=pending`,
          ListConceptsResponseSchema,
        );
        const pendingNames = pendingList.items.map((c) => c.name);
        assert.ok(pendingNames.includes("死信队列"), "待确认列表必须包含 死信队列");
        assert.ok(pendingNames.includes("测试噪音词"), "待确认列表必须包含 测试噪音词");
        assert.ok(pendingNames.includes("临时草稿概念"), "待确认列表必须包含 临时草稿概念");
        assert.ok(pendingNames.includes("缓存穿透"), "待确认列表必须包含 缓存穿透");
        assert.ok(
          !pendingNames.includes("假代码块双链"),
          "围栏代码块内的 [[假代码块双链]] 必须被忽略",
        );
        assert.ok(!pendingNames.includes("隐藏目录假概念"), ".obsidian 内双链必须被忽略");
        assert.ok(!pendingNames.includes("Git目录假概念"), ".git 内双链必须被忽略");
        assert.ok(!pendingNames.includes("本体目录假概念"), "ontology 内双链必须被忽略");
        assert.ok(!pendingNames.includes("非MD假概念"), "非 .md 文件必须被忽略");
        assert.ok(!pendingNames.includes("Apache Kafka"), "已确认概念主名不得重复进入待确认");
        assert.ok(!pendingNames.includes("Kafka"), "已确认概念别名不得重复进入待确认");

        // Pending concepts MUST NOT create files in concepts/ before confirmation
        const conceptFilesBeforeConfirm = fs
          .readdirSync(path.join(vault.dir, "concepts"))
          .filter((f) => f.endsWith(".md"));
        assert.deepEqual(
          conceptFilesBeforeConfirm,
          ["Apache-Kafka.md"],
          "未确认前严禁向 concepts/ 目录写入概念页",
        );

        // Zero co-occurrence pending relations (AC-R3-01 / 无假边律)
        const initialGraph = await api.expectSuccess("GET", API_PATHS.GRAPH, GraphResponseSchema);
        assert.equal(initialGraph.edges.length, 0, "扫描共现绝不得产生任何待审或自动关系边");
        const statusBeforeConfirm = await api.expectSuccess(
          "GET",
          API_PATHS.SYSTEM_STATUS,
          SystemStatusResponseSchema,
        );
        assert.equal(statusBeforeConfirm.counts.relations, 0);

        // Inspect pending detail for 死信队列
        const dlqCard = pendingList.items.find((c) => c.name === "死信队列");
        assert.ok(dlqCard?.pending_key, "死信队列 pending 卡片必须携带 pending_key");
        const dlqPendingDetail = await api.expectSuccess(
          "GET",
          apiPathHelpers.conceptPendingByKey(dlqCard.pending_key),
          PendingConceptDetailResponseSchema,
        );
        assert.equal(dlqPendingDetail.certification, "pending");
        assert.ok(dlqPendingDetail.evidence.length >= 1);
        assert.equal(dlqPendingDetail.evidence[0]?.relative_path, "notes/kafka.md");
        assert.equal(dlqPendingDetail.evidence[0]?.source_exists, true);

        // Validation 422 checks on confirm (VAL-01, VAL-03, VAL-05)
        await api.expectError("POST", API_PATHS.CONCEPTS_CONFIRM, 422, {
          pending_key: dlqCard.pending_key,
          name: "死信队列",
          summary: "",
          key_points: ["有效要点"],
        });
        await api.expectError("POST", API_PATHS.CONCEPTS_CONFIRM, 422, {
          pending_key: dlqCard.pending_key,
          name: "死信队列",
          summary: "超过140字".repeat(40),
          key_points: ["有效要点"],
        });
        await api.expectError("POST", API_PATHS.CONCEPTS_CONFIRM, 422, {
          pending_key: dlqCard.pending_key,
          name: "死信队列",
          summary: "有效一句话简介",
          key_points: [],
        });
        await api.expectError("POST", API_PATHS.CONCEPTS_CONFIRM, 422, {
          pending_key: dlqCard.pending_key,
          name: "死信队列",
          summary: "有效一句话简介",
          key_points: ["1", "2", "3", "4", "5", "6"],
        });
        await api.expectError("POST", API_PATHS.CONCEPTS_CONFIRM, 422, {
          pending_key: dlqCard.pending_key,
          name: "死信队列",
          summary: "尝试劫持保留键",
          key_points: ["要点 1"],
          properties: { spec_version: "9.9" },
        });
        await api.expectError("POST", API_PATHS.CONCEPTS_CONFIRM, 422, {
          pending_key: dlqCard.pending_key,
          name: "Apache Kafka",
          summary: "同域重名碰撞测试",
          key_points: ["要点 1"],
        });

        // Confirm 死信队列 with summary + 2 key_points + 2 free properties + 1 tag
        const versionBeforeConfirm = statusBeforeConfirm.ontology_version;
        const dlqSummary = "消费失败且超过重试上限后转入的隔离队列，避免毒丸消息阻塞主分区。";
        const dlqKeyPoints = [
          "达到最大重试次数后自动路由至独立死信主题",
          "支持人工排障后按需重放或告警归档",
        ];
        const confirmed = await api.expectSuccess(
          "POST",
          API_PATHS.CONCEPTS_CONFIRM,
          ConceptWriteResponseSchema,
          {
            pending_key: dlqCard.pending_key,
            name: "死信队列",
            aliases: ["DLQ"],
            summary: dlqSummary,
            key_points: dlqKeyPoints,
            tags: ["消息队列"],
            properties: {
              触发条件: "重试 3 次失败",
              保留策略: "14 天",
            },
          },
        );
        dlqConceptId = confirmed.concept.id;
        assert.equal(confirmed.concept.certification, "certified");
        assert.equal(confirmed.ontology_version, versionBeforeConfirm + 1);
        assert.ok(confirmed.concept.note_path.startsWith("concepts/"));
        assert.ok(confirmed.concept.evidence.length >= 1, "确认落盘必须内嵌来源证据");

        // Check persisted Markdown file on disk
        const dlqDiskPath = path.join(vault.dir, confirmed.concept.note_path);
        assert.ok(fs.existsSync(dlqDiskPath), "确认后必须在 concepts/ 生成概念页文件");
        const dlqDiskContent = fs.readFileSync(dlqDiskPath, "utf8");
        assert.ok(dlqDiskContent.includes("## 要点"));
        assert.ok(dlqDiskContent.includes(dlqKeyPoints[0]!));
        assert.ok(dlqDiskContent.includes(dlqKeyPoints[1]!));
        assert.ok(dlqDiskContent.includes("notes/kafka.md"));

        // Reject 测试噪音词 (AC-R4-01) -> ontology_version MUST NOT increment
        const noiseCard = pendingList.items.find((c) => c.name === "测试噪音词");
        assert.ok(noiseCard?.pending_key, "测试噪音词必须存在 pending_key");
        const rejectRes = await api.expectSuccess(
          "POST",
          API_PATHS.CONCEPTS_REJECT,
          RejectConceptResponseSchema,
          { pending_key: noiseCard.pending_key },
        );
        assert.equal(rejectRes.rejected, true);

        const statusAfterReject = await api.expectSuccess(
          "GET",
          API_PATHS.SYSTEM_STATUS,
          SystemStatusResponseSchema,
        );
        assert.equal(
          statusAfterReject.ontology_version,
          confirmed.ontology_version,
          "忽略噪音词写入 decisions.yaml 不得递增 ontology_version",
        );

        const decisionsPath = path.join(vault.dir, "ontology/decisions.yaml");
        assert.ok(fs.existsSync(decisionsPath), "驳回后必须落盘 ontology/decisions.yaml");
        const decisionsContent = fs.readFileSync(decisionsPath, "utf8");
        assert.ok(
          decisionsContent.includes(conceptFingerprint("测试噪音词")),
          "decisions.yaml 必须包含精确规范化指纹 concept:测试噪音词",
        );

        // Same document's other pending term (缓存穿透) MUST NOT be suppressed
        const pendingAfterReject = await api.expectSuccess(
          "GET",
          `${API_PATHS.CONCEPTS}?status=pending`,
          ListConceptsResponseSchema,
        );
        const remainingPendingNames = pendingAfterReject.items.map((c) => c.name);
        assert.ok(!remainingPendingNames.includes("测试噪音词"), "已忽略词必须从待确认消失");
        assert.ok(
          remainingPendingNames.includes("缓存穿透"),
          "忽略同文噪音词不得误抑制同文档的其他新词",
        );

        // Graph node MUST directly expose summary + key_points + properties + first_evidence without opening body (AC-R5-01 / 0.1.1)
        const graphAfterConfirm = await api.expectSuccess(
          "GET",
          API_PATHS.GRAPH,
          GraphResponseSchema,
        );
        const dlqNode = graphAfterConfirm.nodes.find((n) => n.id === dlqConceptId);
        assert.ok(dlqNode, "已确认概念死信队列必须出现在图谱节点中");
        assert.equal(dlqNode.summary, dlqSummary);
        assert.deepEqual(dlqNode.key_points, dlqKeyPoints);
        assert.deepEqual(dlqNode.properties, {
          触发条件: "重试 3 次失败",
          保留策略: "14 天",
        });
        assert.ok(dlqNode.evidence_count >= 1);
        assert.equal(dlqNode.first_evidence?.relative_path, "notes/kafka.md");
        assert.equal(dlqNode.first_evidence?.source_exists, true);
        assert.equal(graphAfterConfirm.edges.length, 0);
      },
    );

    // -----------------------------------------------------------------------
    // Golden Scenario 2: 显式关系建立与无假边图谱浏览
    // -----------------------------------------------------------------------
    await runCase(
      "剧本 2: 新建同标签概念 C 无假边、显式建关系、BROADER 自指/成环/未确认端点/缺依据 422 硬拦截",
      async () => {
        // Validation checks on manual concept creation
        await api.expectError("POST", API_PATHS.CONCEPTS, 422, {
          name: "缺少要点概念",
          summary: "有简介无要点",
          key_points: [],
        });
        await api.expectError("POST", API_PATHS.CONCEPTS, 422, {
          name: "Apache Kafka",
          summary: "同域重名应报 422",
          key_points: ["要点"],
        });

        // Create certified concept C sharing tag "消息队列" with Kafka & 死信队列, WITHOUT any relation
        const createdC = await api.expectSuccess(
          "POST",
          API_PATHS.CONCEPTS,
          ConceptWriteResponseSchema,
          {
            name: "消息总线",
            summary: "统一事件发布订阅抽象层，用于验证同标签绝不生成假连线。",
            key_points: ["屏蔽底层不同消息中间件的客户端差异"],
            tags: ["消息队列"],
          },
        );
        conceptCId = createdC.concept.id;
        assert.deepEqual(createdC.concept.evidence, []);

        // Create certified concept D for BROADER hierarchy & cycle tests
        const createdD = await api.expectSuccess(
          "POST",
          API_PATHS.CONCEPTS,
          ConceptWriteResponseSchema,
          {
            name: "分布式基础设施",
            summary: "支撑分布式系统通信与容错的底层组件集合。",
            key_points: ["为业务服务提供解耦与高可用基础能力"],
            tags: ["基础设施"],
          },
        );
        conceptDId = createdD.concept.id;
        conceptDNotePath = createdD.concept.note_path;

        // Red-team 422 checks for POST /api/relations
        // 1. Missing rationale
        await api.expectError("POST", API_PATHS.RELATIONS, 422, {
          source_id: INITIAL_KAFKA_CONCEPT_ID,
          target_id: dlqConceptId,
          relation_type: "DEPENDS_ON",
          rationale: "   ",
        });
        // 2. Self-loop BROADER
        await api.expectError("POST", API_PATHS.RELATIONS, 422, {
          source_id: INITIAL_KAFKA_CONCEPT_ID,
          target_id: INITIAL_KAFKA_CONCEPT_ID,
          relation_type: "BROADER",
          rationale: "自指测试",
        });
        // 3. Self-loop DEPENDS_ON
        await api.expectError("POST", API_PATHS.RELATIONS, 422, {
          source_id: INITIAL_KAFKA_CONCEPT_ID,
          target_id: INITIAL_KAFKA_CONCEPT_ID,
          relation_type: "DEPENDS_ON",
          rationale: "非 BROADER 自指同样应被 422 拦截",
        });
        // 4. Target is pending or non-existent concept
        await api.expectError("POST", API_PATHS.RELATIONS, 422, {
          source_id: INITIAL_KAFKA_CONCEPT_ID,
          target_id: "pending:缓存穿透",
          relation_type: "RELATED_TO",
          rationale: "尝试连接未确认概念",
        });
        await api.expectError("POST", API_PATHS.RELATIONS, 422, {
          source_id: INITIAL_KAFKA_CONCEPT_ID,
          target_id: "00000000-0000-4000-8000-999999999999",
          relation_type: "DEPENDS_ON",
          rationale: "尝试连接不存在概念",
        });

        // Create valid DEPENDS_ON: Apache Kafka -> 死信队列
        const rel1 = await api.expectSuccess(
          "POST",
          API_PATHS.RELATIONS,
          CreateRelationResponseSchema,
          {
            source_id: INITIAL_KAFKA_CONCEPT_ID,
            target_id: dlqConceptId,
            relation_type: "DEPENDS_ON",
            rationale: "消费失败消息转入死信队列，避免阻塞主分区消费",
          },
        );
        relationKafkaToDlqId = rel1.relation.id;
        assert.equal(rel1.relation.assertion_origin, "explicit_human");
        assert.equal(rel1.relation.certification, "certified");

        // Create valid BROADER: Apache Kafka -> 分布式基础设施
        const rel2 = await api.expectSuccess(
          "POST",
          API_PATHS.RELATIONS,
          CreateRelationResponseSchema,
          {
            source_id: INITIAL_KAFKA_CONCEPT_ID,
            target_id: conceptDId,
            relation_type: "BROADER",
            rationale: "Kafka 属于分布式基础设施体系",
          },
        );
        relationKafkaToDId = rel2.relation.id;

        // Direct 2-node BROADER cycle: D -> A (with A -> D already present) MUST return 422 (EC-07 / VAL-02)
        await api.expectError("POST", API_PATHS.RELATIONS, 422, {
          source_id: conceptDId,
          target_id: INITIAL_KAFKA_CONCEPT_ID,
          relation_type: "BROADER",
          rationale: "测试 2 节点直接成环拦截",
        });

        // Transitive 3-node BROADER cycle: B -> A -> D -> B
        const relBtoA = await api.expectSuccess(
          "POST",
          API_PATHS.RELATIONS,
          CreateRelationResponseSchema,
          {
            source_id: dlqConceptId,
            target_id: INITIAL_KAFKA_CONCEPT_ID,
            relation_type: "BROADER",
            rationale: "临时测试传递环路",
          },
        );
        await api.expectError("POST", API_PATHS.RELATIONS, 422, {
          source_id: conceptDId,
          target_id: dlqConceptId,
          relation_type: "BROADER",
          rationale: "测试 3 节点传递成环拦截",
        });

        // Delete temporary B -> A relation
        const deletedRel = await api.expectSuccess(
          "DELETE",
          apiPathHelpers.relationById(relBtoA.relation.id),
          DeleteRelationResponseSchema,
        );
        assert.equal(deletedRel.deleted, true);

        // Verify GET /api/graph has ONLY explicit edges and ZERO fake edges for same-tag concept C
        const fullGraph = await api.expectSuccess("GET", API_PATHS.GRAPH, GraphResponseSchema);
        assert.equal(fullGraph.edges.length, 2, "图谱中应仅存在 2 条显式关系");
        const edgeIds = fullGraph.edges.map((e) => e.id).sort();
        assert.deepEqual(edgeIds, [relationKafkaToDlqId, relationKafkaToDId].sort());

        const fakeEdgesTouchingC = fullGraph.edges.filter(
          (e) => e.source_id === conceptCId || e.target_id === conceptCId,
        );
        assert.equal(fakeEdgesTouchingC.length, 0, "同标签概念 C 绝不能出现任何假连线");

        // Center 1-hop & relation_type filter
        const filteredGraph = await api.expectSuccess(
          "GET",
          `${API_PATHS.GRAPH}?center_id=${encodeURIComponent(INITIAL_KAFKA_CONCEPT_ID)}&relation_type=DEPENDS_ON`,
          GraphResponseSchema,
        );
        assert.equal(filteredGraph.center_id, INITIAL_KAFKA_CONCEPT_ID);
        assert.equal(filteredGraph.edges.length, 1);
        assert.equal(filteredGraph.edges[0]?.id, relationKafkaToDlqId);
        assert.ok(
          !filteredGraph.nodes.some((n) => n.id === conceptCId),
          "1 跳中心过滤下同标签无连线的概念 C 不应作为邻居连入",
        );

        // AC-R2-02: Rename concept preserves immutable UUID, explicit relations, and embedded evidence
        const dlqBeforeRename = await api.expectSuccess(
          "GET",
          apiPathHelpers.conceptById(dlqConceptId),
          ConceptDetailResponseSchema,
        );
        const renamedDlq = await api.expectSuccess(
          "PATCH",
          apiPathHelpers.conceptById(dlqConceptId),
          ConceptWriteResponseSchema,
          {
            name: "死信队列 DLQ",
            aliases: dlqBeforeRename.concept.aliases,
            summary: dlqBeforeRename.concept.summary,
            key_points: dlqBeforeRename.concept.key_points,
            tags: dlqBeforeRename.concept.tags,
            properties: dlqBeforeRename.concept.properties,
            expected_file_sha256: dlqBeforeRename.file_sha256,
          },
        );
        assert.equal(renamedDlq.concept.id, dlqConceptId, "改名后概念 UUID 必须保持不变");
        const detailAfterRename = await api.expectSuccess(
          "GET",
          apiPathHelpers.conceptById(dlqConceptId),
          ConceptDetailResponseSchema,
        );
        assert.equal(detailAfterRename.concept.name, "死信队列 DLQ");
        assert.ok(
          detailAfterRename.relations.some((r) => r.id === relationKafkaToDlqId),
          "概念改名后既有显式关系不得断链 (AC-R2-02)",
        );
        assert.ok(detailAfterRename.evidence.length >= 1, "概念改名后内嵌来源证据必须完好");
        // Restore original name for downstream readability
        await api.expectSuccess(
          "PATCH",
          apiPathHelpers.conceptById(dlqConceptId),
          ConceptWriteResponseSchema,
          {
            name: "死信队列",
            aliases: detailAfterRename.concept.aliases,
            summary: detailAfterRename.concept.summary,
            key_points: detailAfterRename.concept.key_points,
            tags: detailAfterRename.concept.tags,
            properties: detailAfterRename.concept.properties,
            expected_file_sha256: detailAfterRename.file_sha256,
          },
        );
      },
    );

    // -----------------------------------------------------------------------
    // Golden Scenario 3: 改文源漂移与核对更新基线
    // -----------------------------------------------------------------------
    await runCase(
      "剧本 3: 修改 notes/kafka.md 触发 drifted → acknowledge 回 synced → 重扫零误报 → 再改文再漂移",
      async () => {
        const kafkaAbsPath = path.join(vault.dir, "notes/kafka.md");
        fs.appendFileSync(
          kafkaAbsPath,
          "\n补充排查记录：监控分区滞后量需关注消费者组提交速率。\n",
          "utf8",
        );

        const scanDrifted = await api.expectSuccess(
          "POST",
          API_PATHS.LIBRARY_SCAN,
          ScanLibraryResponseSchema,
        );
        assert.equal(scanDrifted.drifted_count, 1, "修改 notes/kafka.md 后应检出 1 篇 drifted");

        const driftedDocs = await api.expectSuccess(
          "GET",
          `${API_PATHS.DOCUMENTS}?drifted_only=true`,
          ListDocumentsResponseSchema,
        );
        assert.equal(driftedDocs.items.length, 1);
        assert.equal(driftedDocs.items[0]?.id, kafkaDocId);
        assert.equal(driftedDocs.items[0]?.status, "drifted");
        assert.notEqual(
          driftedDocs.items[0]?.content_hash,
          driftedDocs.items[0]?.acknowledged_hash,
        );

        // Inspect document detail view API
        const docDetail = await api.expectSuccess(
          "GET",
          apiPathHelpers.documentById(kafkaDocId),
          DocumentDetailResponseSchema,
        );
        assert.equal(docDetail.document.status, "drifted");
        assert.ok(docDetail.wikilinks.some((w) => w.target === "死信队列"));
        assert.ok(
          !docDetail.wikilinks.some((w) => w.target === "假代码块双链"),
          "文档详情 wikilinks 也不应包含围栏代码块里的假双链",
        );

        // Acknowledge baseline -> ontology_version MUST NOT increment
        const statusBeforeAck = await api.expectSuccess(
          "GET",
          API_PATHS.SYSTEM_STATUS,
          SystemStatusResponseSchema,
        );
        const ackRes = await api.expectSuccess(
          "POST",
          apiPathHelpers.documentAcknowledge(kafkaDocId),
          AcknowledgeDocumentResponseSchema,
        );
        assert.equal(ackRes.document.status, "synced");
        assert.equal(ackRes.document.content_hash, ackRes.document.acknowledged_hash);

        const statusAfterAck = await api.expectSuccess(
          "GET",
          API_PATHS.SYSTEM_STATUS,
          SystemStatusResponseSchema,
        );
        assert.equal(
          statusAfterAck.ontology_version,
          statusBeforeAck.ontology_version,
          "更新文档基线不得递增 ontology_version",
        );

        // Re-scan -> drifted_count === 0
        const scanClean = await api.expectSuccess(
          "POST",
          API_PATHS.LIBRARY_SCAN,
          ScanLibraryResponseSchema,
        );
        assert.equal(scanClean.drifted_count, 0, "核对更新基线后重扫不得再误报漂移");

        // Modify again -> re-triggers drifted
        fs.appendFileSync(kafkaAbsPath, "\n第二次改文：验证再次改动仍能检出漂移。\n", "utf8");
        const scanDriftedAgain = await api.expectSuccess(
          "POST",
          API_PATHS.LIBRARY_SCAN,
          ScanLibraryResponseSchema,
        );
        assert.equal(scanDriftedAgain.drifted_count, 1, "再次改文重扫必须重新变为 drifted");

        // Acknowledge again to leave clean baseline
        await api.expectSuccess(
          "POST",
          apiPathHelpers.documentAcknowledge(kafkaDocId),
          AcknowledgeDocumentResponseSchema,
        );
      },
    );

    // -----------------------------------------------------------------------
    // Golden Scenario 4: 删文自动清退、删概念级联清理、重建零损失与驳回不复活
    // -----------------------------------------------------------------------
    await runCase(
      "剧本 4: 删除 notes/draft.md 自动清退且保概念 → 删除概念页级联清悬空边 → 重建不复活 + 改哈希允许重提示",
      async () => {
        // First confirm 临时草稿概念 (only evidenced in notes/draft.md)
        const pendingBeforeDraftDel = await api.expectSuccess(
          "GET",
          `${API_PATHS.CONCEPTS}?status=pending`,
          ListConceptsResponseSchema,
        );
        const draftCard = pendingBeforeDraftDel.items.find((c) => c.name === "临时草稿概念");
        assert.ok(draftCard?.pending_key, "应存在仅出自 notes/draft.md 的 临时草稿概念");
        const confirmedDraft = await api.expectSuccess(
          "POST",
          API_PATHS.CONCEPTS_CONFIRM,
          ConceptWriteResponseSchema,
          {
            pending_key: draftCard.pending_key,
            name: "临时草稿概念",
            summary: "仅在 draft.md 中出现的概念，用于验证删文保概念与原文件已移除标识。",
            key_points: ["来源文档删除后仍保留为独立概念"],
          },
        );
        draftConceptId = confirmedDraft.concept.id;

        // Part A: Delete notes/draft.md on disk -> scan auto-removes doc while keeping concept
        fs.unlinkSync(path.join(vault.dir, "notes/draft.md"));
        const scanAfterDocDel = await api.expectSuccess(
          "POST",
          API_PATHS.LIBRARY_SCAN,
          ScanLibraryResponseSchema,
        );
        assert.ok(
          scanAfterDocDel.auto_removed_docs.includes("notes/draft.md"),
          `auto_removed_docs 必须包含 notes/draft.md，实际: ${JSON.stringify(scanAfterDocDel.auto_removed_docs)}`,
        );

        const docsAfterDel = await api.expectSuccess(
          "GET",
          API_PATHS.DOCUMENTS,
          ListDocumentsResponseSchema,
        );
        assert.ok(
          !docsAfterDel.items.some((d) => d.relative_path === "notes/draft.md"),
          "GET /api/documents 不得再包含已删文档 notes/draft.md",
        );

        const draftConceptDetail = await api.expectSuccess(
          "GET",
          apiPathHelpers.conceptById(draftConceptId),
          ConceptDetailResponseSchema,
        );
        assert.equal(draftConceptDetail.concept.certification, "certified");
        assert.equal(
          draftConceptDetail.all_sources_removed,
          true,
          "仅出自已删文档的概念必须标记 all_sources_removed === true",
        );
        assert.ok(draftConceptDetail.evidence.length >= 1);
        assert.equal(draftConceptDetail.evidence[0]?.relative_path, "notes/draft.md");
        assert.equal(draftConceptDetail.evidence[0]?.source_exists, false);

        // Part B: Delete certified concept D file on disk -> scan auto-cleans dangling relation without crashing
        fs.unlinkSync(path.join(vault.dir, conceptDNotePath));
        const scanAfterConceptDel = await api.expectSuccess(
          "POST",
          API_PATHS.LIBRARY_SCAN,
          ScanLibraryResponseSchema,
        );
        assert.deepEqual(
          scanAfterConceptDel.auto_removed_concepts,
          [conceptDNotePath],
          "删除概念页后 auto_removed_concepts 必须准确记录被删除的概念文档路径",
        );
        assert.deepEqual(
          scanAfterConceptDel.auto_removed_docs,
          [],
          "删除概念页不得混入 auto_removed_docs 普通文档列表",
        );
        assert.ok(
          scanAfterConceptDel.auto_cleaned_relations.some((r) => r.id === relationKafkaToDId),
          `删除概念 D 后 scan 必须自动级联清理悬空关系 ${relationKafkaToDId}`,
        );

        await api.expectError("GET", apiPathHelpers.conceptById(conceptDId), 404);
        const graphAfterConceptDel = await api.expectSuccess(
          "GET",
          API_PATHS.GRAPH,
          GraphResponseSchema,
        );
        assert.equal(graphAfterConceptDel.edges.length, 1);
        assert.equal(graphAfterConceptDel.edges[0]?.id, relationKafkaToDlqId);

        // Verify relations.yaml on disk no longer references deleted concept D
        const relationsYamlText = fs.readFileSync(
          path.join(vault.dir, "ontology/relations.yaml"),
          "utf8",
        );
        assert.ok(
          !relationsYamlText.includes(conceptDId),
          "级联清理后 ontology/relations.yaml 磁盘真身不得残留已删概念 ID",
        );

        // Part C: Rebuild index + re-scan -> zero data loss, rejected 测试噪音词 MUST NOT resurrect
        const rebuildRes = await api.expectSuccess(
          "POST",
          API_PATHS.LIBRARY_REBUILD_INDEX,
          RebuildIndexResponseSchema,
        );
        assert.equal(
          rebuildRes.concepts_count,
          4,
          "应完好保留 4 个已确认概念 (Kafka/死信队列/消息总线/临时草稿概念)",
        );
        assert.equal(rebuildRes.relations_count, 1, "应完好保留 1 条有效显式关系");
        assert.equal(rebuildRes.documents_count, 2, "应完好保留 2 篇活跃文档");

        await api.expectSuccess("POST", API_PATHS.LIBRARY_SCAN, ScanLibraryResponseSchema);

        const dlqAfterRebuild = await api.expectSuccess(
          "GET",
          apiPathHelpers.conceptById(dlqConceptId),
          ConceptDetailResponseSchema,
        );
        assert.equal(dlqAfterRebuild.concept.key_points.length, 2);
        assert.ok(dlqAfterRebuild.evidence.length >= 1, "重建后内嵌证据不得丢失");
        assert.equal(dlqAfterRebuild.concept.properties.触发条件, "重试 3 次失败");

        const pendingAfterRebuild = await api.expectSuccess(
          "GET",
          `${API_PATHS.CONCEPTS}?status=pending`,
          ListConceptsResponseSchema,
        );
        assert.ok(
          !pendingAfterRebuild.items.some((c) => c.name === "测试噪音词"),
          "原文哈希未变时，重建索引与重扫绝不能让已忽略的 测试噪音词 复活",
        );

        // Part D: Modifying notes/redis.md (hash change) ALLOWS 测试噪音词 to re-prompt (AC-R4-01)
        const redisAbsPath = path.join(vault.dir, "notes/redis.md");
        fs.appendFileSync(redisAbsPath, "\n改写原文改变哈希，验证被忽略词允许重新提示。\n", "utf8");
        await api.expectSuccess("POST", API_PATHS.LIBRARY_SCAN, ScanLibraryResponseSchema);

        const pendingAfterHashChange = await api.expectSuccess(
          "GET",
          `${API_PATHS.CONCEPTS}?status=pending`,
          ListConceptsResponseSchema,
        );
        assert.ok(
          pendingAfterHashChange.items.some((c) => c.name === "测试噪音词"),
          "原笔记哈希变化后，decisions.yaml 应允许 [[测试噪音词]] 重新提示为 pending",
        );
      },
    );

    // -----------------------------------------------------------------------
    // Golden Scenario 5: 坏 YAML 隔离、区块级保护与并发冲突 409
    // -----------------------------------------------------------------------
    await runCase(
      "剧本 5: 重复 YAML 键精准报 file+line → 修复恢复 valid → PATCH 禁传自由正文 → 区块级保护逐字节不变 → 并发手改 409",
      async () => {
        const kafkaConceptAbs = path.join(vault.dir, INITIAL_KAFKA_NOTE_PATH);
        const validBackup = fs.readFileSync(kafkaConceptAbs, "utf8");

        // Part A: Inject duplicate YAML key at known line number
        const lines = validBackup.split("\n");
        const summaryIdx = lines.findIndex((line) => line.startsWith("summary:"));
        assert.ok(summaryIdx > 0, "概念页 frontmatter 必须包含 summary 行");
        const injectedLineNumber = summaryIdx + 2; // 1-based line of inserted duplicate key
        const corruptedLines = [
          ...lines.slice(0, summaryIdx + 1),
          'summary: "故意注入的重复键，测试 EC-04 精确行号报错"',
          ...lines.slice(summaryIdx + 1),
        ];
        fs.writeFileSync(kafkaConceptAbs, corruptedLines.join("\n"), "utf8");

        const scanInvalid = await api.expectSuccess(
          "POST",
          API_PATHS.LIBRARY_SCAN,
          ScanLibraryResponseSchema,
        );
        const invalidEntry = scanInvalid.invalid_concepts.find(
          (c) => c.note_path === INITIAL_KAFKA_NOTE_PATH,
        );
        assert.ok(invalidEntry, "损坏概念页必须在 scan.invalid_concepts 中检出且系统不崩溃");
        assert.equal(invalidEntry.error.file, INITIAL_KAFKA_NOTE_PATH);
        assert.equal(
          invalidEntry.error.line,
          injectedLineNumber,
          `重复键报错行号应为 ${injectedLineNumber}，实际 ${String(invalidEntry.error.line)}`,
        );

        const invalidList = await api.expectSuccess(
          "GET",
          `${API_PATHS.CONCEPTS}?status=invalid`,
          ListConceptsResponseSchema,
        );
        const invalidCard = invalidList.items.find((c) => c.note_path === INITIAL_KAFKA_NOTE_PATH);
        assert.ok(invalidCard, "GET /api/concepts?status=invalid 必须列出格式异常概念");
        assert.equal(invalidCard.format_status, "invalid");
        assert.equal(invalidCard.format_error?.file, INITIAL_KAFKA_NOTE_PATH);
        assert.equal(invalidCard.format_error?.line, injectedLineNumber);

        // Invalid concept MUST NOT appear in graph (default query invariant)
        const graphDuringInvalid = await api.expectSuccess(
          "GET",
          API_PATHS.GRAPH,
          GraphResponseSchema,
        );
        assert.ok(
          !graphDuringInvalid.nodes.some((n) => n.id === INITIAL_KAFKA_CONCEPT_ID),
          "format_status=invalid 的概念不得参与图谱渲染",
        );

        // Restore valid concept page -> re-scan recovers valid
        fs.writeFileSync(kafkaConceptAbs, validBackup, "utf8");
        const scanRecovered = await api.expectSuccess(
          "POST",
          API_PATHS.LIBRARY_SCAN,
          ScanLibraryResponseSchema,
        );
        assert.equal(scanRecovered.invalid_concepts.length, 0, "修复 YAML 后重扫必须恢复 valid");

        // Part B: PATCH forbids free_body_markdown via Zod .strict() -> 422
        const kafkaDetail = await api.expectSuccess(
          "GET",
          apiPathHelpers.conceptById(INITIAL_KAFKA_CONCEPT_ID),
          ConceptDetailResponseSchema,
        );
        kafkaCurrentFileSha = kafkaDetail.file_sha256;

        await api.expectError("PATCH", apiPathHelpers.conceptById(INITIAL_KAFKA_CONCEPT_ID), 422, {
          name: "Apache Kafka",
          summary: kafkaDetail.concept.summary,
          key_points: kafkaDetail.concept.key_points,
          expected_file_sha256: kafkaCurrentFileSha,
          free_body_markdown: "企图通过 PATCH 覆写自由正文区",
        });

        // Also reject empty key_points on PATCH -> 422
        await api.expectError("PATCH", apiPathHelpers.conceptById(INITIAL_KAFKA_CONCEPT_ID), 422, {
          name: "Apache Kafka",
          summary: kafkaDetail.concept.summary,
          key_points: [],
          expected_file_sha256: kafkaCurrentFileSha,
        });

        // Part C: Normal PATCH updates key_points while preserving ## 说明与思考 byte-for-byte
        const updatedKeyPoints = [
          "顺序写磁盘与零拷贝是高吞吐核心原因",
          "分区数决定消费者组最大并发度",
          "可靠性由生产者 acks 与 ISR 副本数共同保证",
        ];
        const patched = await api.expectSuccess(
          "PATCH",
          apiPathHelpers.conceptById(INITIAL_KAFKA_CONCEPT_ID),
          ConceptWriteResponseSchema,
          {
            name: "Apache Kafka",
            aliases: ["Kafka"],
            summary: kafkaDetail.concept.summary,
            key_points: updatedKeyPoints,
            tags: ["消息队列"],
            properties: { 通信协议: "TCP", 保留期: "7 天" },
            expected_file_sha256: kafkaCurrentFileSha,
          },
        );
        assert.notEqual(patched.file_sha256, kafkaCurrentFileSha);
        const staleFileSha = patched.file_sha256;

        const diskAfterPatch = fs.readFileSync(kafkaConceptAbs, "utf8");
        for (const kp of updatedKeyPoints) {
          assert.ok(diskAfterPatch.includes(`- ${kp}`), `更新后的要点 "${kp}" 必须写入磁盘`);
        }
        const freeBodyIndex = diskAfterPatch.indexOf("## 说明与思考");
        assert.ok(freeBodyIndex >= 0, "磁盘文件必须保留 ## 说明与思考 标题");
        const actualFreeBodyTail = diskAfterPatch.slice(freeBodyIndex).replace(/\n+$/, "");
        assert.equal(
          actualFreeBodyTail,
          INITIAL_KAFKA_FREE_BODY,
          "更新要点保存后，## 说明与思考（含表格与代码块内假 ## 要点）必须逐字节完全不变",
        );

        // Part D: Concurrent disk modification -> PATCH with stale sha returns 409 & zero overwrite
        const manualAppend = "\nObsidian 并发手改行：NEVER_OVERWRITE_THIS_LINE_409\n";
        fs.appendFileSync(kafkaConceptAbs, manualAppend, "utf8");
        const diskBytesAfterManualEdit = fs.readFileSync(kafkaConceptAbs);

        const conflictEnvelope = await api.expectError(
          "PATCH",
          apiPathHelpers.conceptById(INITIAL_KAFKA_CONCEPT_ID),
          409,
          {
            name: "Apache Kafka",
            aliases: ["Kafka"],
            summary: "陈旧网页端尝试保存",
            key_points: ["网页端过期的要点修改"],
            expected_file_sha256: staleFileSha,
          },
          "CONFLICT_DISK_MODIFIED",
        );
        assert.ok(conflictEnvelope.error.message.length > 0);

        const diskBytesAfterConflict = fs.readFileSync(kafkaConceptAbs);
        assert.equal(
          Buffer.compare(diskBytesAfterConflict, diskBytesAfterManualEdit),
          0,
          "409 冲突拦截后，磁盘上的手改字节必须零被覆盖",
        );
      },
    );

    // -----------------------------------------------------------------------
    // Red-Team Security & Boundary Suite: Sandbox 403, Oversized 413, Register
    // -----------------------------------------------------------------------
    await runCase(
      "红队安全边界: 路径越界/产物目录/符号链接 403、超 10MB 413 与正常 register 不复制原文",
      async () => {
        // 1. Path traversal ../outside.md -> 403
        const relEscape = path.relative(vault.dir, externalNotePath).split(path.sep).join("/");
        await api.expectError(
          "POST",
          API_PATHS.DOCUMENTS_REGISTER,
          403,
          { relative_path: "../outside.md" },
          "PATH_FORBIDDEN",
        );
        await api.expectError(
          "POST",
          API_PATHS.DOCUMENTS_REGISTER,
          403,
          { relative_path: relEscape },
          "PATH_FORBIDDEN",
        );
        await api.expectError(
          "POST",
          API_PATHS.DOCUMENTS_REGISTER,
          403,
          { relative_path: externalNotePath },
          "PATH_FORBIDDEN",
        );

        // 2. Excluded artifact/hidden directories -> 403
        await api.expectError(
          "POST",
          API_PATHS.DOCUMENTS_REGISTER,
          403,
          { relative_path: INITIAL_KAFKA_NOTE_PATH },
          "PATH_FORBIDDEN",
        );
        await api.expectError(
          "POST",
          API_PATHS.DOCUMENTS_REGISTER,
          403,
          { relative_path: "ontology/ontology.yaml" },
          "PATH_FORBIDDEN",
        );
        await api.expectError(
          "POST",
          API_PATHS.DOCUMENTS_REGISTER,
          403,
          { relative_path: ".obsidian/workspace.md" },
          "PATH_FORBIDDEN",
        );

        // 3. Symlink inside vault escaping to external directory -> realpath 403
        const symlinkPath = path.join(vault.dir, "notes/escape-link.md");
        fs.symlinkSync(externalNotePath, symlinkPath);
        try {
          await api.expectError(
            "POST",
            API_PATHS.DOCUMENTS_REGISTER,
            403,
            { relative_path: "notes/escape-link.md" },
            "PATH_FORBIDDEN",
          );
        } finally {
          fs.unlinkSync(symlinkPath);
        }

        // 4. Oversized (> 10 MB) markdown file -> 413 on register, skipped on scan (EC-05)
        const oversizedRel = "notes/oversized-11mb.md";
        const oversizedAbs = path.join(vault.dir, oversizedRel);
        const oversizedBuf = Buffer.alloc(MAX_SOURCE_FILE_BYTES + 2048, "a");
        fs.writeFileSync(oversizedAbs, oversizedBuf);
        try {
          await api.expectError(
            "POST",
            API_PATHS.DOCUMENTS_REGISTER,
            413,
            { relative_path: oversizedRel },
            "PAYLOAD_TOO_LARGE",
          );

          await api.expectSuccess("POST", API_PATHS.LIBRARY_SCAN, ScanLibraryResponseSchema);
          const docsAfterOversizedScan = await api.expectSuccess(
            "GET",
            API_PATHS.DOCUMENTS,
            ListDocumentsResponseSchema,
          );
          assert.ok(
            !docsAfterOversizedScan.items.some((d) => d.relative_path === oversizedRel),
            "超过 10MB 的文件扫描时必须跳过，不得入池",
          );
        } finally {
          fs.unlinkSync(oversizedAbs);
        }

        // 5. Valid single-file register -> registers in-place without copying & runs AST discovery
        const extraRel = "notes/register-only.md";
        const extraAbs = writeTextFile(
          vault.dir,
          extraRel,
          "# 单篇登记测试\n本文提到 [[单篇登记新概念]] 用于验证 register 契约。\n",
        );
        const extraPreHash = sha256File(extraAbs);
        const regRes = await api.expectSuccess(
          "POST",
          API_PATHS.DOCUMENTS_REGISTER,
          RegisterDocumentResponseSchema,
          { relative_path: extraRel },
        );
        assert.equal(regRes.document.relative_path, extraRel);
        assert.equal(regRes.document.status, "synced");
        assert.equal(regRes.newly_discovered_pending_count, 1);
        assert.equal(sha256File(extraAbs), extraPreHash, "register 严禁改写原始文档");
      },
    );

    // -----------------------------------------------------------------------
    // 0.1.6–0.1.12 Incremental Contract Suite: source_tags, evidence[], append_evidence
    // -----------------------------------------------------------------------
    await runCase(
      "0.1.6-0.1.12 新增契约: GET 文档 source_tags、POST 划词带 evidence、PATCH append_evidence 幂等追加与原文零改动",
      async () => {
        const contractNoteRel = "notes/selection-contract.md";
        const contractNoteAbs = path.join(vault.dir, contractNoteRel);
        fs.writeFileSync(
          contractNoteAbs,
          [
            "---",
            "title: 划词与标签契约笔记",
            "tags:",
            "  - 架构实践",
            "  - 中间件",
            "---",
            "# 划词与标签契约笔记",
            "",
            "本文记录 #高吞吐 下的 顺序写优化 与 零拷贝传输 实践，排除 https://example.com/#anchor 与 `#行内假标签`。",
            "```ts",
            "// #代码块假标签 不应被抽取",
            "```",
            "另一句再次提到 零拷贝机制 用于验证 append_evidence 别名与幂等追加。",
          ].join("\n"),
          "utf8",
        );
        const diskHashBefore = sha256File(contractNoteAbs);

        const reg = await api.expectSuccess(
          "POST",
          API_PATHS.DOCUMENTS_REGISTER,
          RegisterDocumentResponseSchema,
          { relative_path: contractNoteRel },
        );
        const docId = reg.document.id;
        const docContentHash = reg.document.content_hash;

        // 1. GET /api/documents/:id MUST expose filtered source_tags[] (AC-R1-03)
        const docDetailBefore = await api.expectSuccess(
          "GET",
          apiPathHelpers.documentById(docId),
          DocumentDetailResponseSchema,
        );
        const tags = docDetailBefore.source_tags ?? [];
        assert.deepEqual(tags, ["架构实践", "中间件", "高吞吐"]);

        // 2. POST /api/concepts with optional evidence[] (AC-R3-02)
        const createdFromSelection = await api.expectSuccess(
          "POST",
          API_PATHS.CONCEPTS,
          ConceptWriteResponseSchema,
          {
            name: "顺序写优化",
            summary: "利用磁盘顺序追加写替代随机写以显著提升 I/O 吞吐。",
            key_points: ["避免磁头寻道与随机块重写开销"],
            tags: ["架构实践"],
            evidence: [
              {
                document_id: docId,
                relative_path: contractNoteRel,
                content_hash: docContentHash,
                locator: "L9",
                excerpt: "本文记录 #高吞吐 下的 顺序写优化 与 零拷贝传输 实践",
              },
            ],
          },
        );
        const createdId = createdFromSelection.concept.id;
        assert.equal(createdFromSelection.concept.evidence.length, 1);
        assert.equal(createdFromSelection.concept.evidence[0]?.locator, "L9");

        // Duplicate name 422 message MUST be clear single-domain suffix guidance (ADR-029)
        const dupErr = await api.expectError("POST", API_PATHS.CONCEPTS, 422, {
          name: "顺序写优化",
          summary: "同名碰撞验证",
          key_points: ["验证清晰提示文案"],
        });
        assert.ok(dupErr.error.message.includes("区分后缀"));
        assert.ok(!dupErr.error.message.includes("同知识域"));

        // 3. PATCH /api/concepts/:id with append_evidence + idempotent deduplication (AC-R3-02)
        const appendPayload = {
          document_id: docId,
          relative_path: contractNoteRel,
          content_hash: docContentHash,
          locator: "L13",
          excerpt: "另一句再次提到 零拷贝机制 用于验证 append_evidence 别名与幂等追加。",
        };
        const patchedOnce = await api.expectSuccess(
          "PATCH",
          apiPathHelpers.conceptById(createdId),
          ConceptWriteResponseSchema,
          {
            name: "顺序写优化",
            aliases: ["零拷贝机制"],
            summary: createdFromSelection.concept.summary,
            key_points: createdFromSelection.concept.key_points,
            tags: createdFromSelection.concept.tags,
            properties: createdFromSelection.concept.properties,
            append_evidence: appendPayload,
            expected_file_sha256: createdFromSelection.file_sha256,
          },
        );
        assert.equal(patchedOnce.concept.evidence.length, 2, "append_evidence 必须追加第二条出处");
        assert.ok(patchedOnce.concept.aliases.includes("零拷贝机制"));

        // Repeat exact same append_evidence -> MUST deduplicate idempotently
        const patchedTwice = await api.expectSuccess(
          "PATCH",
          apiPathHelpers.conceptById(createdId),
          ConceptWriteResponseSchema,
          {
            name: "顺序写优化",
            aliases: patchedOnce.concept.aliases,
            summary: patchedOnce.concept.summary,
            key_points: patchedOnce.concept.key_points,
            tags: patchedOnce.concept.tags,
            properties: patchedOnce.concept.properties,
            append_evidence: appendPayload,
            expected_file_sha256: patchedOnce.file_sha256,
          },
        );
        assert.equal(
          patchedTwice.concept.evidence.length,
          2,
          "重复追加相同 document_id+locator 的 append_evidence 必须幂等去重",
        );

        // Document detail MUST reflect evidence-backed concept on L9 & L13 while source .md stays byte-for-byte untouched!
        const docDetailAfter = await api.expectSuccess(
          "GET",
          apiPathHelpers.documentById(docId),
          DocumentDetailResponseSchema,
        );
        const mentioned = docDetailAfter.mentioned_concepts.find((m) => m.id === createdId);
        assert.ok(mentioned, "划词创建并关联的概念必须出现在文档 mentioned_concepts 中");
        assert.equal(mentioned.match_source, "evidence");
        assert.deepEqual(mentioned.evidence_lines, [9, 13]);
        assert.equal(
          sha256File(contractNoteAbs),
          diskHashBefore,
          "划词新建与 append_evidence 全程严禁改写原始 .md 文件",
        );
      },
    );
  } finally {
    await server?.stop();
    vault.cleanup();
    fs.rmSync(externalTempDir, { recursive: true, force: true });
  }

  const passed = results.filter((r) => r.passed).length;
  const failed = results.length - passed;
  console.log(`\n=== API E2E 完成: ${passed} passed, ${failed} failed ===`);
  return { passed, failed, results };
}

// Run when executed directly via `tsx tests/e2e/api-e2e.ts`
const isMain =
  process.argv[1] !== undefined &&
  path.resolve(process.argv[1]) === path.resolve(import.meta.filename);

if (isMain) {
  runApiE2E()
    .then(({ failed }) => {
      process.exit(failed === 0 ? 0 : 1);
    })
    .catch((err) => {
      console.error("[FATAL] API E2E 运行器异常退出:", err);
      process.exit(1);
    });
}
