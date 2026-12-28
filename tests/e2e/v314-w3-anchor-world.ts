import fs from "node:fs";
import path from "node:path";
import {
  API_PATHS,
  ConceptDetailResponseSchema,
  DEFAULT_DOMAIN_ID,
  type DocumentsTreeResponse,
  DocumentsTreeResponseSchema,
  DomainWriteResponseSchema,
  ListConceptsResponseSchema,
  McpGetConceptEvidenceOutputSchema,
  McpGetSourceExcerptOutputSchema,
  McpTokenCreatedResponseSchema,
  type SearchResponse,
  SearchResponseSchema,
  UpdateAccessPolicyResponseSchema,
} from "../../packages/shared/src/index.js";
import {
  type IsolatedFullStackHandle,
  createConceptViaApi,
  fetchConceptDetailViaApi,
  getDocumentsTreeViaApi,
  scanLibraryViaApi,
  writeTextFile,
} from "./fixtures.js";
import { McpHttpClient } from "./mcp-http-client.js";

export const UNIQUE_EXCERPT = "订单支付成功后系统会自动发送通知邮件。";
const DUPLICATE_EXCERPT = "每周一上午十点召开项目例会。";
const REWRITTEN_EXCERPT = "客户反馈需要在两个工作日内处理完毕。";
const DELETED_EXCERPT = "历史数据归档保留最近三年记录。";

export interface FullChainWorld {
  readonly authDomainId: string;
  readonly sourceId: string;
  readonly uniqueId: string;
  readonly duplicateId: string;
  readonly rewrittenId: string;
}

async function requestJson<T>(
  baseUrl: string,
  routePath: string,
  parse: (value: unknown) => T,
  init?: { method?: "GET" | "POST" | "PATCH"; body?: unknown },
): Promise<T> {
  const res = await fetch(`${baseUrl}${routePath}`, {
    method: init?.method ?? "GET",
    headers: init?.body === undefined ? undefined : { "content-type": "application/json" },
    body: init?.body === undefined ? undefined : JSON.stringify(init.body),
    signal: AbortSignal.timeout(20_000),
  });
  const raw = await res.text();
  if (!res.ok) throw new Error(`${init?.method ?? "GET"} ${routePath}: HTTP ${res.status} ${raw}`);
  return parse(JSON.parse(raw));
}

export async function seedFullChainWorld(stack: IsolatedFullStackHandle): Promise<FullChainWorld> {
  writeTextFile(
    stack.vault.dir,
    "notes/consistency.md",
    ["# 项目协作笔记", "", UNIQUE_EXCERPT, DUPLICATE_EXCERPT, REWRITTEN_EXCERPT, ""].join("\n"),
  );
  writeTextFile(
    stack.vault.dir,
    "notes/removed-source.md",
    ["# 数据管理笔记", "", DELETED_EXCERPT, ""].join("\n"),
  );
  await scanLibraryViaApi(stack.apiBaseUrl);
  const before = await getDocumentsTreeViaApi(stack.apiBaseUrl, stack.vault);
  const source = before.items.find((doc) => doc.relative_path === "notes/consistency.md");
  const doomed = before.items.find((doc) => doc.relative_path === "notes/removed-source.md");
  if (!source || !doomed) throw new Error("示例样本笔记必须入池");

  const domain = await requestJson(
    stack.apiBaseUrl,
    API_PATHS.DOMAINS,
    DomainWriteResponseSchema.parse,
    { method: "POST", body: { name: "定位示例域", color: "sky" } },
  );
  await requestJson(
    stack.apiBaseUrl,
    API_PATHS.SETTINGS_ACCESS_POLICY,
    UpdateAccessPolicyResponseSchema.parse,
    {
      method: "PATCH",
      body: { mcp_exposure: { allowed_domain_ids: [domain.domain.id] } },
    },
  );

  const createConcept = async (name: string, locator: string, excerpt: string, docId: string) => {
    const created = await createConceptViaApi(stack.apiBaseUrl, {
      name,
      summary: `${name}相关的业务概念说明。`,
      key_points: ["按原文内容定位引用", "来源异常时保留提示"],
      domain_ids: [domain.domain.id],
      evidence: [
        {
          document_id: docId,
          relative_path: docId === doomed.id ? "notes/removed-source.md" : "notes/consistency.md",
          content_hash: docId === doomed.id ? doomed.content_hash : source.content_hash,
          locator,
          excerpt,
        },
      ],
    });
    return created.concept.id;
  };

  const uniqueId = await createConcept("实时定位", "L3", UNIQUE_EXCERPT, source.id);
  const duplicateId = await createConcept("重复来源", "L4", DUPLICATE_EXCERPT, source.id);
  const rewrittenId = await createConcept("内容已变更", "L5", REWRITTEN_EXCERPT, source.id);
  await createConcept("来源已删除", "L3", DELETED_EXCERPT, doomed.id);
  if (uniqueId === DEFAULT_DOMAIN_ID) throw new Error("概念 ID 不应等于默认知识域 ID");

  writeTextFile(
    stack.vault.dir,
    "notes/consistency.md",
    [
      "新增前言第一行",
      "新增前言第二行",
      "# 项目协作笔记",
      "",
      UNIQUE_EXCERPT,
      DUPLICATE_EXCERPT,
      DUPLICATE_EXCERPT,
      "彻底改写后的新表达。",
      "",
    ].join("\n"),
  );
  fs.rmSync(path.join(stack.vault.dir, "notes/removed-source.md"));
  await scanLibraryViaApi(stack.apiBaseUrl);
  return {
    authDomainId: domain.domain.id,
    sourceId: source.id,
    uniqueId,
    duplicateId,
    rewrittenId,
  };
}

async function assertShiftedReadSide(
  stack: IsolatedFullStackHandle,
  world: FullChainWorld,
): Promise<void> {
  const afterTree: DocumentsTreeResponse = DocumentsTreeResponseSchema.parse(
    await requestJson(
      stack.apiBaseUrl,
      `${API_PATHS.DOCUMENTS_TREE}?drifted_only=true`,
      (value) => value,
    ),
  );
  expectTreeIds(afterTree, world.sourceId);

  const detail = ConceptDetailResponseSchema.parse(
    await fetchConceptDetailViaApi(stack.apiBaseUrl, world.uniqueId),
  );
  if (detail.freshness !== "fresh" || detail.evidence[0]?.resolved_locator !== "L5") {
    throw new Error("概念详情必须唯一锚定到 L5");
  }

  const search: SearchResponse = SearchResponseSchema.parse(
    await requestJson(
      stack.apiBaseUrl,
      `${API_PATHS.SEARCH}?q=${encodeURIComponent(UNIQUE_EXCERPT)}&limit=20`,
      (value) => value,
    ),
  );
  if (search.documents.find((hit) => hit.id === world.sourceId)?.locator !== "L5") {
    throw new Error("搜索结果必须使用实时投影的新行号");
  }
}

function expectTreeIds(tree: DocumentsTreeResponse, sourceId: string): void {
  if (JSON.stringify(tree.items.map((doc) => doc.id)) !== JSON.stringify([sourceId])) {
    throw new Error("文首插行重扫后必须只剩目标样本待同步");
  }
}

async function assertMcpAnchoring(
  stack: IsolatedFullStackHandle,
  world: FullChainWorld,
): Promise<void> {
  const token = await requestJson(
    stack.apiBaseUrl,
    API_PATHS.MCP_TOKENS,
    McpTokenCreatedResponseSchema.parse,
    { method: "POST", body: { name: "定位只读令牌", scoped_domain_ids: [world.authDomainId] } },
  );
  const mcp = new McpHttpClient(stack.apiBaseUrl, token.token, stack.vault);
  await mcp.initialize();
  const evidence = McpGetConceptEvidenceOutputSchema.parse(
    await mcp.callTool("get_concept_evidence", { concept_id: world.uniqueId }),
  );
  if (evidence.status !== "FOUND" || evidence.evidence[0]?.resolved_locator !== "L5") {
    throw new Error("MCP 证据必须透出唯一锚定的新行号");
  }
  const excerpt = McpGetSourceExcerptOutputSchema.parse(
    await mcp.callTool("get_source_excerpt", {
      concept_id: world.uniqueId,
      document_id: world.sourceId,
      locator: "L5",
    }),
  );
  if (
    excerpt.status !== "FOUND" ||
    excerpt.resolved_locator !== "L5" ||
    excerpt.line !== 5 ||
    excerpt.freshness !== "fresh"
  ) {
    throw new Error("MCP 回源必须按新行号返回且不误报漂移");
  }
}

export async function verifyWarningsAfterSync(
  stack: IsolatedFullStackHandle,
  world: FullChainWorld,
): Promise<void> {
  const concepts = ListConceptsResponseSchema.parse(
    await requestJson(stack.apiBaseUrl, `${API_PATHS.CONCEPTS}?status=certified`, (value) => value),
  );
  const freshnessById = new Map(concepts.items.map((card) => [card.id, card.freshness]));
  if (freshnessById.get(world.uniqueId) !== "fresh") throw new Error("唯一句同步后必须保持正常");
  if (freshnessById.get(world.duplicateId) !== "source_changed") {
    throw new Error("重复句同步后必须继续亮灯");
  }
  if (freshnessById.get(world.rewrittenId) !== "source_changed") {
    throw new Error("改写句同步后必须继续亮灯");
  }

  const duplicate = ConceptDetailResponseSchema.parse(
    await fetchConceptDetailViaApi(stack.apiBaseUrl, world.duplicateId),
  );
  if (duplicate.evidence[0]?.resolved_locator !== undefined) {
    throw new Error("重复句不得自动锚定");
  }
  const deleted = concepts.items.find((card) => card.name === "来源已删除");
  if (deleted?.freshness !== "source_deleted") throw new Error("删除来源必须继续亮红灯");
}

export async function verifyApiAndMcpAnchoring(
  stack: IsolatedFullStackHandle,
  world: FullChainWorld,
): Promise<void> {
  await assertShiftedReadSide(stack, world);
  await assertMcpAnchoring(stack, world);
}
