import { z } from "zod";
import { CertificationSchema } from "../entities.js";

/**
 * M4 contracts for the global floating ⌘K aggregate search (contract 07 §2.2) and the
 * FTS5 reverse wakeup of historical document fragments (AC-R4-05). Both are read-only
 * queries served from the derived SQLite/FTS5 index — never from the YAML/Markdown truth.
 */

/** Canonical evidence locator format, e.g. "L5" / "L20" (contract 06 §五). */
const LocatorSchema = z.string().regex(/^L\d+$/, "行号定位格式应为 L<数字>（如 L5）");

export const SearchScopeSchema = z.enum(["all", "documents", "concepts"]);
export type SearchScope = z.infer<typeof SearchScopeSchema>;

// GET /api/search?q=&limit=&scope=&cursor=
export const SearchQuerySchema = z.strictObject({
  q: z.string().trim().min(1, "搜索关键词不能为空"),
  limit: z.coerce
    .number()
    .int()
    .min(1, "limit 不能小于 1")
    .max(50, "limit 不能大于 50")
    .optional()
    .default(20),
  /** M35：按类别独立续读（缺省 / "all" 保持 ⌘K 聚合短列表与工作台首屏行为）。 */
  scope: SearchScopeSchema.optional(),
  /** M35：绑定库 ID、读者、查询词、类别与索引批次的不透明游标（不含本机路径）。 */
  cursor: z.string().min(1).optional(),
});
export type SearchQuery = z.infer<typeof SearchQuerySchema>;

const SearchMatchFieldSchema = z.enum([
  "name",
  "alias",
  "summary",
  "key_points",
  "tag",
  "property",
]);

export const SearchConceptHitSchema = z.strictObject({
  id: z.string().min(1),
  pending_key: z.string().min(1).optional(),
  name: z.string().min(1),
  aliases: z.array(z.string()),
  certification: CertificationSchema,
  summary: z.string(),
  snippet: z.string(),
  match_field: SearchMatchFieldSchema,
  note_path: z.string(),
  /**
   * v2.0 M18（R18 / 剧本 21 ②）：消歧锚点用户 ID——certified 概念命中取
   * `created_by_user_id`（确认人，无归属为 null），待确认候选命中取归属作者
   * `owner_user_id`。供前端按 `姓名（部门 · 角色）` 客户端联表 `GET /api/org/users` 消歧。
   */
  owner_user_id: z.string().min(1).nullable().optional(),
});

export type SearchConceptHit = z.infer<typeof SearchConceptHitSchema>;

export const SearchDocumentHitSchema = z.strictObject({
  id: z.string().min(1),
  source_root: z.string().min(1),
  relative_path: z.string().min(1),
  title: z.string(),
  snippet: z.string(),
  locator: LocatorSchema.optional(),
  /** v2.0 M18（R18 / 剧本 21 ②）：文档归属作者用户 ID（无主为 null），仅供消歧联表。 */
  author_user_id: z.string().min(1).nullable().optional(),
});
export type SearchDocumentHit = z.infer<typeof SearchDocumentHitSchema>;

export const SearchResponseSchema = z.strictObject({
  concepts: z.array(SearchConceptHitSchema),
  documents: z.array(SearchDocumentHitSchema),
  /** M35：文档类别下一页不透明游标（无更多时为 null；旧调用方可忽略）。 */
  documents_next_cursor: z.string().nullable().optional(),
  /** M35：当前读者权限过滤后的可见文档命中总数。 */
  documents_total: z.number().int().min(0).optional(),
  /** M35：概念类别下一页不透明游标（无更多时为 null）。 */
  concepts_next_cursor: z.string().nullable().optional(),
  /** M35：当前读者权限过滤后的可见概念（已确认 + 候选）命中总数。 */
  concepts_total: z.number().int().min(0).optional(),
  /** M35：游标因切库/换读者/索引或权限变化失效时置 true，提示前端重查。 */
  cursor_invalidated: z.boolean().optional(),
});
export type SearchResponse = z.infer<typeof SearchResponseSchema>;

// GET /api/concepts/:id/wakeup
export const WakeupSuggestionSchema = z.strictObject({
  document_id: z.string().min(1),
  source_root: z.string().min(1),
  relative_path: z.string().min(1),
  title: z.string(),
  locator: LocatorSchema,
  excerpt: z.string(),
});
export type WakeupSuggestion = z.infer<typeof WakeupSuggestionSchema>;

export const ConceptWakeupResponseSchema = z.strictObject({
  concept_id: z.string().min(1),
  name: z.string().min(1),
  suggestions: z.array(WakeupSuggestionSchema),
});
export type ConceptWakeupResponse = z.infer<typeof ConceptWakeupResponseSchema>;
