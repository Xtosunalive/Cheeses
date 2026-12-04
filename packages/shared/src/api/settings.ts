import { z } from "zod";
import { IgnorePathEntrySchema } from "../entities.js";

/**
 * M5 设置域接口契约（contract 07 §2.1/§2.2）：`/api/settings` 总览、
 * `/api/settings/ignore-paths` 目录黑名单增删、`/api/settings/watcher` 实时监听开关。
 */

// --- 同步历史流水（契约 06 §五.7 sync_logs 投影，顶栏同步胶囊展开回看） ---

export const SyncLogTriggerSchema = z.enum([
  "boot",
  "watcher",
  "manual_calibrate",
  "blacklist_change",
]);
export type SyncLogTrigger = z.infer<typeof SyncLogTriggerSchema>;

export const SyncLogEntrySchema = z.strictObject({
  id: z.number().int().min(0),
  trigger: SyncLogTriggerSchema,
  started_at: z.string().min(1),
  duration_ms: z.number().int().min(0),
  status: z.enum(["ok", "error"]),
  summary: z.string(),
});
export type SyncLogEntry = z.infer<typeof SyncLogEntrySchema>;

// GET /api/settings
export const GetSettingsResponseSchema = z.strictObject({
  ontology_version: z.number().int().min(1),
  ignore_paths: z.array(IgnorePathEntrySchema),
  watcher_enabled: z.boolean(),
});
export type GetSettingsResponse = z.infer<typeof GetSettingsResponseSchema>;

// POST /api/settings/ignore-paths（VAL-06 校验：禁 .. 穿越与覆盖系统硬排除目录）
export const AddIgnorePathRequestSchema = z.strictObject({
  source_root: z.string().min(1).default("default"),
  path_prefix: z.string().trim().min(1),
});
export type AddIgnorePathRequest = z.infer<typeof AddIgnorePathRequestSchema>;

// DELETE /api/settings/ignore-paths（移出黑名单后自动重扫恢复，拉黑冻结的基线保留不丢）
export const RemoveIgnorePathRequestSchema = z.strictObject({
  source_root: z.string().min(1).default("default"),
  path_prefix: z.string().trim().min(1),
});
export type RemoveIgnorePathRequest = z.infer<typeof RemoveIgnorePathRequestSchema>;

export const IgnorePathsResponseSchema = z.strictObject({
  ignore_paths: z.array(IgnorePathEntrySchema),
  restored_docs_count: z.number().int().min(0).optional(),
});
export type IgnorePathsResponse = z.infer<typeof IgnorePathsResponseSchema>;

// PATCH /api/settings/watcher（启停 chokidar 实时监听并写 .cheeses/local-mounts.yaml）
export const UpdateWatcherRequestSchema = z.strictObject({
  enabled: z.boolean(),
});
export type UpdateWatcherRequest = z.infer<typeof UpdateWatcherRequestSchema>;

export const UpdateWatcherResponseSchema = z.strictObject({
  watcher_enabled: z.boolean(),
});
export type UpdateWatcherResponse = z.infer<typeof UpdateWatcherResponseSchema>;
