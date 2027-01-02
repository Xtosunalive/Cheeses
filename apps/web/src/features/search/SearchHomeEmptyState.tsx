import { DetailSectionLabel } from "@/components/shell/DetailPrimitives";
import { apiClient } from "@/lib/api-client";
import { searchHomeApiClient } from "@/lib/api-client-search";
import { useOptionalAuth } from "@/lib/auth-context";
import { displayFileName } from "@/lib/file-name";
import { queryKeys } from "@/lib/query-keys";
import { getRecentDocIds } from "@/lib/recent-docs";
import type {
  DocumentTreeNode,
  DocumentsTreeResponse,
  SystemStatusResponse,
} from "@cheeses/shared";
import { useQuery } from "@tanstack/react-query";
import { Button, Card, Tooltip, Typography, theme } from "antd";
import { ChevronRight, Cpu, FileText, Plug, X } from "lucide-react";
import { useMemo, useState } from "react";

export interface SearchHomeEmptyStateProps {
  systemStatus?: SystemStatusResponse;
  onRunQuery: (query: string) => void;
  onOpenDocument: (documentId: string) => void;
  onOpenMcpSetup?: () => void;
  onOpenModelsSetup?: () => void;
  onOpenPending?: () => void;
  onOpenSources?: () => void;
}

async function safeCall<T>(fn: (() => Promise<T>) | undefined, fallback: T): Promise<T> {
  if (typeof fn !== "function") return fallback;
  try {
    return await fn();
  } catch {
    return fallback;
  }
}

function resolveRecentDocs(
  recentIds: readonly string[],
  treeData: DocumentsTreeResponse | undefined,
): Array<{ id: string; title: string; relativePath: string }> {
  if (recentIds.length === 0 || !treeData) return [];
  const byId = new Map<string, { id: string; title: string; relativePath: string }>();
  for (const item of treeData.items ?? []) {
    byId.set(item.id, {
      id: item.id,
      title: displayFileName(item.title || item.relative_path),
      relativePath: displayFileName(item.relative_path),
    });
  }
  const walk = (nodes: readonly DocumentTreeNode[]) => {
    for (const node of nodes) {
      if (node.kind === "file" && node.document_id && !byId.has(node.document_id)) {
        byId.set(node.document_id, {
          id: node.document_id,
          title: displayFileName(node.name || node.path),
          relativePath: displayFileName(node.path),
        });
      }
      if (node.children) walk(node.children);
    }
  };
  if (treeData.tree) walk(treeData.tree);
  return recentIds
    .map((id) => byId.get(id))
    .filter((d): d is { id: string; title: string; relativePath: string } => Boolean(d));
}

function SearchHomeStatusBar({
  status,
  onOpenPending,
  onOpenSources,
}: {
  status: SystemStatusResponse;
  onOpenPending?: () => void;
  onOpenSources?: () => void;
}) {
  const { token } = theme.useToken();
  const docCount = status.counts.docs;
  const statusText =
    status.watcher_enabled === false
      ? `已索引 ${docCount} 篇笔记，自动监听已暂停`
      : `已索引 ${docCount} 篇笔记，文件变动自动更新`;
  const links = [
    status.counts.pending_concepts > 0
      ? {
          key: "pending",
          testId: "search-home-pending-link",
          label: `${status.counts.pending_concepts} 条待确认概念`,
          onClick: onOpenPending,
        }
      : null,
    status.counts.drifted_docs > 0
      ? {
          key: "drifted",
          testId: "search-home-drifted-link",
          label: `${status.counts.drifted_docs} 篇待核对`,
          onClick: onOpenSources,
        }
      : null,
  ].filter((item): item is NonNullable<typeof item> => item !== null);

  return (
    <div
      className="flex flex-wrap items-center justify-between gap-2 rounded-lg px-3.5 py-2.5"
      style={{
        background: token.colorFillQuaternary,
        border: `1px solid ${token.colorBorderSecondary}`,
      }}
      data-testid="search-home-status-bar"
    >
      <div className="flex items-center gap-2">
        <span
          aria-hidden="true"
          className="inline-block size-1.5 rounded-full"
          style={{ background: token.colorSuccess }}
        />
        <Typography.Text className="micro">{statusText}</Typography.Text>
      </div>
      {links.length > 0 ? (
        <div className="flex flex-wrap items-center gap-3">
          {links.map((link) => (
            <button
              key={link.key}
              type="button"
              onClick={link.onClick}
              className="micro inline-flex cursor-pointer items-center gap-1.5 border-0 bg-transparent p-0 hover:underline"
              style={{ color: token.colorTextSecondary }}
              data-testid={link.testId}
            >
              <span
                aria-hidden="true"
                className="inline-block size-1.5 rounded-full"
                style={{ background: token.colorWarning }}
              />
              <span>{link.label}</span>
            </button>
          ))}
        </div>
      ) : null}
    </div>
  );
}

function SearchHomeActionCards({
  chatEnabled,
  embeddingEnabled,
  onOpenMcpSetup,
  onOpenModelsSetup,
}: {
  chatEnabled: boolean;
  embeddingEnabled: boolean;
  onOpenMcpSetup?: () => void;
  onOpenModelsSetup?: () => void;
}) {
  const { token } = theme.useToken();
  const aiGuideCopy =
    chatEnabled && embeddingEnabled
      ? "已接入对话与向量模型，可生成摘要并开启语义搜索，随时可调整配置。"
      : chatEnabled
        ? "已接入对话模型，可生成摘要；接入向量模型可开启语义搜索。"
        : embeddingEnabled
          ? "已接入向量模型，已开启语义搜索；接入对话模型可生成摘要。"
          : "不配置也能正常搜索关键词与编号。接入对话模型可生成摘要，接入向量模型可开启语义搜索。";
  const cards = [
    {
      key: "mcp",
      testId: "search-home-mcp-card",
      btnTestId: "btn-search-home-open-mcp",
      icon: <Plug aria-hidden="true" style={{ color: token.colorTextSecondary }} />,
      title: "连接 AI 助手（MCP）",
      copy: "选择可开放的目录，让 Claude Code 或 Cursor 直接查询笔记并定位原文行号。",
      buttonLabel: "开始配置",
      primary: true,
      onClick: onOpenMcpSetup,
    },
    {
      key: "models",
      testId: "search-home-ai-guide-card",
      btnTestId: "btn-search-home-open-models",
      icon: <Cpu aria-hidden="true" style={{ color: token.colorTextSecondary }} />,
      title: "配置 AI 模型（可选）",
      copy: aiGuideCopy,
      buttonLabel: "去配置模型",
      primary: false,
      onClick: onOpenModelsSetup,
    },
  ];
  return (
    <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
      {cards.map((card) => (
        <Card
          key={card.key}
          size="small"
          data-testid={card.testId}
          style={{ background: token.colorBgContainer, borderColor: token.colorBorderSecondary }}
        >
          <div className="flex h-full flex-col justify-between gap-3">
            <div className="space-y-1.5">
              <div className="flex items-center gap-2">
                {card.icon}
                <Typography.Text strong>{card.title}</Typography.Text>
              </div>
              <Typography.Text type="secondary" className="micro block">
                {card.copy}
              </Typography.Text>
            </div>
            <div>
              <Button
                type={card.primary ? "primary" : "default"}
                size="small"
                onClick={card.onClick}
                data-testid={card.btnTestId}
              >
                {card.buttonLabel}
              </Button>
            </div>
          </div>
        </Card>
      ))}
    </div>
  );
}

export function SearchHomeEmptyState({
  systemStatus,
  onRunQuery,
  onOpenDocument,
  onOpenMcpSetup,
  onOpenModelsSetup,
  onOpenPending,
  onOpenSources,
}: SearchHomeEmptyStateProps) {
  const { token } = theme.useToken();
  const auth = useOptionalAuth();
  const isOwner = auth === null ? true : auth.status?.account?.system_role === "owner";
  const [showSampleTerms, setShowSampleTerms] = useState(true);
  const recentIds = getRecentDocIds().slice(0, 3);
  const sysQuery = useQuery({
    queryKey: queryKeys.systemStatus,
    queryFn: () => safeCall(apiClient.getSystemStatus, null),
    enabled: systemStatus === undefined && typeof apiClient.getSystemStatus === "function",
    staleTime: 30_000,
    retry: false,
  });
  const hintsQuery = useQuery({
    queryKey: queryKeys.searchHomeHints,
    queryFn: () => safeCall(searchHomeApiClient?.getSearchHomeHints, { sample_terms: [] }),
    staleTime: 30_000,
    retry: false,
  });
  const treeQuery = useQuery({
    queryKey: queryKeys.documentsTree({}),
    queryFn: () => safeCall(apiClient.getDocumentsTree, null),
    enabled: recentIds.length > 0 && typeof apiClient.getDocumentsTree === "function",
    staleTime: 30_000,
    retry: false,
  });
  const aiQuery = useQuery({
    queryKey: queryKeys.aiStatus,
    queryFn: () => safeCall(apiClient.getAiStatus, null),
    enabled: isOwner && typeof apiClient.getAiStatus === "function",
    staleTime: 30_000,
    retry: false,
  });
  const resolvedStatus = systemStatus ?? sysQuery.data ?? undefined;
  const sampleTerms = hintsQuery.data?.sample_terms ?? [];
  const recentDocs = useMemo(
    () => resolveRecentDocs(recentIds, treeQuery.data ?? undefined),
    [recentIds, treeQuery.data],
  );
  const models = aiQuery.data?.models ?? [];
  const chatEnabled = models.some((m) => m.task === "chat" && m.enabled);
  const embeddingEnabled =
    aiQuery.data?.embedding_index_enabled === true ||
    models.some((m) => m.task === "embedding" && m.enabled);

  return (
    <div className="space-y-6" data-testid="search-home-empty-state">
      {resolvedStatus ? (
        <SearchHomeStatusBar
          status={resolvedStatus}
          onOpenPending={onOpenPending}
          onOpenSources={onOpenSources}
        />
      ) : null}
      {showSampleTerms && sampleTerms.length > 0 ? (
        <section className="space-y-2.5" data-testid="search-home-sample-terms">
          <div className="flex items-center justify-between">
            <DetailSectionLabel label="试试搜索这些内容" />
            <Tooltip title="隐藏示例搜索词" trigger={["hover", "focus"]}>
              <Button
                type="text"
                size="small"
                icon={<X aria-hidden="true" />}
                aria-label="隐藏示例搜索词"
                onClick={() => setShowSampleTerms(false)}
                data-testid="btn-hide-sample-terms"
              />
            </Tooltip>
          </div>
          <div className="flex flex-wrap gap-2">
            {sampleTerms.map((item) => (
              <Button
                key={item.query}
                size="middle"
                onClick={() => onRunQuery(item.query)}
                data-testid={`sample-term-${item.query}`}
              >
                <span className="inline-flex items-center gap-2">
                  <span>{item.query}</span>
                  {item.dir_label ? (
                    <span className="micro" style={{ color: token.colorTextTertiary }}>
                      {item.dir_label}
                    </span>
                  ) : null}
                </span>
              </Button>
            ))}
          </div>
        </section>
      ) : null}
      {recentDocs.length > 0 ? (
        <section className="space-y-2.5" data-testid="search-home-recent-docs">
          <DetailSectionLabel label="最近阅读" meta={recentDocs.length} />
          <div
            className="overflow-hidden rounded-[10px]"
            style={{ border: `1px solid ${token.colorBorderSecondary}` }}
          >
            {recentDocs.map((doc, index) => (
              <button
                key={doc.id}
                type="button"
                onClick={() => onOpenDocument(doc.id)}
                className="flex w-full cursor-pointer items-center justify-between gap-3 border-0 px-4 py-3 text-left transition-colors duration-150"
                style={{
                  background: token.colorBgContainer,
                  borderTop: index > 0 ? `1px solid ${token.colorBorderSecondary}` : undefined,
                }}
                data-testid={`search-home-recent-doc-${doc.id}`}
              >
                <div className="flex min-w-0 items-center gap-2.5">
                  <FileText aria-hidden="true" style={{ color: token.colorTextTertiary }} />
                  <div className="min-w-0">
                    <div className="truncate font-medium" style={{ color: token.colorText }}>
                      {doc.title}
                    </div>
                    <div className="micro truncate" style={{ color: token.colorTextTertiary }}>
                      {doc.relativePath}
                    </div>
                  </div>
                </div>
                <ChevronRight aria-hidden="true" style={{ color: token.colorTextTertiary }} />
              </button>
            ))}
          </div>
        </section>
      ) : null}
      {isOwner ? (
        <SearchHomeActionCards
          chatEnabled={chatEnabled}
          embeddingEnabled={embeddingEnabled}
          onOpenMcpSetup={onOpenMcpSetup}
          onOpenModelsSetup={onOpenModelsSetup}
        />
      ) : null}
    </div>
  );
}
