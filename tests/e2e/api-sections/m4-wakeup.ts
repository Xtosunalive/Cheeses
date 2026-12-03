import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import {
  API_PATHS,
  ConceptDetailResponseSchema,
  ConceptWakeupResponseSchema,
  ConceptWriteResponseSchema,
  ListDocumentsResponseSchema,
  ScanLibraryResponseSchema,
  apiPathHelpers,
} from "../../../packages/shared/src/index.js";
import { ApiClient, type CaseRunner } from "../api-e2e-context.js";
import {
  type IsolatedServerHandle,
  createIsolatedVault,
  sha256File,
  startIsolatedServer,
  writeTextFile,
} from "../fixtures.js";

/** 剧本 7 / AC-R4-05：FTS5 反向唤醒（GET /api/concepts/:id/wakeup）+ 采纳（PATCH append_evidence）API E2E。 */
export async function runM4WakeupSuite(runCase: CaseRunner): Promise<void> {
  await runCase(
    "M4 段 10: FTS5 反向唤醒 —— 排除已证据绑定与 wikilink 已指向文档、采纳后复查不再建议、原始 .md 字节零改动、未知概念 404",
    async () => {
      const vault = createIsolatedVault();
      let server: IsolatedServerHandle | undefined;
      try {
        server = await startIsolatedServer({ vaultDir: vault.dir });
        const api = new ApiClient(server.baseUrl, vault);

        // 文档 A：双链指向概念且将作为初始证据绑定；文档 C：仅双链指向（验证 wikilink 排除规则）；
        // 文档 B：纯文本提及别名「死信队列」（唯一应被建议唤醒的历史文档）。
        const noteRelA = "notes/wakeup-bound.md";
        const noteRelB = "notes/wakeup-history.md";
        const noteRelC = "notes/wakeup-linked.md";
        writeTextFile(
          vault.dir,
          noteRelA,
          ["# 唤醒绑定文档", "", "设计评审时确认 [[死信队列]] 的接入位置。", ""].join("\n"),
        );
        const noteLinesB = [
          "# 唤醒历史草稿",
          "",
          "早期架构草稿里已经讨论过 死信队列 的雏形与降级策略。",
          "",
        ];
        writeTextFile(vault.dir, noteRelB, noteLinesB.join("\n"));
        writeTextFile(
          vault.dir,
          noteRelC,
          ["# 唤醒双链文档", "", "另一篇笔记同样链接 [[死信队列]] 用于对照。", ""].join("\n"),
        );
        const diskBefore = new Map(
          [noteRelA, noteRelB, noteRelC].map((rel) => [rel, sha256File(path.join(vault.dir, rel))]),
        );

        await api.expectSuccess("POST", API_PATHS.LIBRARY_SCAN, ScanLibraryResponseSchema);

        const docs = await api.expectSuccess(
          "GET",
          API_PATHS.DOCUMENTS,
          ListDocumentsResponseSchema,
        );
        const docIdsByRel = new Map(docs.items.map((d) => [d.relative_path, d.id]));
        const docAId = docIdsByRel.get(noteRelA);
        const docAHash = docs.items.find((d) => d.relative_path === noteRelA)?.content_hash;
        assert.ok(docAId, "文档 A（wakeup-bound.md）必须已入池");
        assert.ok(docAHash, "文档 A 必须携带 content_hash 供证据绑定");

        // 建概念：仅带文档 A 的初始证据
        const concept = await api.expectSuccess(
          "POST",
          API_PATHS.CONCEPTS,
          ConceptWriteResponseSchema,
          {
            name: "死信队列",
            aliases: ["DLQ"],
            summary: "消费失败消息的隔离与重放通道。",
            key_points: ["达到重试上限后转入独立主题"],
            evidence: [
              {
                document_id: docAId!,
                relative_path: noteRelA,
                content_hash: docAHash!,
                locator: "L3",
                excerpt: "设计评审时确认 [[死信队列]] 的接入位置。",
              },
            ],
          },
        );
        const conceptId = concept.concept.id;

        // 未知概念 -> 404
        await api.expectError(
          "GET",
          apiPathHelpers.conceptWakeupById("00000000-0000-4000-8000-999999999999"),
          404,
        );

        // 首次唤醒：只建议文档 B（A 已证据绑定、C 的 wikilink 已指向概念）
        const wake1 = await api.expectSuccess(
          "GET",
          apiPathHelpers.conceptWakeupById(conceptId),
          ConceptWakeupResponseSchema,
        );
        assert.equal(wake1.concept_id, conceptId);
        assert.equal(wake1.name, "死信队列");
        assert.deepEqual(
          wake1.suggestions.map((s) => s.relative_path),
          [noteRelB],
          "反向唤醒必须只建议纯文本提及的文档 B，排除已绑定的 A 与已双链的 C",
        );
        const suggestionB = wake1.suggestions[0]!;
        assert.match(suggestionB.locator, /^L\d+$/);
        assert.ok(suggestionB.excerpt.includes("死信队列"));

        // 采纳：PATCH append_evidence（与前端「收录此出处」同一接口接缝）
        const docBHash = docs.items.find((d) => d.relative_path === noteRelB)?.content_hash;
        assert.ok(docBHash, "文档 B 必须携带 content_hash 供采纳绑定");
        const detailBeforeAdopt = await api.expectSuccess(
          "GET",
          apiPathHelpers.conceptById(conceptId),
          ConceptDetailResponseSchema,
        );
        const adopted = await api.expectSuccess(
          "PATCH",
          apiPathHelpers.conceptById(conceptId),
          ConceptWriteResponseSchema,
          {
            name: concept.concept.name,
            aliases: concept.concept.aliases,
            summary: concept.concept.summary,
            key_points: concept.concept.key_points,
            tags: concept.concept.tags,
            properties: concept.concept.properties,
            append_evidence: {
              document_id: suggestionB.document_id,
              relative_path: suggestionB.relative_path,
              content_hash: docBHash!,
              locator: suggestionB.locator,
              excerpt: suggestionB.excerpt,
            },
            expected_file_sha256: detailBeforeAdopt.file_sha256,
          },
        );
        assert.equal(adopted.concept.evidence.length, 2, "采纳后 evidence[] 必须新增文档 B 出处");

        // 复查：采纳后文档 B 不再出现在建议列表
        const wake2 = await api.expectSuccess(
          "GET",
          apiPathHelpers.conceptWakeupById(conceptId),
          ConceptWakeupResponseSchema,
        );
        assert.deepEqual(
          wake2.suggestions.map((s) => s.relative_path),
          [],
          "采纳后复查反向唤醒必须不再建议文档 B",
        );

        // 全程原始 .md 字节零改动
        for (const [rel, before] of diskBefore.entries()) {
          assert.equal(
            sha256File(path.join(vault.dir, rel)),
            before,
            `反向唤醒与采纳全程严禁改写原始笔记 ${rel}`,
          );
        }
      } finally {
        await server?.stop();
        vault.cleanup();
      }
    },
  );
}
