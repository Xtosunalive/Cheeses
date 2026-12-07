import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import {
  API_PATHS,
  AcknowledgeDocumentResponseSchema,
  ConceptDetailResponseSchema,
  ConceptWriteResponseSchema,
  DocumentDetailResponseSchema,
  GraphResponseSchema,
  ListConceptsResponseSchema,
  RebuildIndexResponseSchema,
  ScanLibraryResponseSchema,
  SystemStatusResponseSchema,
  apiPathHelpers,
} from "../../../packages/shared/src/index.js";
import type { CaseRunner, GoldenContext } from "../api-e2e-context.js";
import { getDocumentsTreeViaApi } from "../fixtures.js";

export async function runGoldenScenarios34(runCase: CaseRunner, ctx: GoldenContext): Promise<void> {
  await runGoldenScenario3(runCase, ctx);
  await runGoldenScenario4(runCase, ctx);
}

async function runGoldenScenario3(runCase: CaseRunner, ctx: GoldenContext): Promise<void> {
  const { api, baseUrl, vault, state } = ctx;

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

      const driftedDocs = await getDocumentsTreeViaApi(baseUrl, vault, { drifted_only: true });
      assert.equal(driftedDocs.items.length, 1);
      assert.equal(driftedDocs.items[0]?.id, state.kafkaDocId);
      assert.equal(driftedDocs.items[0]?.status, "drifted");
      assert.notEqual(driftedDocs.items[0]?.content_hash, driftedDocs.items[0]?.acknowledged_hash);

      // Inspect document detail view API
      const docDetail = await api.expectSuccess(
        "GET",
        apiPathHelpers.documentById(state.kafkaDocId),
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
        apiPathHelpers.documentAcknowledge(state.kafkaDocId),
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
        apiPathHelpers.documentAcknowledge(state.kafkaDocId),
        AcknowledgeDocumentResponseSchema,
      );
    },
  );
}

async function runGoldenScenario4(runCase: CaseRunner, ctx: GoldenContext): Promise<void> {
  const { api, baseUrl, vault, state } = ctx;

  await runCase(
    "剧本 4: 删除 notes/draft.md 自动清退且保概念 → 删除概念页级联清悬空边 → 重建不复活 + 改哈希允许重提示",
    async () => {
      // First confirm 临时草稿概念 (only evidenced in notes/draft.md)
      //（要点选填 `ADR-096`：确认时不填要点，实证 0 要点候选可直接转正）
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
          key_points: [],
        },
      );
      state.draftConceptId = confirmedDraft.concept.id;
      assert.deepEqual(
        confirmedDraft.concept.key_points,
        [],
        "确认候选不填要点时 key_points 应为空数组",
      );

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

      const docsAfterDel = await getDocumentsTreeViaApi(baseUrl, vault);
      assert.ok(
        !docsAfterDel.items.some((d) => d.relative_path === "notes/draft.md"),
        "文档树汇总表不得再包含已删文档 notes/draft.md",
      );

      const draftConceptDetail = await api.expectSuccess(
        "GET",
        apiPathHelpers.conceptById(state.draftConceptId),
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
      // 前置护栏：剧本 2 提前中断时 D 的路径为空，直接 unlink 会打到库根目录并以 EPERM 掩盖真实失败
      assert.ok(
        state.conceptDNotePath,
        "前置缺失：概念 D 尚未由剧本 2 创建（见剧本 2 的失败项），无法验证删除概念页级联清悬空边",
      );
      fs.unlinkSync(path.join(vault.dir, state.conceptDNotePath));
      const scanAfterConceptDel = await api.expectSuccess(
        "POST",
        API_PATHS.LIBRARY_SCAN,
        ScanLibraryResponseSchema,
      );
      assert.deepEqual(
        scanAfterConceptDel.auto_removed_concepts,
        [state.conceptDNotePath],
        "删除概念页后 auto_removed_concepts 必须准确记录被删除的概念文档路径",
      );
      assert.deepEqual(
        scanAfterConceptDel.auto_removed_docs,
        [],
        "删除概念页不得混入 auto_removed_docs 普通文档列表",
      );
      assert.ok(
        scanAfterConceptDel.auto_cleaned_relations.some((r) => r.id === state.relationKafkaToDId),
        `删除概念 D 后 scan 必须自动级联清理悬空关系 ${state.relationKafkaToDId}`,
      );

      await api.expectError("GET", apiPathHelpers.conceptById(state.conceptDId), 404);
      const graphAfterConceptDel = await api.expectSuccess(
        "GET",
        API_PATHS.GRAPH,
        GraphResponseSchema,
      );
      assert.equal(graphAfterConceptDel.edges.length, 1);
      assert.equal(graphAfterConceptDel.edges[0]?.id, state.relationKafkaToDlqId);

      // Verify relations.yaml on disk no longer references deleted concept D
      const relationsYamlText = fs.readFileSync(
        path.join(vault.dir, "ontology/relations.yaml"),
        "utf8",
      );
      assert.ok(
        !relationsYamlText.includes(state.conceptDId),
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
        apiPathHelpers.conceptById(state.dlqConceptId),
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
}
