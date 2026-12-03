import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  API_PATHS,
  ConceptWriteResponseSchema,
  DocumentDetailResponseSchema,
  ListDocumentsResponseSchema,
  MAX_SOURCE_FILE_BYTES,
  RegisterDocumentResponseSchema,
  ScanLibraryResponseSchema,
  apiPathHelpers,
} from "../../../packages/shared/src/index.js";
import type { CaseRunner, GoldenContext } from "../api-e2e-context.js";
import { INITIAL_KAFKA_NOTE_PATH, sha256File, writeTextFile } from "../fixtures.js";

export async function runSecurityBoundarySuite(
  runCase: CaseRunner,
  ctx: GoldenContext,
): Promise<void> {
  const { api, vault } = ctx;
  const externalTempDir = fs.mkdtempSync(path.join(os.tmpdir(), "cheeses-e2e-outside-"));
  const externalNotePath = path.join(externalTempDir, "outside.md");
  fs.writeFileSync(externalNotePath, "# Outside Vault\n[[越界外部概念]]\n", "utf8");

  await runCase(
    "红队安全边界: 路径越界/产物目录/符号链接 403、超 10MB 413 与正常 register 不复制原文",
    async () => {
      try {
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
      } finally {
        fs.rmSync(externalTempDir, { recursive: true, force: true });
      }
    },
  );
}

export async function runIncrementalContractSuite(
  runCase: CaseRunner,
  ctx: GoldenContext,
): Promise<void> {
  const { api, vault } = ctx;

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
}
