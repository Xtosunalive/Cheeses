import { z } from "zod";
import {
  DocumentSyncStatusSchema,
  DomainColorSchema,
  SourceDocumentSchema,
  WikilinkOccurrenceSchema,
} from "../entities.js";
import { KnowledgePackSchema } from "../evidence.js";

// POST /api/documents/:id/acknowledge
export const AcknowledgeDocumentResponseSchema = z.strictObject({
  document: SourceDocumentSchema,
});
export type AcknowledgeDocumentResponse = z.infer<typeof AcknowledgeDocumentResponseSchema>;

/**
 * v3.7 W5（UI-R21-01 / UI-R22-01 / knowledge.pack）：按读者动态构造的「对照原文」只读
 * 知识包查询。`start_line`/`end_line` 同时提供时只聚合含该原段对应证据记录的组
 * （搜索原段右栏），省略时聚合含本文任一原段的组（文档引用折叠区）。
 */
export const DocumentEvidencePackQuerySchema = z.strictObject({
  start_line: z.coerce.number().int().min(1).optional(),
  end_line: z.coerce.number().int().min(1).optional(),
});
export type DocumentEvidencePackQuery = z.infer<typeof DocumentEvidencePackQuerySchema>;

/**
 * v3.9 W3（ADR-129 / AC-R2-13）：按文档 ID 与 1-based 行号只读查询所属原段已就绪的 L0 摘要
 * （响应复用 `ContextLayerSummarySchema`，零新增 AI 写路由、零额外调模）。
 */
export const DocumentSummaryAtLineQuerySchema = z.strictObject({
  line: z.coerce.number().int().min(1),
});
export type DocumentSummaryAtLineQuery = z.infer<typeof DocumentSummaryAtLineQuerySchema>;

export const DocumentEvidencePackResponseSchema = z.strictObject({
  pack: KnowledgePackSchema,
  /**
   * UI-R9-01「整理失败」：仅本人（Owner / local-only）可为 true——当前文档最近一次自动
   * 整理作业以失败收场（含启动中断）。非本人恒为 false（不外泄本人作业状态）；不携带
   * 失败原因、其他文档或模型信息。零组时界面据此提示「整理失败」并就近重试。
   */
  organize_failed: z.boolean(),
});
export type DocumentEvidencePackResponse = z.infer<typeof DocumentEvidencePackResponseSchema>;

// GET /api/documents/tree (contract 07 §2.2: 文档源 → 目录 → .md 三层钻取树)
// ADR-039：旧 GET /api/documents 平铺列表接口与 POST /api/documents/register 已于 M5 废除，
// 由本 tree 接口与实时监听取代（零兼容层，铁律 6）。
export const DocumentsTreeQuerySchema = z.strictObject({
  source_root: z.string().optional(),
  dir_path: z.string().optional(),
  drifted_only: z.union([z.boolean(), z.enum(["true", "false"])]).optional(),
  include_blacklisted: z.union([z.boolean(), z.enum(["true", "false"])]).optional(),
  q: z.string().optional(),
});
export type DocumentsTreeQuery = z.infer<typeof DocumentsTreeQuerySchema>;

export interface DocumentTreeNode {
  name: string;
  path: string;
  kind: "dir" | "file";
  document_id?: string;
  status?: "synced" | "drifted";
  /** 是否命中目录黑名单（ontology.yaml#ignore_paths），供前端 Dropdown 态与图标。 */
  blacklisted?: boolean;
  /** 实际命中的黑名单规则前缀（嵌套子目录继承父目录规则时用于精确移除，避免 404）。 */
  blacklist_rule_prefix?: string;
  /** 系统级只读 PII 标记（ADR-056：隐私保护开启时扫描自动附加，关闭时保留已有标记）。 */
  pii_tagged?: boolean;
  /** 命中敏感类别脱敏摘要（仅类别与次数，不含原文）。 */
  pii_hit_summary?: string;
  /** v3.0 M22：最近一次 AI 发现失败的简明中文原因（成功重试或未失败时省略）。 */
  discovery_error?: string;
  children?: DocumentTreeNode[];
}

export const DocumentTreeNodeSchema: z.ZodType<DocumentTreeNode> = z.lazy(() =>
  z.strictObject({
    name: z.string(),
    path: z.string(),
    kind: z.enum(["dir", "file"]),
    document_id: z.string().optional(),
    status: DocumentSyncStatusSchema.optional(),
    blacklisted: z.boolean().optional(),
    blacklist_rule_prefix: z.string().optional(),
    pii_tagged: z.boolean().optional(),
    pii_hit_summary: z.string().optional(),
    discovery_error: z.string().optional(),
    children: z.array(DocumentTreeNodeSchema).optional(),
  }),
);

export const DocumentListItemSchema = SourceDocumentSchema.extend({
  concepts_count: z.number().int().min(0),
  pending_count: z.number().int().min(0),
  // 契约 07 §2.2：`GET /api/documents/tree` 附文档逻辑归属域列表（ADR-049 计算态）。
  // optional：enricher 未注册/未计算时省略（消费侧按空列表处理）。
  resolved_domain_ids: z.array(z.string()).optional(),
  pii_tagged: z.boolean().optional(),
  pii_hit_summary: z.string().optional(),
  /** v3.0 M22：最近一次 AI 发现失败的简明中文原因与时间（未失败时省略）。 */
  discovery_error: z.string().optional(),
  discovery_error_at: z.string().optional(),
});
export type DocumentListItem = z.infer<typeof DocumentListItemSchema>;

export const DocumentsTreeResponseSchema = z.strictObject({
  tree: z.array(DocumentTreeNodeSchema),
  items: z.array(DocumentListItemSchema),
  total: z.number().int().min(0),
  drifted_count: z.number().int().min(0),
});
export type DocumentsTreeResponse = z.infer<typeof DocumentsTreeResponseSchema>;

export const DocumentMentionedConceptSchema = z.strictObject({
  kind: z.enum(["certified", "pending"]),
  id: z.string().optional(),
  pending_key: z.string().optional(),
  name: z.string(),
  summary: z.string().optional(),
  locator: z.string(),
  excerpt: z.string(),
  lines: z.array(z.number().int().positive()).optional(),
  matched_targets: z.array(z.string()).optional(),
  match_source: z.enum(["wikilink", "evidence"]).optional(),
  evidence_lines: z.array(z.number().int().positive()).optional(),
  /**
   * v2.0 M18（R18 / 剧本 21 ②）：certified 提及的确认人用户 id（pending 提及缺省/null）
   * ——划词 ≥2 同名候选选项的消歧锚点 id（与既有消歧 id 字段同形态，仅 id、零组织数据
   * 复制），供前端客户端联表 `GET /api/org/users` 展示「姓名（部门 · 角色）」。
   */
  created_by_user_id: z.string().min(1).nullable().optional(),
});
export type DocumentMentionedConcept = z.infer<typeof DocumentMentionedConceptSchema>;

const DocumentLineBindingSchema = z.strictObject({
  kind: z.enum(["certified", "pending"]),
  concept_id: z.string().optional(),
  pending_key: z.string().optional(),
  name: z.string(),
  summary: z.string().optional(),
  match_source: z.enum(["wikilink", "evidence"]),
  matched_terms: z.array(z.string()),
});
export type DocumentLineBinding = z.infer<typeof DocumentLineBindingSchema>;

const DocumentAmbiguousCandidateSchema = z.strictObject({
  id: z.string().min(1),
  name: z.string().min(1),
  summary: z.string(),
});

const DocumentAmbiguousWikilinkSchema = z.strictObject({
  line: z.number().int().positive(),
  target: z.string().min(1),
  candidates: z.array(DocumentAmbiguousCandidateSchema).min(2),
});
export type DocumentAmbiguousWikilink = z.infer<typeof DocumentAmbiguousWikilinkSchema>;

// --- v1.3（ADR-073）：文档详情逐域命中来源明细与 AI 策略裁决投影 ---

/**
 * 逐域命中来源明细（`domain-resolution.ts` 剥离授权裁决后返回）：`detail` 为可读依据
 * （如 `#架构`、`软件工程管理/`、挂载来源概念名），前端收进 Tooltip（契约 07 §三.9）。
 */
export const DocumentDomainReasonSchema = z.strictObject({
  kind: z.enum(["linked_doc", "linked_dir", "source_tag", "concept_ref"]),
  detail: z.string(),
});
export type DocumentDomainReason = z.infer<typeof DocumentDomainReasonSchema>;

/** 文档纯主题归属的逐域条目（`GET /api/documents/:id` 新增，默认域兜底也如实返回）。 */
export const DocumentResolvedDomainSchema = z.strictObject({
  id: z.string().min(1),
  name: z.string().min(1),
  color: DomainColorSchema,
  is_default: z.boolean(),
  reasons: z.array(DocumentDomainReasonSchema).min(1),
});
export type DocumentResolvedDomain = z.infer<typeof DocumentResolvedDomainSchema>;

/**
 * 该文档在 `ai.interactive`（云端模型口径）下的统一策略裁决投影：前端据此预告
 * 「AI 发现」直通 / 就地单次确认（confirm）/ 黑名单硬拦截（deny），零过期缓存。
 */
export const AiPolicyDecisionSchema = z.strictObject({
  decision: z.enum(["allow", "confirm", "deny"]),
  reasons: z.array(z.string()),
});
export type AiPolicyDecision = z.infer<typeof AiPolicyDecisionSchema>;

export const DocumentLinkKindSchema = z.enum(["wikilink", "markdown"]);
export type DocumentLinkKind = z.infer<typeof DocumentLinkKindSchema>;

export const DocumentLinkSubpathKindSchema = z.enum(["heading", "block"]);
export type DocumentLinkSubpathKind = z.infer<typeof DocumentLinkSubpathKindSchema>;

export const DocumentLinkResolutionStatusSchema = z.enum(["resolved", "ambiguous", "unresolved"]);
export type DocumentLinkResolutionStatus = z.infer<typeof DocumentLinkResolutionStatusSchema>;

/** M36：当前文档正文内解析出的自然链接（双链 + 本地相对 Markdown 链接）。 */
export const DocumentResolvedLinkSchema = z.strictObject({
  link_kind: DocumentLinkKindSchema,
  line: z.number().int().min(1),
  column: z.number().int().min(1),
  offset: z.number().int().min(0),
  raw_target: z.string().min(1),
  display_text: z.string().nullable(),
  status: DocumentLinkResolutionStatusSchema,
  target_document_id: z.string().min(1).nullable(),
  target_relative_path: z.string().min(1).nullable(),
  target_title: z.string().nullable(),
  target_line: z.number().int().min(1).nullable(),
  subpath_kind: DocumentLinkSubpathKindSchema.nullable(),
  subpath: z.string().nullable(),
  target_subpath_missing: z.boolean(),
});
export type DocumentResolvedLink = z.infer<typeof DocumentResolvedLinkSchema>;

export const DocumentReferencesDirectionSchema = z.enum(["incoming", "outgoing"]);
export type DocumentReferencesDirection = z.infer<typeof DocumentReferencesDirectionSchema>;

// GET /api/documents/:id/references?direction=incoming|outgoing&limit=&cursor=
export const DocumentReferencesQuerySchema = z.strictObject({
  direction: DocumentReferencesDirectionSchema,
  limit: z.coerce.number().int().min(1).max(50).optional().default(20),
  cursor: z.string().min(1).optional(),
});
export type DocumentReferencesQuery = z.infer<typeof DocumentReferencesQuerySchema>;

export const DocumentReferenceOccurrenceSchema = z.strictObject({
  link_kind: DocumentLinkKindSchema,
  source_line: z.number().int().min(1),
  source_column: z.number().int().min(1),
  source_offset: z.number().int().min(0),
  raw_target: z.string().min(1),
  display_text: z.string().nullable(),
  excerpt: z.string(),
  subpath_kind: DocumentLinkSubpathKindSchema.nullable(),
  subpath: z.string().nullable(),
  target_line: z.number().int().min(1).nullable(),
  target_subpath_missing: z.boolean(),
});
export type DocumentReferenceOccurrence = z.infer<typeof DocumentReferenceOccurrenceSchema>;

export const DocumentReferenceGroupSchema = z.strictObject({
  document_id: z.string().min(1),
  relative_path: z.string().min(1),
  title: z.string(),
  dir_path: z.string(),
  author_user_id: z.string().min(1).nullable().optional(),
  occurrences: z.array(DocumentReferenceOccurrenceSchema).min(1),
});
export type DocumentReferenceGroup = z.infer<typeof DocumentReferenceGroupSchema>;

export const DocumentReferencesResponseSchema = z.strictObject({
  document_id: z.string().min(1),
  direction: DocumentReferencesDirectionSchema,
  document_count: z.number().int().min(0),
  occurrence_count: z.number().int().min(0),
  items: z.array(DocumentReferenceGroupSchema),
  next_cursor: z.string().nullable(),
  cursor_invalidated: z.boolean().optional(),
});
export type DocumentReferencesResponse = z.infer<typeof DocumentReferencesResponseSchema>;

export const DocumentDetailResponseSchema = z.strictObject({
  document: SourceDocumentSchema,
  content_markdown: z.string(),
  wikilinks: z.array(WikilinkOccurrenceSchema),
  /** M36：正文自然链接（双链 + 本地相对 Markdown 链接）及其可读目标定位。 */
  document_links: z.array(DocumentResolvedLinkSchema).optional(),
  mentioned_concepts: z.array(DocumentMentionedConceptSchema),
  line_bindings: z.record(z.string(), z.array(DocumentLineBindingSchema)).optional(),
  ambiguous_wikilinks: z.array(DocumentAmbiguousWikilinkSchema).optional(),
  source_tags: z.array(z.string()).optional(),
  pii_tagged: z.boolean().optional(),
  pii_hit_summary: z.string().optional(),
  /** v3.0 M22：本文最近一次 AI 发现失败的简明中文原因（成功重试或未失败时省略）。 */
  discovery_error: z.string().optional(),
  discovery_error_at: z.string().optional(),
  // v1.3 新增（ADR-073）：逐域来源明细 + 统一策略裁决，必须反映最新本体与策略（零缓存）。
  resolved_domains: z.array(DocumentResolvedDomainSchema),
  ai_policy_decision: AiPolicyDecisionSchema,
});
export type DocumentDetailResponse = z.infer<typeof DocumentDetailResponseSchema>;
