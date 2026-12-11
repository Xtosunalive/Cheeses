import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  API_PATHS,
  ConceptWriteResponseSchema,
  DocumentDetailResponseSchema,
  type DocumentTreeNode,
  MAX_SOURCE_FILE_BYTES,
  ScanLibraryResponseSchema,
  apiPathHelpers,
} from "../../../packages/shared/src/index.js";
import type { CaseRunner, GoldenContext } from "../api-e2e-context.js";
import { getDocumentsTreeViaApi, scanLibraryViaApi } from "../fixtures.js";

/** 递归收集三层树全部节点（目录 + 文件）。 */
function flattenTreeNodes(nodes: readonly DocumentTreeNode[]): DocumentTreeNode[] {
  const out: DocumentTreeNode[] = [];
  const walk = (list: readonly DocumentTreeNode[]): void => {
    for (const node of list) {
      out.push(node);
      if (node.children) {
        walk(node.children);
      }
    }
  };
  walk(nodes);
  return out;
}

/**
 * M5（ADR-039）红队安全边界迁移说明（断言强度不得低于 0.1 register 面）：
 * - 旧 `POST /api/documents/register` 与 `GET /api/documents` 平铺列表已废除（零兼容层，
 *   铁律 6）→ 二者必须 404，任何以「路径当身份」的旧写入口彻底消失；
 * - 绝对路径 / `..` 穿越 / 隐藏目录 / 系统目录语义迁移到 `DOCUMENT_BY_ID` 与
 *   `DOCUMENT_ACKNOWLEDGE` 的 id 解析面：恶意 id 一律 404 NOT_FOUND，绝不 200；
 * - 产物/系统目录与超限、越界符号链接文件迁移到「扫描排除 → tree 永不入池」面（EC-05）；
 * - 全部请求经 ApiClient / fixtures 辅助自带 assertNoPathLeakage 红线。
 */
export async function runSecurityBoundarySuite(
  runCase: CaseRunner,
  ctx: GoldenContext,
): Promise<void> {
  const { api, vault, baseUrl } = ctx;
  const externalTempDir = fs.mkdtempSync(path.join(os.tmpdir(), "cheeses-e2e-outside-"));
  const externalNotePath = path.join(externalTempDir, "outside.md");
  fs.writeFileSync(externalNotePath, "# Outside Vault\n[[越界外部概念]]\n", "utf8");

  await runCase(
    "红队安全边界(M5): 旧 register/documents 404、恶意文档 id 404、越界符号链接与系统产物目录永不入池",
    async () => {
      try {
        // 1. 废除接口（ADR-039 零兼容层）：POST register 与 GET 平铺列表必须 404，
        //    绝不允许任何以 relative_path 为入参的写/读旁路复活。
        await api.expectError(
          "POST",
          "/api/documents/register",
          404,
          { relative_path: "notes/anything.md" },
          "NOT_FOUND",
        );
        await api.expectError("GET", "/api/documents", 404, undefined, "NOT_FOUND");

        // 2. 恶意文档 id 面（绝对路径 / ../ 穿越 / 隐藏与系统目录路径）：
        //    GET DOCUMENT_BY_ID 与 POST DOCUMENT_ACKNOWLEDGE 必须统一 404 NOT_FOUND，
        //    绝不把路径当文档身份解析，也绝不沿路径读盘。
        //    注：绝对路径 id 用合成路径探测（语义等价）；已观察到的「服务端把原始 id
        //    原样回显进 404 文案」属输入回显卫生问题，已单独上报裁决，不在此放宽红线。
        const hostileIds = [
          "../outside.md",
          "/outside-vault/absolute/evil.md",
          ".obsidian/workspace.md",
          "ontology/ontology.yaml",
          "concepts/Apache-Kafka.md",
          "../../etc/passwd",
        ];
        for (const hostile of hostileIds) {
          await api.expectError(
            "GET",
            apiPathHelpers.documentById(hostile),
            404,
            undefined,
            "NOT_FOUND",
          );
          await api.expectError(
            "POST",
            apiPathHelpers.documentAcknowledge(hostile),
            404,
            undefined,
            "NOT_FOUND",
          );
        }

        // 3. 库内符号链接逃逸到库外：扫描必须跳过（realpath 沙箱），tree 永不入池（EC-05）
        const beforePollution = await getDocumentsTreeViaApi(baseUrl, vault);
        const symlinkRel = "notes/escape-link.md";
        let symlinkCreated = false;
        try {
          fs.symlinkSync(externalNotePath, path.join(vault.dir, symlinkRel));
          symlinkCreated = true;
        } catch (err) {
          if (process.platform !== "win32" || (err as NodeJS.ErrnoException).code !== "EPERM") {
            throw err;
          }
        }
        const oversizedRel = "notes/oversized-11mb.md";
        fs.writeFileSync(
          path.join(vault.dir, oversizedRel),
          Buffer.alloc(MAX_SOURCE_FILE_BYTES + 2048, "a"),
        );
        try {
          await api.expectSuccess("POST", API_PATHS.LIBRARY_SCAN, ScanLibraryResponseSchema);
          const treeAfterPollution = await getDocumentsTreeViaApi(baseUrl, vault);
          const pollutedPaths = new Set(
            flattenTreeNodes(treeAfterPollution.tree).map((n) => n.path),
          );
          if (symlinkCreated) {
            assert.ok(
              !pollutedPaths.has(symlinkRel),
              "越界符号链接文件扫描时必须跳过，绝不得入池（沙箱红线）",
            );
          }
          assert.ok(
            !pollutedPaths.has(oversizedRel),
            "超过 10MB 的文件扫描时必须跳过，不得入池（EC-05）",
          );
          assert.ok(
            !treeAfterPollution.items.some(
              (d) => d.relative_path === symlinkRel || d.relative_path === oversizedRel,
            ),
            "汇总表 items 同样不得出现越界符号链接与超限文件",
          );
          assert.equal(
            treeAfterPollution.total,
            beforePollution.total,
            "越界/超限文件不得改变 total 计数",
          );
        } finally {
          fs.rmSync(path.join(vault.dir, symlinkRel), { force: true });
          fs.rmSync(path.join(vault.dir, oversizedRel), { force: true });
        }

        // 4. 系统产物目录与非 .md 永不入池（EC-05 / AC-R1-01）：seeds 已放置
        //    .obsidian/ .git/ ontology/ 与 notes/raw-log.txt，tree 全树与 items 必须零出现。
        await api.expectSuccess("POST", API_PATHS.LIBRARY_SCAN, ScanLibraryResponseSchema);
        const tree = await getDocumentsTreeViaApi(baseUrl, vault);
        const forbiddenPrefixes = ["concepts/", "ontology/", ".git/", ".obsidian/", ".cheeses/"];
        for (const node of flattenTreeNodes(tree.tree)) {
          assert.ok(
            !forbiddenPrefixes.some((prefix) => node.path.startsWith(prefix)),
            `三层树严禁出现系统产物目录节点: ${node.path}`,
          );
        }
        for (const item of tree.items) {
          assert.ok(
            !forbiddenPrefixes.some((prefix) => item.relative_path.startsWith(prefix)),
            `汇总表严禁出现系统产物目录文档: ${item.relative_path}`,
          );
          assert.ok(
            item.relative_path.toLowerCase().endsWith(".md"),
            `非 .md 文件严禁入池: ${item.relative_path}`,
          );
        }
        assert.ok(
          !tree.items.some((d) => d.relative_path === "notes/raw-log.txt"),
          "非 .md 文件不得入池",
        );
        // 概念页（concepts/Apache-Kafka.md）不得作为原始文档回流进池
        assert.ok(
          !tree.items.some((d) => d.relative_path.startsWith("concepts/")),
          "concepts/ 概念页严禁作为 SourceDocument 入池",
        );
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
  const { api, vault, baseUrl } = ctx;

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
      const writtenBytes = fs.readFileSync(contractNoteAbs);

      // M5（ADR-039）：register 已废，入池唯一通道 = 同步入池（watcher 自动或校准扫描）。
      // 主金库关闭 watcher（见 api-e2e.ts 序列），此处用校准扫描等效入池。
      await scanLibraryViaApi(baseUrl);
      const tree = await getDocumentsTreeViaApi(baseUrl, vault);
      const contractDoc = tree.items.find((d) => d.relative_path === contractNoteRel);
      assert.ok(contractDoc, "同步入池后 tree 必须包含 notes/selection-contract.md");
      assert.equal(contractDoc.status, "synced");
      const docId = contractDoc.id;
      const docContentHash = contractDoc.content_hash;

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

      // M6 (ADR-038): Duplicate name MUST NOT hard-block with 422; instead succeeds with short-ID
      // filename and returns structured duplicate_warning listing existing homonyms.
      const dupCreated = await api.expectSuccess(
        "POST",
        API_PATHS.CONCEPTS,
        ConceptWriteResponseSchema,
        {
          name: "顺序写优化",
          summary: "同名碰撞验证（M6 软提醒放行）",
          key_points: ["验证短 ID 防撞与软提醒返回"],
        },
      );
      const dupShortId = dupCreated.concept.id.replace(/-/g, "").slice(0, 8);
      assert.ok(
        dupCreated.concept.note_path.endsWith(`-${dupShortId}.md`),
        `同名概念应使用 8 位短 ID 防撞文件名，实际为 ${dupCreated.concept.note_path}`,
      );
      assert.ok(
        dupCreated.duplicate_warning?.existing_concepts.some((c) => c.id === createdId),
        "同名放行响应应包含 duplicate_warning 列出既有同名概念",
      );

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
      const bytesAfter = fs.readFileSync(contractNoteAbs);
      assert.equal(
        Buffer.compare(bytesAfter, writtenBytes),
        0,
        "划词新建与 append_evidence 全程严禁改写原始 .md 文件",
      );
    },
  );
}
