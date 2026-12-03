import assert from "node:assert/strict";
import {
  API_PATHS,
  ConceptWriteResponseSchema,
  ScanLibraryResponseSchema,
  SearchResponseSchema,
} from "../../../packages/shared/src/index.js";
import { ApiClient, type CaseRunner } from "../api-e2e-context.js";
import {
  type IsolatedServerHandle,
  type IsolatedVault,
  createIsolatedVault,
  startIsolatedServer,
  writeTextFile,
} from "../fixtures.js";

/** 剧本 7 / AC-R5-03 / AC-R2-06：⌘K 聚合搜索 API（GET /api/search）层 E2E。 */
export async function runM4SearchSuite(runCase: CaseRunner): Promise<void> {
  await runCase(
    "M4 段 9: ⌘K 聚合搜索 API —— 自由属性值/中文子串/别名/文档正文命中、limit 生效与空 q 422",
    async () => {
      // 独立空库：搜索段不依赖剧本 1-5 的主库状态，保证命中集合完全确定
      const vault = createIsolatedVault();
      let server: IsolatedServerHandle | undefined;
      try {
        server = await startIsolatedServer({ vaultDir: vault.dir });
        const api = new ApiClient(server.baseUrl, vault);

        // --- Seed: 1 note with the CJK substring phrase + 5 certified concepts via Command ---
        const phraseLine = "大模型按 token 切分词元，词元是训练语料的最小处理单位。";
        const noteLines = [
          "---",
          "title: 大模型基础笔记",
          "---",
          "# 大模型基础笔记",
          "",
          "本节记录推理引擎与文本切分的基础实践。",
          phraseLine,
          "",
        ];
        writeTextFile(vault.dir, "notes/llm-basics.md", noteLines.join("\n"));
        const expectedPhraseLineNo = noteLines.indexOf(phraseLine) + 1;

        await api.expectSuccess("POST", API_PATHS.LIBRARY_SCAN, ScanLibraryResponseSchema);

        const jwt = await api.expectSuccess(
          "POST",
          API_PATHS.CONCEPTS,
          ConceptWriteResponseSchema,
          {
            name: "JSON Web Token",
            aliases: ["JWT"],
            summary: "跨服务无状态鉴权的签名令牌机制。",
            key_points: ["由头部、载荷与签名三段组成"],
            properties: { 规范编号: "RFC 7519" },
          },
        );
        const tokenizer = await api.expectSuccess(
          "POST",
          API_PATHS.CONCEPTS,
          ConceptWriteResponseSchema,
          {
            name: "分词器",
            aliases: ["tokenizer"],
            summary: "把连续文本切成可计算单元的基础组件。",
            key_points: [phraseLine],
          },
        );
        const groupA = await createGroupedConcept(api, "星轨阁观测台");
        const groupB = await createGroupedConcept(api, "星轨阁档案馆");
        const groupC = await createGroupedConcept(api, "星轨阁天文台");

        const search = async (query: string, limit?: number) => {
          const params = new URLSearchParams({ q: query });
          if (limit !== undefined) {
            params.set("limit", String(limit));
          }
          return api.expectSuccess(
            "GET",
            `${API_PATHS.SEARCH}?${params.toString()}`,
            SearchResponseSchema,
          );
        };

        // 1. Free-property value hit (RFC 7519 类，AC-R2-06 / 剧本 7)
        const propHit = await search("RFC 7519");
        const propConcept = propHit.concepts.find((c) => c.id === jwt.concept.id);
        assert.ok(propConcept, "自由属性值 RFC 7519 必须命中 JSON Web Token 概念");
        assert.equal(propConcept.match_field, "property");
        assert.ok(
          propConcept.snippet.includes("RFC 7519"),
          `属性命中 snippet 应包含属性值，实际: ${propConcept.snippet}`,
        );

        // 2. CJK substring hit: 「词元」命中「大模型按 token 切分词元」（unicode61 不切 CJK，需分段写索引）
        const cjkHit = await search("词元");
        const cjkConcept = cjkHit.concepts.find((c) => c.id === tokenizer.concept.id);
        assert.ok(cjkConcept, "中文子串「词元」必须命中分词器概念要点");
        assert.equal(cjkConcept.match_field, "key_points");
        assert.ok(cjkConcept.snippet.includes("切分词元"));

        // 3. Document body hit for the same CJK substring (with L<n> locator + original-text snippet)
        const bodyDoc = cjkHit.documents.find((d) => d.relative_path === "notes/llm-basics.md");
        assert.ok(bodyDoc, "文档正文中的「切分词元」必须被聚合搜索命中");
        assert.equal(bodyDoc.locator, `L${expectedPhraseLineNo}`);
        assert.ok(bodyDoc.snippet.includes("切分词元"));

        // 4. Alias hit
        const aliasHit = await search("tokenizer");
        const aliasConcept = aliasHit.concepts.find((c) => c.id === tokenizer.concept.id);
        assert.ok(aliasConcept, "别名 tokenizer 必须命中分词器概念");
        assert.equal(aliasConcept.match_field, "alias");

        // 5. limit 生效：默认（20）返回全部 3 个同族概念；limit=2 / 1 精确截断
        const allGroup = await search("星轨阁");
        assert.deepEqual(
          allGroup.concepts.map((c) => c.id).sort(),
          [groupA, groupB, groupC].sort(),
          "默认 limit 下 3 个星轨阁概念必须全部命中",
        );
        const limited2 = await search("星轨阁", 2);
        assert.equal(limited2.concepts.length, 2, "limit=2 必须把概念命中截断到 2 条");
        const limited1 = await search("星轨阁", 1);
        assert.equal(limited1.concepts.length, 1, "limit=1 必须把概念命中截断到 1 条");

        // 6. 空 q / 缺 q / 超界 limit -> 422 VALIDATION_ERROR（SearchQuerySchema .strict()）
        await api.expectError("GET", `${API_PATHS.SEARCH}?q=`, 422, undefined, "VALIDATION_ERROR");
        await api.expectError("GET", API_PATHS.SEARCH, 422, undefined, "VALIDATION_ERROR");
        const tooLarge = new URLSearchParams({ q: "星轨阁", limit: "51" });
        await api.expectError(
          "GET",
          `${API_PATHS.SEARCH}?${tooLarge.toString()}`,
          422,
          undefined,
          "VALIDATION_ERROR",
        );
      } finally {
        await server?.stop();
        vault.cleanup();
      }
    },
  );
}

async function createGroupedConcept(api: ApiClient, name: string): Promise<string> {
  const created = await api.expectSuccess("POST", API_PATHS.CONCEPTS, ConceptWriteResponseSchema, {
    name,
    summary: `${name} 的专属档案条目。`,
    key_points: [`${name} 归档于专属馆藏分区`],
  });
  return created.concept.id;
}
