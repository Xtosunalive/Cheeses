import { QueryErrorState } from "@/components/shell/QueryErrorState";
import { ZoneDocTreePicker } from "@/components/shell/ZoneDocTreePicker";
import { ApiClientError, apiClient } from "@/lib/api-client";
import { queryKeys } from "@/lib/query-keys";
import { toast } from "@/lib/toast";
import type { DocumentTreeNode, GetAccessPolicyResponse } from "@cheeses/shared";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Button, Card, Spin, Tooltip, theme } from "antd";
import { Save } from "lucide-react";
import { useState } from "react";

/**
 * 设置 → 语义编译 →「允许范围」卡（v1.3 ADR-073 / 契约 07 §三.6 §三.9）：
 * 复用 `ZoneDocTreePicker` 勾选允许云端 AI 加工的目录/文档（`access_policy.ai_processing`，
 * 决定增量编译范围与前台免确认范围）；保存钮唯一位置 = 卡头右上 `extra` 纯图标 `Save`
 * + Tooltip（ADR-065/066），脏态才启用；提供的子块整块替换，未提供的 `mcp_exposure` 不动。
 */

export interface AiScopeDraft {
  linkedDocIds: string[];
  linkedDirPrefixes: string[];
}

function collectTreeDocIds(nodes: readonly DocumentTreeNode[]): Set<string> {
  const ids = new Set<string>();
  const walk = (list: readonly DocumentTreeNode[]) => {
    for (const node of list) {
      if (node.kind === "file" && node.document_id) {
        ids.add(node.document_id);
      } else if (node.children) {
        walk(node.children);
      }
    }
  };
  walk(nodes);
  return ids;
}

function serializeDraft(draft: AiScopeDraft): string {
  return JSON.stringify({
    docs: [...draft.linkedDocIds].sort(),
    dirs: [...draft.linkedDirPrefixes].sort(),
  });
}

interface PreviewScope {
  tree: DocumentTreeNode[];
  saved: AiScopeDraft;
  draft: AiScopeDraft | null;
  onChange: (draft: AiScopeDraft) => void;
  onSave: (draft: AiScopeDraft) => void;
}

export function AiScopeCard({ preview }: { preview?: PreviewScope } = {}) {
  const { token } = theme.useToken();
  const queryClient = useQueryClient();

  const policyQuery = useQuery({
    queryKey: queryKeys.accessPolicy,
    enabled: !preview,
    queryFn: apiClient.getAccessPolicy,
  });

  const treeQuery = useQuery({
    queryKey: queryKeys.documentsTree(),
    enabled: !preview,
    queryFn: () => apiClient.getDocumentsTree(),
  });

  // null = 与服务端基线一致（未进入脏态）；进入脏态后外部刷新不覆盖正在编辑的草稿。
  const [edit, setDraft] = useState<AiScopeDraft | null>(null);

  const draft = preview ? preview.draft : edit;
  const baseline: AiScopeDraft | null = preview
    ? preview.saved
    : policyQuery.data
      ? {
          linkedDocIds: [...policyQuery.data.access_policy.ai_processing.allowed_doc_ids],
          linkedDirPrefixes: [...policyQuery.data.access_policy.ai_processing.allowed_dir_prefixes],
        }
      : null;
  const dirty = Boolean(draft && baseline && serializeDraft(draft) !== serializeDraft(baseline));
  const effective = dirty && draft ? draft : baseline;

  const saveMutation = useMutation({
    mutationFn: (current: AiScopeDraft) => {
      // 剔除文档树中已不存在的陈旧 doc_id（如外部删文/拉黑后遗留在 ontology.yaml 的失效引用），
      // 防止前端提交隐形失效 ID 被服务端 VAL-07 422 永久锁死。
      const validDocIds = collectTreeDocIds(treeQuery.data?.tree ?? []);
      const filteredDocIds = current.linkedDocIds.filter((id) => validDocIds.has(id));
      return apiClient.updateAccessPolicy({
        ai_processing: {
          allowed_dir_prefixes: current.linkedDirPrefixes,
          allowed_doc_ids: filteredDocIds,
        },
      });
    },
    onSuccess: (res) => {
      toast.success("已保存");
      setDraft(null);
      queryClient.setQueryData<GetAccessPolicyResponse>(queryKeys.accessPolicy, (prev) =>
        // 保存成功即已写盘固化：同步收敛旧库迁移标记，页顶提示条就地消失
        prev ? { ...prev, access_policy: res.access_policy, migrated_from_legacy: false } : prev,
      );
      // ai_batch_allowed / 前台免确认范围随写盘重算，联动缓存全部失效
      void queryClient.invalidateQueries({ queryKey: ["documents-tree"] });
      void queryClient.invalidateQueries({ queryKey: ["document-detail"] });
      void queryClient.invalidateQueries({ queryKey: queryKeys.aiStatus });
    },
    onError: (err) => {
      if (err instanceof ApiClientError && err.status === 422) {
        void queryClient.invalidateQueries({ queryKey: ["documents-tree"] });
      }
      toast.error(err instanceof ApiClientError ? err.message : "保存允许范围失败，请重试。");
    },
  });

  return (
    <Card
      size="small"
      title="允许范围"
      extra={
        <Tooltip title="保存允许范围" trigger={["hover", "focus"]}>
          <Button
            size="small"
            type="primary"
            aria-label="保存允许范围"
            icon={<Save />}
            disabled={!dirty || !effective}
            loading={saveMutation.isPending}
            onClick={() => {
              if (!effective) return;
              if (preview) preview.onSave(effective);
              else saveMutation.mutate(effective);
            }}
            data-testid="btn-save-ai-scope"
          />
        </Tooltip>
      }
      data-testid="ai-scope-card"
    >
      {!preview && (policyQuery.isLoading || treeQuery.isLoading) ? (
        <div className="flex justify-center py-6">
          <Spin />
        </div>
      ) : (!preview && policyQuery.isError) || !effective ? (
        <QueryErrorState
          error={policyQuery.error}
          onRetry={() => void policyQuery.refetch()}
          compact
        />
      ) : !preview && treeQuery.isError ? (
        <QueryErrorState error={treeQuery.error} onRetry={() => void treeQuery.refetch()} compact />
      ) : (
        <div className="space-y-2">
          <p
            className="m-0"
            style={{ color: preview ? token.colorTextSecondary : token.colorTextTertiary }}
          >
            勾选允许云端 AI 加工的目录或文档
          </p>
          <ZoneDocTreePicker
            tree={preview?.tree ?? treeQuery.data?.tree ?? []}
            linkedDocIds={effective.linkedDocIds}
            linkedDirPrefixes={effective.linkedDirPrefixes}
            onChange={preview ? preview.onChange : setDraft}
          />
        </div>
      )}
    </Card>
  );
}
