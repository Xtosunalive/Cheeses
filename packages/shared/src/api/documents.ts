import { z } from "zod";
import {
  DocumentSyncStatusSchema,
  DomainColorSchema,
  SourceDocumentSchema,
  WikilinkOccurrenceSchema,
} from "../entities.js";

// POST /api/documents/:id/acknowledge
export const AcknowledgeDocumentResponseSchema = z.strictObject({
  document: SourceDocumentSchema,
});
export type AcknowledgeDocumentResponse = z.infer<typeof AcknowledgeDocumentResponseSchema>;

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

export const DocumentDetailResponseSchema = z.strictObject({
  document: SourceDocumentSchema,
  content_markdown: z.string(),
  wikilinks: z.array(WikilinkOccurrenceSchema),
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
