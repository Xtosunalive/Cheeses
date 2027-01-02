import { z } from "zod";
import { EvidenceFreshnessStatusSchema } from "./concept-freshness.js";
import { PassageSearchDegradedReasonSchema } from "./passages.js";

/**
 * v3.15（ADR-135 / AC-R10-19 / UI-R10-06）：AI 证据记忆只读编排工具 `search_memory` 共享契约。
 * 硬边界：
 * - 每张证据卡必传 `concept_id` 与 `concept_name`（禁止缺字段、单边 `null` 或空串）；
 * - `recall_route = "concept"` 时两者必为非空字符串，且检索状态恒为 `exact`、`degraded_reason = null`；
 * - `recall_route = "passage"` 时仅复用经概念读门校验的可见、已确认归属，否则双 `null`；
 * - `degraded_reason` 仅在 `retrieval_status === "degraded"` 时非空，并与 `recall_route` 同层透出。
 */

export const McpMemoryRecallRouteSchema = z.enum(["concept", "passage"]);
export type McpMemoryRecallRoute = z.infer<typeof McpMemoryRecallRouteSchema>;

export const McpMemoryRetrievalStatusSchema = z.enum(["exact", "exact_and_semantic", "degraded"]);
export type McpMemoryRetrievalStatus = z.infer<typeof McpMemoryRetrievalStatusSchema>;

export const McpSearchMemoryInputSchema = z.strictObject({
  query: z.string().trim().min(1, "搜索词不能为空"),
  limit: z.number().int().min(1).max(20).optional().default(10),
  correlation_id: z.string().optional(),
});
export type McpSearchMemoryInput = z.infer<typeof McpSearchMemoryInputSchema>;

/**
 * v3.16（AC-R10-21 / ADR-136）：Web 端仅 Owner 只读综合记忆预览请求体。
 * `scoped_domain_ids` 缺省时沿用当前已保存全局开放域；显式传入 `[]` 时按 0 知识域
 * 纯目录原段令牌作用域预览（概念读门恒返 0 概念，仅返 `passage_exposure` 已开放目录原段）。
 */
export const McpPreviewMemoryRequestSchema = z.strictObject({
  query: z.string().trim().min(1, "试查关键词不能为空"),
  limit: z.number().int().min(1).max(20).optional().default(10),
  scoped_domain_ids: z.array(z.string().min(1)).optional(),
});
export type McpPreviewMemoryRequest = z.infer<typeof McpPreviewMemoryRequestSchema>;

function isNonEmptyString(value: string | null): value is string {
  return typeof value === "string" && value.trim().length > 0;
}

export const McpMemoryRouteStatusSchema = z
  .strictObject({
    recall_route: McpMemoryRecallRouteSchema,
    retrieval_status: McpMemoryRetrievalStatusSchema,
    degraded_reason: PassageSearchDegradedReasonSchema.nullable(),
  })
  .superRefine((val, ctx) => {
    if (val.recall_route === "concept" && val.retrieval_status !== "exact") {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["retrieval_status"],
        message: "concept 路由检索状态必须为 exact",
      });
    }
    if (val.retrieval_status === "degraded" && val.degraded_reason === null) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["degraded_reason"],
        message: "降级状态必须提供非空 degraded_reason",
      });
    }
    if (val.retrieval_status !== "degraded" && val.degraded_reason !== null) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["degraded_reason"],
        message: "非降级状态 degraded_reason 必须为 null",
      });
    }
  });
export type McpMemoryRouteStatus = z.infer<typeof McpMemoryRouteStatusSchema>;

export const McpMemoryEvidenceCardSchema = z
  .strictObject({
    recall_route: McpMemoryRecallRouteSchema,
    concept_id: z.string().nullable(),
    concept_name: z.string().nullable(),
    document_id: z.string().min(1),
    relative_path: z.string().min(1),
    locator: z.string().min(1),
    resolved_locator: z.string().min(1).optional(),
    start_line: z.number().int().min(1),
    end_line: z.number().int().min(1),
    excerpt: z.string(),
    truncated: z.boolean(),
    freshness: EvidenceFreshnessStatusSchema,
    retrieval_status: McpMemoryRetrievalStatusSchema,
    degraded_reason: PassageSearchDegradedReasonSchema.nullable(),
    content_trust: z.literal("untrusted_source_excerpt"),
    source_type: z.literal("user_note"),
  })
  .superRefine((card, ctx) => {
    if (card.end_line < card.start_line) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["end_line"],
        message: "end_line 不能小于 start_line",
      });
    }
    if (card.concept_id !== null && !isNonEmptyString(card.concept_id)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["concept_id"],
        message: "concept_id 不能使用空串占位",
      });
    }
    if (card.concept_name !== null && !isNonEmptyString(card.concept_name)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["concept_name"],
        message: "concept_name 不能使用空串占位",
      });
    }
    const hasId = card.concept_id !== null;
    const hasName = card.concept_name !== null;
    if (card.recall_route === "concept") {
      if (!hasId || !hasName) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["concept_id"],
          message: "recall_route=concept 时 concept_id 与 concept_name 必须均为非空字符串",
        });
      }
      if (card.retrieval_status !== "exact") {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["retrieval_status"],
          message: "recall_route=concept 时 retrieval_status 必须为 exact",
        });
      }
    } else if (hasId !== hasName) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["concept_id"],
        message: "recall_route=passage 时 concept_id 与 concept_name 必须成对非空或同时为 null",
      });
    }
    if (card.retrieval_status === "degraded" && card.degraded_reason === null) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["degraded_reason"],
        message: "降级证据卡必须提供非空 degraded_reason",
      });
    }
    if (card.retrieval_status !== "degraded" && card.degraded_reason !== null) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["degraded_reason"],
        message: "非降级证据卡 degraded_reason 必须为 null",
      });
    }
  });
export type McpMemoryEvidenceCard = z.infer<typeof McpMemoryEvidenceCardSchema>;

export const McpSearchMemoryOutputSchema = z
  .strictObject({
    items: z.array(McpMemoryEvidenceCardSchema).max(20),
    total: z.number().int().min(0),
    truncated: z.boolean(),
    retrieval_status: McpMemoryRetrievalStatusSchema,
    degraded_reason: PassageSearchDegradedReasonSchema.nullable(),
    route_statuses: z.tuple([McpMemoryRouteStatusSchema, McpMemoryRouteStatusSchema]),
    content_trust: z.literal("untrusted_source_excerpt"),
    source_type: z.literal("user_note"),
    correlation_id: z.string().min(1),
  })
  .superRefine((output, ctx) => {
    if (output.retrieval_status === "degraded" && output.degraded_reason === null) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["degraded_reason"],
        message: "降级响应必须提供非空 degraded_reason",
      });
    }
    if (output.retrieval_status !== "degraded" && output.degraded_reason !== null) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["degraded_reason"],
        message: "非降级响应 degraded_reason 必须为 null",
      });
    }
    if (
      output.route_statuses[0].recall_route !== "concept" ||
      output.route_statuses[1].recall_route !== "passage"
    ) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["route_statuses"],
        message: "route_statuses 必须按 [concept, passage] 顺序上报",
      });
    }
  });
export type McpSearchMemoryOutput = z.infer<typeof McpSearchMemoryOutputSchema>;
