import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import {
  API_PATHS,
  ConceptDetailResponseSchema,
  ConceptWriteResponseSchema,
  GraphResponseSchema,
  ListConceptsResponseSchema,
  ScanLibraryResponseSchema,
  apiPathHelpers,
} from "../../../packages/shared/src/index.js";
import type { CaseRunner, GoldenContext } from "../api-e2e-context.js";
import {
  INITIAL_KAFKA_CONCEPT_ID,
  INITIAL_KAFKA_FREE_BODY,
  INITIAL_KAFKA_NOTE_PATH,
} from "../fixtures.js";

export async function runGoldenScenario5(runCase: CaseRunner, ctx: GoldenContext): Promise<void> {
  const { api, vault, state } = ctx;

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
      state.kafkaCurrentFileSha = kafkaDetail.file_sha256;

      await api.expectError("PATCH", apiPathHelpers.conceptById(INITIAL_KAFKA_CONCEPT_ID), 422, {
        name: "Apache Kafka",
        summary: kafkaDetail.concept.summary,
        key_points: kafkaDetail.concept.key_points,
        expected_file_sha256: state.kafkaCurrentFileSha,
        free_body_markdown: "企图通过 PATCH 覆写自由正文区",
      });

      // Part B': 要点选填（ADR-096）—— PATCH 清空要点合法：`## 要点` 标题保留、原要点行移除，
      // `## 说明与思考` 仍逐字节不变（空要点同样走区块级替换）
      const cleared = await api.expectSuccess(
        "PATCH",
        apiPathHelpers.conceptById(INITIAL_KAFKA_CONCEPT_ID),
        ConceptWriteResponseSchema,
        {
          name: "Apache Kafka",
          summary: kafkaDetail.concept.summary,
          key_points: [],
          expected_file_sha256: state.kafkaCurrentFileSha,
        },
      );
      assert.deepEqual(cleared.concept.key_points, [], "PATCH 清空要点后 key_points 应为空数组");
      assert.notEqual(cleared.file_sha256, state.kafkaCurrentFileSha);
      state.kafkaCurrentFileSha = cleared.file_sha256;
      const diskAfterClear = fs.readFileSync(kafkaConceptAbs, "utf8");
      assert.ok(diskAfterClear.includes("## 要点"), "清空要点后磁盘仍保留 ## 要点 标题");
      for (const kp of kafkaDetail.concept.key_points) {
        assert.ok(!diskAfterClear.includes(`- ${kp}`), `原要点 "${kp}" 必须从磁盘移除`);
      }
      const freeBodyIndexAfterClear = diskAfterClear.indexOf("## 说明与思考");
      assert.ok(freeBodyIndexAfterClear >= 0, "清空要点后磁盘必须保留 ## 说明与思考 标题");
      assert.equal(
        diskAfterClear.slice(freeBodyIndexAfterClear).replace(/\n+$/, ""),
        INITIAL_KAFKA_FREE_BODY,
        "清空要点后，## 说明与思考 必须逐字节完全不变",
      );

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
          expected_file_sha256: state.kafkaCurrentFileSha,
        },
      );
      assert.notEqual(patched.file_sha256, state.kafkaCurrentFileSha);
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
}
