import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import {
  API_PATHS,
  ConceptWriteResponseSchema,
  GraphResponseSchema,
  ListConceptsResponseSchema,
  ListDocumentsResponseSchema,
  PendingConceptDetailResponseSchema,
  RejectConceptResponseSchema,
  ScanLibraryResponseSchema,
  SystemStatusResponseSchema,
  apiPathHelpers,
  conceptFingerprint,
} from "../../../packages/shared/src/index.js";
import {
  type CaseRunner,
  type GoldenContext,
  assertCheesesIndexOnly,
  assertNoByteIdenticalNoteCopies,
} from "../api-e2e-context.js";
import { sha256File } from "../fixtures.js";

export async function runGoldenScenario1(runCase: CaseRunner, ctx: GoldenContext): Promise<void> {
  const { api, vault, state, preScanSnapshots } = ctx;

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
      const docs = await api.expectSuccess("GET", API_PATHS.DOCUMENTS, ListDocumentsResponseSchema);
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
      state.kafkaDocId = kafkaDoc.id;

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
        state.kafkaDocId,
        "重复扫描同一路径不应重置文档 UUID",
      );

      // Verify original notes are byte-for-byte untouched (AC-R1-02)
      for (const [relPath, snap] of preScanSnapshots.entries()) {
        const currentBytes = fs.readFileSync(path.join(vault.dir, relPath));
        assert.equal(
          Buffer.compare(currentBytes, snap.bytes),
          0,
          `原始文档 ${relPath} 磁盘字节被意外修改`,
        );
        assert.equal(sha256File(path.join(vault.dir, relPath)), snap.sha256);
      }
      // 0.2: .cheeses/ 仅允许派生索引（index.sqlite 及 -wal/-shm），严禁任何 .md 副本（contract 06 §五）
      assertCheesesIndexOnly(vault, "剧本 1 首次扫描后");
      // 库内绝不能出现与原始笔记逐字节相同的副本
      assertNoByteIdenticalNoteCopies(vault, ["notes/kafka.md"], "剧本 1 首次扫描后");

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
      state.dlqConceptId = confirmed.concept.id;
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

      // Graph node MUST directly expose summary + key_points + properties + first_evidence without opening body (AC-R5-01)
      const graphAfterConfirm = await api.expectSuccess(
        "GET",
        API_PATHS.GRAPH,
        GraphResponseSchema,
      );
      const dlqNode = graphAfterConfirm.nodes.find((n) => n.id === state.dlqConceptId);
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
}
