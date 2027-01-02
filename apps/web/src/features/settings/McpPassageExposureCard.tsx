import { QueryErrorState } from "@/components/shell/QueryErrorState";
import { ApiClientError, apiClient } from "@/lib/api-client";
import { invalidateV38Caches, queryKeys } from "@/lib/query-keys";
import { toast } from "@/lib/toast";
import { useDirtySessionRegistration } from "@/lib/unsaved-guard";
import {
  DEFAULT_PASSAGE_EXPOSURE_POLICY,
  type DocumentTreeNode,
  type GetAccessPolicyResponse,
  type IgnorePathEntry,
} from "@cheeses/shared";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Button, Card, Empty, Space, Spin, Switch, Tooltip, Tree, Typography } from "antd";
import type { DataNode } from "antd/es/tree";
import { Save } from "lucide-react";
import { useMemo, useState } from "react";

interface PassageExposureDraft {
  readonly enabled: boolean;
  readonly allowedDirPrefixes: string[];
}

function normalizeDirPrefix(raw: string): string {
  return raw
    .normalize("NFC")
    .replace(/\\/g, "/")
    .trim()
    .replace(/^(\.\/)+/, "")
    .replace(/^\/+/, "")
    .replace(/\/+$/, "");
}

function extractExcludedPrefixes(ignorePaths: readonly IgnorePathEntry[]): string[] {
  const prefixes: string[] = [];
  for (const entry of ignorePaths) {
    if ((entry.source_root ?? "default") !== "default") continue;
    const clean = normalizeDirPrefix(entry.path_prefix);
    if (clean.length > 0) {
      prefixes.push(clean);
    }
  }
  return prefixes;
}

function isDirExcluded(
  dirPath: string,
  excludedPrefixes: readonly string[],
  nodeBlacklisted?: boolean,
  ancestorExcluded?: boolean,
): boolean {
  if (ancestorExcluded || nodeBlacklisted) return true;
  const cleanDir = normalizeDirPrefix(dirPath);
  if (!cleanDir) return false;
  return excludedPrefixes.some(
    (prefix) => cleanDir === prefix || cleanDir.startsWith(`${prefix}/`),
  );
}

function buildDirTreeNodes(
  nodes: readonly DocumentTreeNode[],
  excludedPrefixes: readonly string[],
  ancestorExcluded = false,
): DataNode[] {
  const result: DataNode[] = [];
  for (const node of nodes) {
    if (node.kind !== "dir") continue;
    const cleanPath = normalizeDirPrefix(node.path);
    const excluded = isDirExcluded(cleanPath, excludedPrefixes, node.blacklisted, ancestorExcluded);
    const children = node.children
      ? buildDirTreeNodes(node.children, excludedPrefixes, excluded)
      : [];
    result.push({
      key: cleanPath,
      disabled: excluded,
      disableCheckbox: excluded,
      title: (
        <span
          className="inline-flex flex-wrap items-center gap-2"
          data-testid={`mcp-exposure-dir-${cleanPath}`}
          data-excluded={excluded ? "true" : "false"}
        >
          <Typography.Text type={excluded ? "secondary" : undefined}>{node.name}</Typography.Text>
          {excluded ? (
            <Typography.Text type="secondary" className="micro">
              已排除，对外隐藏原段、存档摘录与摘要
            </Typography.Text>
          ) : null}
        </span>
      ),
      ...(children.length > 0 ? { children } : {}),
    });
  }
  return result;
}

function collectExcludedKeys(nodes: readonly DataNode[]): Set<string> {
  const excluded = new Set<string>();
  const walk = (list: readonly DataNode[]) => {
    for (const node of list) {
      if (node.disabled) {
        excluded.add(String(node.key));
      }
      if (node.children) {
        walk(node.children);
      }
    }
  };
  walk(nodes);
  return excluded;
}

function collapseCheckedDirPrefixes(
  checkedKeys: readonly string[],
  nodes: readonly DataNode[],
  excludedKeys: ReadonlySet<string>,
): string[] {
  const checkedSet = new Set(checkedKeys.filter((key) => !excludedKeys.has(key)));
  const collapsed: string[] = [];
  const walk = (list: readonly DataNode[]) => {
    for (const node of list) {
      const key = String(node.key);
      if (excludedKeys.has(key)) continue;
      if (checkedSet.has(key)) {
        collapsed.push(key);
        continue;
      }
      if (node.children) {
        walk(node.children);
      }
    }
  };
  walk(nodes);
  return collapsed;
}

function serializeDraft(draft: PassageExposureDraft): string {
  return JSON.stringify({
    enabled: draft.enabled,
    prefixes: [...draft.allowedDirPrefixes].map(normalizeDirPrefix).filter(Boolean).sort(),
  });
}

export interface McpPassageExposureCardProps {
  readonly title?: string;
}

/**
 * 设置 → MCP →「开放给外部助手的目录」卡（v3.8 W5）：
 * 控制 `access_policy.passage_exposure`（默认关、白名单目录树授权）；
 * 已排除目录（`ignore_paths` 及其子目录）禁用勾选并明示「已排除，对外隐藏原段、存档摘录与摘要」。
 */
export function McpPassageExposureCard({
  title = "开放给外部助手的目录",
}: McpPassageExposureCardProps = {}) {
  const queryClient = useQueryClient();

  const policyQuery = useQuery({
    queryKey: queryKeys.accessPolicy,
    queryFn: apiClient.getAccessPolicy,
  });
  const treeQuery = useQuery({
    queryKey: queryKeys.documentsTree({ include_blacklisted: true }),
    queryFn: () => apiClient.getDocumentsTree({ include_blacklisted: true }),
  });
  const settingsQuery = useQuery({
    queryKey: queryKeys.settings,
    queryFn: apiClient.getSettings,
  });

  const [draft, setDraft] = useState<PassageExposureDraft | null>(null);

  const baseline: PassageExposureDraft | null = useMemo(() => {
    if (!policyQuery.data) return null;
    const exposure =
      policyQuery.data.access_policy.passage_exposure ?? DEFAULT_PASSAGE_EXPOSURE_POLICY;
    return {
      enabled: exposure.enabled,
      allowedDirPrefixes: exposure.allowed_dir_prefixes.map(normalizeDirPrefix).filter(Boolean),
    };
  }, [policyQuery.data]);

  const dirty = Boolean(draft && baseline && serializeDraft(draft) !== serializeDraft(baseline));
  const effective = dirty && draft ? draft : baseline;

  useDirtySessionRegistration(
    "settings-mcp-passage-exposure",
    dirty,
    "外部助手开放目录的未保存修改",
  );

  const excludedPrefixes = useMemo(
    () => extractExcludedPrefixes(settingsQuery.data?.ignore_paths ?? []),
    [settingsQuery.data?.ignore_paths],
  );

  const dirTreeData = useMemo(
    () => buildDirTreeNodes(treeQuery.data?.tree ?? [], excludedPrefixes),
    [treeQuery.data?.tree, excludedPrefixes],
  );
  const excludedKeySet = useMemo(() => collectExcludedKeys(dirTreeData), [dirTreeData]);

  const checkedKeys = useMemo(
    () => (effective?.allowedDirPrefixes ?? []).filter((prefix) => !excludedKeySet.has(prefix)),
    [effective?.allowedDirPrefixes, excludedKeySet],
  );

  const saveMutation = useMutation({
    mutationKey: ["mcp-access-policy-mutation"],
    mutationFn: (next: PassageExposureDraft) =>
      apiClient.updateAccessPolicy({
        passage_exposure: {
          enabled: next.enabled,
          allowed_dir_prefixes: next.allowedDirPrefixes.filter(
            (prefix) => !excludedKeySet.has(prefix),
          ),
        },
      }),
    onSuccess: async (res) => {
      toast.success("目录授权已保存");
      setDraft(null);
      queryClient.setQueryData<GetAccessPolicyResponse>(queryKeys.accessPolicy, (prev) =>
        prev
          ? {
              ...prev,
              access_policy: res.access_policy,
              ontology_version: res.ontology_version,
              migrated_from_legacy: false,
            }
          : prev,
      );
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: queryKeys.accessPolicy }),
        queryClient.invalidateQueries({ queryKey: queryKeys.mcpConnectionInfo }),
      ]);
      invalidateV38Caches(queryClient);
    },
    onError: (err) => {
      toast.error(err instanceof ApiClientError ? err.message : "保存目录授权失败，请重试。");
    },
  });

  const isLoading = policyQuery.isLoading || treeQuery.isLoading || settingsQuery.isLoading;
  const activeError = policyQuery.isError
    ? { error: policyQuery.error, retry: () => void policyQuery.refetch() }
    : treeQuery.isError
      ? { error: treeQuery.error, retry: () => void treeQuery.refetch() }
      : settingsQuery.isError
        ? { error: settingsQuery.error, retry: () => void settingsQuery.refetch() }
        : null;

  const controlsDisabled = isLoading || Boolean(activeError) || !effective;

  const handleToggleEnabled = (nextEnabled: boolean) => {
    if (!effective) return;
    setDraft({
      enabled: nextEnabled,
      allowedDirPrefixes: [...effective.allowedDirPrefixes],
    });
  };

  const handleTreeCheck = (
    keys: React.Key[] | { checked: React.Key[]; halfChecked: React.Key[] },
  ) => {
    if (!effective) return;
    const rawKeys = (Array.isArray(keys) ? keys : keys.checked).map(String);
    const collapsed = collapseCheckedDirPrefixes(rawKeys, dirTreeData, excludedKeySet);
    setDraft({
      enabled: effective.enabled,
      allowedDirPrefixes: collapsed,
    });
  };

  return (
    <Card
      size="small"
      title={title}
      data-testid="mcp-passage-exposure-card"
      extra={
        <Space size="small">
          <Switch
            size="small"
            checked={effective?.enabled ?? false}
            disabled={controlsDisabled || saveMutation.isPending}
            onChange={handleToggleEnabled}
            aria-label="开放目录原段给外部助手"
            data-testid="mcp-passage-exposure-switch"
          />
          <Tooltip title="保存目录授权" trigger={["hover", "focus"]}>
            <Button
              size="small"
              type="primary"
              icon={<Save />}
              aria-label="保存目录授权"
              disabled={!dirty || controlsDisabled}
              loading={saveMutation.isPending}
              onClick={() => effective && saveMutation.mutate(effective)}
              data-testid="btn-save-mcp-passage-exposure"
            />
          </Tooltip>
        </Space>
      }
    >
      {isLoading ? (
        <div className="flex justify-center py-6" data-testid="mcp-passage-exposure-loading">
          <Spin />
        </div>
      ) : activeError ? (
        <QueryErrorState
          error={activeError.error}
          onRetry={activeError.retry}
          compact
          testId="mcp-passage-exposure-error"
        />
      ) : dirTreeData.length === 0 ? (
        <Empty
          image={Empty.PRESENTED_IMAGE_SIMPLE}
          description="当前知识库暂无可选目录"
          data-testid="mcp-passage-exposure-empty"
        />
      ) : (
        <div className="space-y-2" data-testid="mcp-passage-exposure-tree-wrap">
          <Tree
            checkable
            defaultExpandAll
            checkedKeys={checkedKeys}
            onCheck={handleTreeCheck}
            treeData={dirTreeData}
          />
        </div>
      )}
    </Card>
  );
}
