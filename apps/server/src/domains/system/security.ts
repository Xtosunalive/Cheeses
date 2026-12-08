import type {
  AiAuditCategory,
  AuditLogItem,
  AuditLogsFilter,
  AuditLogsResponse,
  CreatePiiItemRequest,
  DeletePiiItemRequest,
  SecuritySettingsResponse,
  SyncLogEntry,
  UpdateAuditRetentionRequest,
  UpdatePiiItemRequest,
  UpdatePiiSettingsRequest,
} from "@cheeses/shared";
import type { LocalSecurityManager } from "../../core/local-security.js";
import type { ReadModelStore } from "../../core/read-model.js";

/**
 * 本机安全配置与统一审计流水查询（ADR-050 / ADR-051，契约 07 §2.2「1.0 新」）：
 * - 读写 `.cheeses/local-security.json`（0600，经 `LocalSecurityManager`，非真身区
 *   不经 Command，但 HTTP 写门必须挂）；非法正则由 manager 写前校验返 422
 *   `PII_PATTERN_INVALID`（失败零副作用：文件字节保持不变）；
 * - `GET /api/audit/logs`：内存归并 `sync_logs`（category="sync"）与 `ai_audit_logs`
 *   （llm_call / pii_event / mcp_query）按时间倒序统一截断，不含任何原文正文。
 */

/** 归并取数上限：sync_logs 物理保留 200 条，审计流水另有保留天数清理，足够覆盖。 */
const AUDIT_MERGE_FETCH_LIMIT = 10_000;

export class SecuritySettingsService {
  private readonly security: LocalSecurityManager;
  private readonly store: ReadModelStore;

  constructor(security: LocalSecurityManager, store: ReadModelStore) {
    this.security = security;
    this.store = store;
  }

  /** 统一安全设置响应形态（GET / PATCH 复用；`mcp_token_masked` 为 Contract 脱敏输出）。 */
  getSecuritySettings(): SecuritySettingsResponse {
    const file = this.security.getSecurityFile();
    return {
      pii: file.pii,
      audit_retention_days: file.audit_retention_days,
      mcp_token_masked: this.security.maskToken(),
    };
  }

  /**
   * `PATCH /api/settings/pii`：总开关 / 处置模式 / 4 项内置开关部分更新 +
   * 误报白名单操作式写通道（`allowlist_add` 追加去重、`allowlist_remove` 移除）。
   */
  updatePiiSettings(input: UpdatePiiSettingsRequest): SecuritySettingsResponse {
    if (input.enabled_for_cloud !== undefined || input.mode !== undefined) {
      this.security.updatePiiSettings({
        enabled_for_cloud: input.enabled_for_cloud,
        mode: input.mode,
      });
    }
    const builtin = input.builtin_categories;
    if (builtin) {
      if (builtin.api_key !== undefined) {
        this.security.setBuiltinCategoryEnabled("api_key", builtin.api_key);
      }
      if (builtin.cn_id_card !== undefined) {
        this.security.setBuiltinCategoryEnabled("cn_id_card", builtin.cn_id_card);
      }
      if (builtin.cn_phone !== undefined) {
        this.security.setBuiltinCategoryEnabled("cn_phone", builtin.cn_phone);
      }
      if (builtin.email !== undefined) {
        this.security.setBuiltinCategoryEnabled("email", builtin.email);
      }
    }
    if (input.allowlist_add !== undefined || input.allowlist_remove !== undefined) {
      const merged = new Set(this.security.getPiiConfig().allowlist);
      for (const entry of input.allowlist_add ?? []) {
        const cleaned = entry.trim();
        if (cleaned.length > 0) {
          merged.add(cleaned);
        }
      }
      for (const entry of input.allowlist_remove ?? []) {
        merged.delete(entry.trim());
      }
      this.security.setAllowlist([...merged]);
    }
    this.refreshDocumentPiiTagsIfEnabled();
    return this.getSecuritySettings();
  }

  /** `POST /api/settings/pii/items`：新建个人敏感项（id 服务端生成；非法正则 422）。 */
  createPiiItem(input: CreatePiiItemRequest): SecuritySettingsResponse {
    this.security.createPiiItem(input);
    this.refreshDocumentPiiTagsIfEnabled();
    return this.getSecuritySettings();
  }

  /** `PATCH /api/settings/pii/items`：按 id 局部更新单项（改 pattern 复检正则 422）。 */
  updatePiiItem(input: UpdatePiiItemRequest): SecuritySettingsResponse {
    this.security.updatePiiItem(input);
    this.refreshDocumentPiiTagsIfEnabled();
    return this.getSecuritySettings();
  }

  /** `DELETE /api/settings/pii/items`：删除单项（未命中 404）。 */
  removePiiItem(input: DeletePiiItemRequest): SecuritySettingsResponse {
    this.security.removePiiItem(input.id);
    this.refreshDocumentPiiTagsIfEnabled();
    return this.getSecuritySettings();
  }

  /**
   * ADR-056（对齐 auto-ontology）：仅当隐私保护开启时重扫全库未拉黑文档刷新系统级只读
   * `pii_tagged`；关闭时直接跳过，已有 PII 标记原样保留。
   */
  private refreshDocumentPiiTagsIfEnabled(): void {
    if (!this.security.getPiiConfig().enabled_for_cloud) {
      return;
    }
    for (const runtimeDoc of [...this.store.documentsById.values()]) {
      if (!runtimeDoc.document.excluded_by_blacklist) {
        this.store.setRuntimeDocument(runtimeDoc);
      }
    }
  }

  /** `PATCH /api/settings/audit-retention`：更新保留天数并立即清理过期审计日志。 */
  updateAuditRetention(input: UpdateAuditRetentionRequest): SecuritySettingsResponse {
    this.security.setAuditRetentionDays(input.audit_retention_days);
    this.store.pruneExpiredAuditLogs(input.audit_retention_days);
    return this.getSecuritySettings();
  }

  /** `GET /api/audit/logs?limit=&category=&correlation_id=`：sync 与 AI/PII/MCP 流水归并查询。 */
  listAuditLogs(filter: AuditLogsFilter): AuditLogsResponse {
    const retentionDays = this.security.getAuditRetentionDays();
    const category = filter.category;
    // v2.1 M19（契约 07 §2.5）：按关联 ID 串联查询——仅作用于 ai_audit_logs 来源
    //（sync_logs 无关联列，过滤时整源排除）；条目随带 correlation_id 供单键串联。
    const correlationId = filter.correlation_id;
    // 精确 category 过滤（契约 07 §2.2）：`all` = sync + 全部 AI 类；`sync` = 仅
    // sync_logs；`llm_call / pii_event / mcp_query` = 仅 ai_audit_logs 中该精确类行
    //（total 与 limit 同步按过滤后口径计算，杜绝 AI 子类互串）。
    const wantSync = (category === "all" || category === "sync") && correlationId === undefined;
    const aiCategoryFilter: AiAuditCategory | null =
      category === "all" || category === "sync" ? null : category;

    const syncLogs: SyncLogEntry[] = wantSync
      ? this.store.listRecentSyncLogs(AUDIT_MERGE_FETCH_LIMIT)
      : [];
    const wantAi = category === "all" || aiCategoryFilter !== null;
    const aiLogs = (
      wantAi ? this.store.listRecentAuditLogs(AUDIT_MERGE_FETCH_LIMIT, correlationId) : []
    ).filter((entry) => aiCategoryFilter === null || entry.category === aiCategoryFilter);

    const merged: AuditLogItem[] = [
      ...syncLogs.map(
        (entry): AuditLogItem => ({
          source: "sync",
          id: entry.id,
          category: "sync",
          operation: entry.trigger,
          provider: "",
          status: entry.status,
          summary: entry.summary,
          created_at: entry.started_at,
          duration_ms: entry.duration_ms,
        }),
      ),
      ...aiLogs.map(
        (entry): AuditLogItem => ({
          source: "ai",
          id: entry.id,
          category: entry.category,
          operation: entry.operation,
          actor: entry.actor,
          provider: entry.provider,
          status: entry.status,
          summary: entry.detail_summary,
          created_at: entry.created_at,
          duration_ms: entry.duration_ms,
          ...(entry.correlation_id ? { correlation_id: entry.correlation_id } : {}),
        }),
      ),
    ].sort((a, b) =>
      a.created_at < b.created_at ? 1 : a.created_at > b.created_at ? -1 : b.id - a.id,
    );

    return {
      items: merged.slice(0, filter.limit),
      total: merged.length,
      retention_days: retentionDays,
    };
  }
}
