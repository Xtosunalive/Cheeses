import type {
  AuditLogCategoryFilter,
  ContextLayerDetailLevel,
  ListConceptsQuery,
  RelationType,
} from "@cheeses/shared";
import type { QueryClient } from "@tanstack/react-query";

export interface DocumentsTreeQueryKey {
  source_root?: string;
  dir_path?: string | null;
  drifted_only?: boolean;
  include_blacklisted?: boolean;
  q?: string;
}

export interface AuditLogsQueryKey {
  limit?: number;
  category?: AuditLogCategoryFilter;
}

export const queryKeys = {
  libraries: ["libraries"] as const,
  systemStatus: ["system-status"] as const,
  settings: ["settings"] as const,
  concepts: (query?: Partial<ListConceptsQuery>) => ["concepts", query ?? {}] as const,
  conceptDetail: (id: string) => ["concept-detail", id] as const,
  conceptWakeup: (id: string) => ["concept-wakeup", id] as const,
  pendingConceptDetail: (pendingKey: string) => ["pending-concept-detail", pendingKey] as const,
  /** GET /api/documents/tree：键含 dir_path / drifted_only / include_blacklisted 全量筛选。 */
  documentsTree: (query?: DocumentsTreeQueryKey) => ["documents-tree", query ?? {}] as const,
  documentDetail: (id: string) => ["document-detail", id] as const,
  graph: (query?: { center_id?: string; relation_type?: RelationType }) =>
    ["graph", query ?? {}] as const,
  // --- v1.0 M8 设置域（生长型逻辑知识域 / 本机安全配置 / 统一运行与审计流水） ---
  domains: ["domains"] as const,
  /** v1.3（ADR-073）：GET/PATCH /api/settings/access-policy 生效态访问策略。 */
  accessPolicy: ["access-policy"] as const,
  aiStatus: ["ai-status"] as const,
  securitySettings: ["security-settings"] as const,
  auditLogs: (query?: AuditLogsQueryKey) => ["audit-logs", query ?? {}] as const,
  // --- v1.0 M10 本机 MCP（连接信息 / 单行可答性预检试测） ---
  mcpConnectionInfo: ["mcp-connection-info"] as const,
  mcpAnswerableCheck: (question: string) => ["mcp-answerable-check", question] as const,
  // --- v2.0 M18（ADR-094 / 契约 07 §4.2）：多命名令牌脱敏元数据列表 ---
  mcpTokens: ["mcp-tokens"] as const,
  // --- v2.0 M15（认证状态 / 组织目录 / 审计链校验） ---
  authStatus: ["auth-status"] as const,
  orgUsers: ["org-users"] as const,
  orgDepartments: ["org-departments"] as const,
  auditChainVerify: ["audit-chain-verify"] as const,
  // --- v2.0 M16（Glossary 域资产树 / 概念观测与活动流） ---
  domainAssetsTree: (domainId: string) => ["domain-assets-tree", domainId] as const,
  conceptObservability: (id: string) => ["concept-observability", id] as const,
  conceptActivity: (id: string) => ["concept-activity", id] as const,
  // --- v2.0 M17（协同治理提案与增量游标） ---
  governanceProposals: (query?: { scope?: string; status?: string }) =>
    ["governance-proposals", query ?? {}] as const,
  changesSince: (cursor?: number) => ["changes-since", cursor ?? 0] as const,
  // --- v3.6 M37（文档自然引用与问题文件，#134 已清理零使用的 passageSearch） ---
  documentReferences: (documentId: string, direction: "outgoing" | "incoming") =>
    ["document-references", documentId, direction] as const,
  problemFiles: ["problem-files"] as const,
  // --- v3.7 W5（ADR-122 / knowledge.pack：自动整理许可与对照原文知识包） ---
  evidenceOrganizeStatus: ["evidence-organize-status"] as const,
  documentEvidencePack: (
    documentId: string,
    range?: { readonly startLine?: number; readonly endLine?: number },
  ) => ["document-evidence-pack", documentId, range ?? {}] as const,
  // --- v3.8 W3–W5（L0/L1/L2 分层摘要与增量摘要队列） ---
  summaryConsent: ["summary-consent"] as const,
  summaryQueueStatus: ["summary-queue-status"] as const,
  passageSummaryRoot: ["passage-summary"] as const,
  passageSummary: (passageId: string, detailLevel: ContextLayerDetailLevel = "l1") =>
    ["passage-summary", passageId, detailLevel] as const,
};

/** 安全/权限/排除/切库变更时立即清空 v3.8 分层摘要并失效许可与队列缓存。 */
export function invalidateV38Caches(queryClient: QueryClient): void {
  queryClient.removeQueries({ queryKey: queryKeys.passageSummaryRoot });
  void queryClient.invalidateQueries({ queryKey: queryKeys.summaryConsent });
  void queryClient.invalidateQueries({ queryKey: queryKeys.summaryQueueStatus });
}
