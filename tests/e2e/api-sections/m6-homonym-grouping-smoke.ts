import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import {
  API_PATHS,
  ConceptDetailResponseSchema,
  ConceptWriteResponseSchema,
  DEFAULT_DOMAIN_ID,
  DocumentDetailResponseSchema,
  DocumentsTreeResponseSchema,
  ListConceptsResponseSchema,
  RebuildIndexResponseSchema,
  ScanLibraryResponseSchema,
  SearchResponseSchema,
  SystemStatusResponseSchema,
  apiPathHelpers,
} from "../../../packages/shared/src/index.js";
import { ApiClient, type CaseRunner } from "../api-e2e-context.js";
import {
  type IsolatedServerHandle,
  createIsolatedVault,
  patchWatcherViaApi,
  startIsolatedServer,
} from "../fixtures.js";

function writeVaultFile(vaultDir: string, relPath: string, content: string): void {
  const abs = path.join(vaultDir, relPath);
  fs.mkdirSync(path.dirname(abs), { recursive: true });
  fs.writeFileSync(abs, content, "utf8");
}

/**
 * M6 专项 API E2E（剧本 9 + 200 篇脱敏笔记轻量冒烟验证，AC-R2-05 / AC-R3-03/04 / AC-R5-05/06 / AC-R7-06）。
 */
export async function runM6HomonymGroupingSmokeSuite(runCase: CaseRunner): Promise<void> {
  await runCase(
    "M6 段 13①: 剧本 9 API —— 同文 L5/L20 同名短 ID 共存、双链防重复 pending、3 分组视角投影（groups 必有 + jump）与出处按文档聚合",
    async () => {
      const vault = createIsolatedVault();
      let server: IsolatedServerHandle | undefined;
      try {
        const lines = Array.from({ length: 32 }, (_, idx) => `第 ${idx + 1} 行技术上下文记录。`);
        lines[0] = "# Token 消歧专项笔记";
        lines[4] = "大模型推理按照 token 词元进行子词切分与上下文计费。";
        lines[19] = "接口鉴权请求头携带 token 令牌完成身份合法性校验。";
        lines[29] = "文末未绑定句同时包含 [[token]] 双链与纯文本 token。";
        writeVaultFile(vault.dir, "notes/token-study.md", `${lines.join("\n")}\n`);
        writeVaultFile(vault.dir, "root-summary.md", "# 根摘要\n\n跨目录补充提及 token 词元。\n");

        server = await startIsolatedServer({ vaultDir: vault.dir });
        await patchWatcherViaApi(server.baseUrl, vault, false);
        const api = new ApiClient(server.baseUrl, vault);

        await api.expectSuccess("POST", API_PATHS.LIBRARY_SCAN, ScanLibraryResponseSchema);
        const tree = await api.expectSuccess(
          "GET",
          API_PATHS.DOCUMENTS_TREE,
          DocumentsTreeResponseSchema,
        );
        const tokenDoc = tree.items.find((d) => d.relative_path === "notes/token-study.md");
        const rootDoc = tree.items.find((d) => d.relative_path === "root-summary.md");
        assert.ok(tokenDoc && rootDoc, "两篇初始测试文档必须全部入池");

        // 1) 创建首个 token（词元），绑定 L5 + root-summary.md L3
        const tokenLlm = await api.expectSuccess(
          "POST",
          API_PATHS.CONCEPTS,
          ConceptWriteResponseSchema,
          {
            name: "token",
            summary: "大模型分词与计费的最小文本单元（词元）",
            key_points: ["决定上下文窗口与推理计费粒度"],
            evidence: [
              {
                document_id: tokenDoc.id,
                relative_path: tokenDoc.relative_path,
                content_hash: tokenDoc.content_hash,
                locator: "L5",
                excerpt: lines[4]!,
              },
              {
                document_id: rootDoc.id,
                relative_path: rootDoc.relative_path,
                content_hash: rootDoc.content_hash,
                locator: "L3",
                excerpt: "跨目录补充提及 token 词元。",
              },
            ],
          },
        );
        assert.equal(tokenLlm.concept.note_path, "concepts/token.md");
        assert.equal(tokenLlm.duplicate_warning, undefined);

        // 2) 创建第二个同名 token（令牌），绑定 L20 -> 200 放行 + 短 ID 文件名 + 软提醒
        const tokenAuth = await api.expectSuccess(
          "POST",
          API_PATHS.CONCEPTS,
          ConceptWriteResponseSchema,
          {
            name: "token",
            summary: "请求头中用于身份认证与鉴权的安全凭证（令牌）",
            key_points: ["常通过 Authorization Bearer 传递"],
            evidence: [
              {
                document_id: tokenDoc.id,
                relative_path: tokenDoc.relative_path,
                content_hash: tokenDoc.content_hash,
                locator: "L20",
                excerpt: lines[19]!,
              },
            ],
          },
        );
        const shortId = tokenAuth.concept.id.replace(/-/g, "").slice(0, 8);
        assert.equal(tokenAuth.concept.note_path, `concepts/token-${shortId}.md`);
        assert.equal(tokenAuth.duplicate_warning?.existing_concepts.length, 1);
        assert.equal(tokenAuth.duplicate_warning?.existing_concepts[0]?.id, tokenLlm.concept.id);

        // 3) 创建无来源独立概念，验证 4 维分组独立概念组不漏项
        await api.expectSuccess("POST", API_PATHS.CONCEPTS, ConceptWriteResponseSchema, {
          name: "独立归档概念",
          summary: "手工沉淀、不依附原始文档的概念",
          key_points: ["验证独立概念分组无漏项"],
        });

        // 4) 重扫：[[token]] 绝不重复吐 pending
        const rescan = await api.expectSuccess(
          "POST",
          API_PATHS.LIBRARY_SCAN,
          ScanLibraryResponseSchema,
        );
        assert.equal(rescan.pending_count, 0, "已有活跃同名概念时双链绝不重复吐 pending");

        // 5) 文档详情：L5/L20 按行号精确消歧 + L30 未绑定 [[token]] 进 ambiguous_wikilinks
        const docDetail = await api.expectSuccess(
          "GET",
          apiPathHelpers.documentById(tokenDoc.id),
          DocumentDetailResponseSchema,
        );
        assert.deepEqual(
          docDetail.line_bindings?.L5?.map((b) => b.concept_id),
          [tokenLlm.concept.id],
        );
        assert.deepEqual(
          docDetail.line_bindings?.L20?.map((b) => b.concept_id),
          [tokenAuth.concept.id],
        );
        assert.equal(docDetail.ambiguous_wikilinks?.length, 1);
        assert.equal(docDetail.ambiguous_wikilinks?.[0]?.line, 30);

        // 6) ⌘K 搜索返回两个 token 且各自 snippet 带简介消歧
        const searchRes = await api.expectSuccess(
          "GET",
          `${API_PATHS.SEARCH}?q=token&limit=10`,
          SearchResponseSchema,
        );
        assert.equal(searchRes.concepts.length, 2);
        assert.ok(searchRes.concepts.some((c) => c.snippet.includes("词元")));
        assert.ok(searchRes.concepts.some((c) => c.snippet.includes("令牌")));

        // 7) 概念库分组投影（v1.2 弃平铺收 3 分组视角，groups 必有 + jump 服务端解析）
        const dirList = await api.expectSuccess(
          "GET",
          `${API_PATHS.CONCEPTS}?group_by=dir`,
          ListConceptsResponseSchema,
        );
        assert.equal(dirList.counts.all, 3);
        assert.deepEqual(
          dirList.groups.map((g) => g.label),
          ["根目录", "notes/", "独立概念（无来源文档）"],
        );
        // jump 存在性（契约 06 §5.5.3）：根目录组产空串前缀、notes/ 产目录前缀、特殊组不产
        const rootDirGroup = dirList.groups.find((g) => g.label === "根目录");
        const notesDirGroup = dirList.groups.find((g) => g.label === "notes/");
        const standaloneDirGroup = dirList.groups.find((g) => g.label === "独立概念（无来源文档）");
        assert.deepEqual(rootDirGroup?.jump, { kind: "dir", dir_prefix: "" });
        assert.deepEqual(notesDirGroup?.jump, { kind: "dir", dir_prefix: "notes" });
        assert.equal(standaloneDirGroup?.jump, undefined);

        const fileList = await api.expectSuccess(
          "GET",
          `${API_PATHS.CONCEPTS}?group_by=file`,
          ListConceptsResponseSchema,
        );
        assert.deepEqual(
          fileList.groups.map((g) => g.label),
          ["notes/token-study.md", "root-summary.md", "独立概念（无来源文档）"],
        );
        // 文件组按组键路径反查活文档产 doc_id；特殊组不产
        const tokenFileGroup = fileList.groups.find((g) => g.label === "notes/token-study.md");
        const rootFileGroup = fileList.groups.find((g) => g.label === "root-summary.md");
        const standaloneFileGroup = fileList.groups.find(
          (g) => g.label === "独立概念（无来源文档）",
        );
        assert.equal(tokenFileGroup?.jump?.kind, "file");
        assert.equal(
          tokenFileGroup?.jump?.kind === "file" ? tokenFileGroup.jump.doc_id : "",
          tokenDoc.id,
        );
        assert.equal(
          rootFileGroup?.jump?.kind === "file" ? rootFileGroup.jump.doc_id : "",
          rootDoc.id,
        );
        assert.equal(standaloneFileGroup?.jump, undefined);

        const domainList = await api.expectSuccess(
          "GET",
          `${API_PATHS.CONCEPTS}?group_by=domain`,
          ListConceptsResponseSchema,
        );
        assert.equal(domainList.groups[0]?.label, "默认知识域");
        assert.equal(domainList.groups[0]?.count, 3);
        // 域组（非特殊组）产 domain_id；特殊组（待确认候选）在本夹具无 pending 不出现
        assert.deepEqual(domainList.groups[0]?.jump, {
          kind: "domain",
          domain_id: DEFAULT_DOMAIN_ID,
        });

        // 8) 概念详情出处按文档聚合 + 行号升序
        await api.expectSuccess(
          "PATCH",
          apiPathHelpers.conceptById(tokenAuth.concept.id),
          ConceptWriteResponseSchema,
          {
            name: tokenAuth.concept.name,
            summary: tokenAuth.concept.summary,
            key_points: tokenAuth.concept.key_points,
            append_evidence: {
              document_id: tokenDoc.id,
              relative_path: tokenDoc.relative_path,
              content_hash: tokenDoc.content_hash,
              locator: "L30",
              excerpt: lines[29]!,
            },
            expected_file_sha256: tokenAuth.file_sha256,
          },
        );
        const authDetail = await api.expectSuccess(
          "GET",
          apiPathHelpers.conceptById(tokenAuth.concept.id),
          ConceptDetailResponseSchema,
        );
        assert.equal(authDetail.evidence_by_document?.length, 1);
        assert.deepEqual(
          authDetail.evidence_by_document?.[0]?.items.map((ev) => ev.locator),
          ["L20", "L30"],
        );

        // 9) 删除短 ID 概念页后重建索引，另一同名概念完好无损
        fs.unlinkSync(path.join(vault.dir, tokenAuth.concept.note_path));
        await api.expectSuccess(
          "POST",
          API_PATHS.LIBRARY_REBUILD_INDEX,
          RebuildIndexResponseSchema,
        );
        const remaining = await api.expectSuccess(
          "GET",
          API_PATHS.CONCEPTS,
          ListConceptsResponseSchema,
        );
        assert.equal(
          remaining.items.filter((i) => i.name === "token").length,
          1,
          "删短 ID 概念后仅剩余 1 个同名概念",
        );
      } finally {
        await server?.stop();
        vault.cleanup();
      }
    },
  );

  await runCase(
    "M6 段 13②: 200 篇脱敏笔记轻量冒烟验证 —— 漂移检测 ≤ 2000ms 且 ⌘K 检索 ≤ 200ms (AC-R7-06)",
    async () => {
      const vault = createIsolatedVault();
      let server: IsolatedServerHandle | undefined;
      try {
        const dirs = ["arch", "backend", "frontend", "infra", "product"];
        for (let i = 1; i <= 200; i++) {
          const folder = dirs[(i - 1) % dirs.length]!;
          const num = String(i).padStart(3, "0");
          const specialLine =
            i === 100
              ? "专项检索锚点：QuorumRaftHeartbeatNeedle200 负责验证两百篇库毫秒级召回。"
              : `常规脱敏正文段落 ${num}，讨论分布式缓存、索引一致性与状态机治理。`;
          writeVaultFile(
            vault.dir,
            `${folder}/note-${num}.md`,
            [
              `# 脱敏笔记 ${num}`,
              "",
              `所属分区：${folder}，编号 ${num}。`,
              specialLine,
              `参考主题：模块-${(i % 12) + 1} 与流水线优化实践。`,
              "",
            ].join("\n"),
          );
        }

        server = await startIsolatedServer({ vaultDir: vault.dir });
        const api = new ApiClient(server.baseUrl, vault);

        // 等待初始 200 篇文档全部入池
        const status = await api.expectSuccess(
          "GET",
          API_PATHS.SYSTEM_STATUS,
          SystemStatusResponseSchema,
        );
        assert.equal(status.counts.docs, 200, `期望 200 篇文档入池，实际 ${status.counts.docs}`);

        // 1) ⌘K 全文检索响应 ≤ 200ms（1 次预热 + 5 次实测全部 ≤ 200ms）
        await api.expectSuccess(
          "GET",
          `${API_PATHS.SEARCH}?q=QuorumRaftHeartbeatNeedle200&limit=10`,
          SearchResponseSchema,
        );
        let maxSearchMs = 0;
        for (let round = 0; round < 5; round++) {
          const t0 = performance.now();
          const hit = await api.expectSuccess(
            "GET",
            `${API_PATHS.SEARCH}?q=QuorumRaftHeartbeatNeedle200&limit=10`,
            SearchResponseSchema,
          );
          const elapsed = performance.now() - t0;
          maxSearchMs = Math.max(maxSearchMs, elapsed);
          assert.ok(
            hit.documents.some((d) => d.relative_path.endsWith("note-100.md")),
            "200 篇库 ⌘K 检索必须命中目标脱敏文档 note-100.md",
          );
        }
        assert.ok(
          maxSearchMs <= 200,
          `200 篇库 ⌘K 检索最大耗时 ${maxSearchMs.toFixed(1)}ms 超过 200ms 门槛`,
        );

        // 2) 修改第 100 篇脱敏文档，计时直到 watcher 自动同步检出漂移 ≤ 2000ms
        const targetRel = `${dirs[99 % dirs.length]!}/note-100.md`;
        const targetAbs = path.join(vault.dir, targetRel);
        const driftStart = performance.now();
        fs.appendFileSync(targetAbs, "\n增量修订：验证 200 篇库实时漂移同步耗时。\n", "utf8");

        let driftDetectedMs = Number.POSITIVE_INFINITY;
        while (performance.now() - driftStart <= 2_500) {
          const driftedTree = await api.expectSuccess(
            "GET",
            `${API_PATHS.DOCUMENTS_TREE}?drifted_only=true`,
            DocumentsTreeResponseSchema,
          );
          if (driftedTree.items.some((d) => d.relative_path === targetRel)) {
            driftDetectedMs = performance.now() - driftStart;
            break;
          }
          await new Promise((r) => setTimeout(r, 80));
        }

        assert.ok(
          driftDetectedMs <= 2_000,
          `200 篇库漂移自动检测耗时 ${driftDetectedMs.toFixed(1)}ms 超过 2000ms 门槛`,
        );
        console.log(
          `    [SMOKE 200] docs=200, drift_sync=${driftDetectedMs.toFixed(0)}ms (<=2000ms), search_max=${maxSearchMs.toFixed(1)}ms (<=200ms)`,
        );
      } finally {
        await server?.stop();
        vault.cleanup();
      }
    },
  );
}
