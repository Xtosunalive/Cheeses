import { QueryErrorState } from "@/components/shell/QueryErrorState";
import { DocumentStatusBadge } from "@/components/shell/StatusBadge";
import { apiClient } from "@/lib/api-client";
import { queryKeys } from "@/lib/query-keys";
import type { DocumentTreeNode } from "@cheeses/shared";
import { useQuery } from "@tanstack/react-query";
import { Empty, Spin, Typography, theme } from "antd";
import { FileText, Folder } from "lucide-react";

export interface GlossaryAssetsTabProps {
  domainId: string;
  onOpenDocument: (documentId: string) => void;
}

function renderAssetNodes(
  nodes: readonly DocumentTreeNode[],
  depth: number,
  onOpenDocument: (documentId: string) => void,
  token: ReturnType<typeof theme.useToken>["token"],
): React.ReactNode {
  return nodes.map((node) => {
    if (node.kind === "dir") {
      return (
        <div key={`dir:${node.path}`} className="space-y-0.5">
          <div
            className="flex items-center gap-2 py-1"
            style={{ paddingLeft: depth * 16, color: token.colorTextSecondary }}
          >
            <Folder aria-hidden="true" />
            <span className="truncate font-medium">{node.name}</span>
          </div>
          {node.children && node.children.length > 0
            ? renderAssetNodes(node.children, depth + 1, onOpenDocument, token)
            : null}
        </div>
      );
    }

    return (
      <button
        key={`file:${node.document_id ?? node.path}`}
        type="button"
        disabled={!node.document_id}
        onClick={() => {
          if (node.document_id) onOpenDocument(node.document_id);
        }}
        className="flex w-full cursor-pointer items-center justify-between gap-2 rounded-md border-0 bg-transparent py-1.5 pr-2 text-left transition-colors hover:opacity-80"
        style={{ paddingLeft: depth * 16, color: token.colorText }}
        data-testid="glossary-asset-file"
      >
        <span className="flex min-w-0 items-center gap-2">
          <FileText aria-hidden="true" style={{ color: token.colorTextSecondary }} />
          <span className="truncate">{node.name}</span>
        </span>
        {node.status ? <DocumentStatusBadge status={node.status} /> : null}
      </button>
    );
  });
}

/**
 * 知识域「关联资产」Tab（ADR-090 / ADR-094）：
 * 调用 `GET /api/domains/:id/assets-tree` 渲染按当前用户作者隔离剪枝的目录树。
 */
export function GlossaryAssetsTab({ domainId, onOpenDocument }: GlossaryAssetsTabProps) {
  const { token } = theme.useToken();
  const assetsQuery = useQuery({
    queryKey: queryKeys.domainAssetsTree(domainId),
    queryFn: () => apiClient.getDomainAssetsTree(domainId),
  });

  if (assetsQuery.isLoading) {
    return (
      <div className="flex items-center justify-center py-12">
        <Spin />
      </div>
    );
  }

  if (assetsQuery.isError) {
    return (
      <QueryErrorState
        error={assetsQuery.error}
        onRetry={() => void assetsQuery.refetch()}
        compact
      />
    );
  }

  const tree = assetsQuery.data?.tree ?? [];
  const total = assetsQuery.data?.total ?? 0;

  if (tree.length === 0) {
    return (
      <div className="py-10" data-testid="glossary-assets-empty">
        <Empty description="当前知识域下暂无你名下的关联文档资产" />
      </div>
    );
  }

  return (
    <div className="space-y-2" data-testid="glossary-assets-tree">
      <Typography.Text type="secondary" className="micro block">
        共 {total} 篇本人名下关联文档
      </Typography.Text>
      <div
        className="rounded-lg p-3"
        style={{
          background: token.colorBgContainer,
          border: `1px solid ${token.colorBorderSecondary}`,
        }}
      >
        {renderAssetNodes(tree, 0, onOpenDocument, token)}
      </div>
    </div>
  );
}
