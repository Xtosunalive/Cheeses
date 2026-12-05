import { QueryErrorState } from "@/components/shell/QueryErrorState";
import { DOMAIN_COLOR_HEX } from "@/lib/antd-theme";
import { apiClient } from "@/lib/api-client";
import { queryKeys } from "@/lib/query-keys";
import { toast } from "@/lib/toast";
import { clearDirtySession, useDirtySessionRegistration } from "@/lib/unsaved-guard";
import { DEFAULT_DOMAIN_ID, type ListDomainsResponse } from "@cheeses/shared";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  Alert,
  Button,
  Card,
  Empty,
  Popconfirm,
  Spin,
  Switch,
  Tooltip,
  Typography,
  theme,
} from "antd";
import { ArrowLeft, Save, Trash2 } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { type ZoneDraft, ZoneFormCards } from "./ZoneFormCards";

/**
 * 设置 → 知识域详情编辑页（`#/settings/zones/:id`，ADR-056）：
 * - 点击知识域卡片直达本页，以 `key={zoneId}` 隔离会话，彻底根治弹窗第二步缓存重置；
 * - 顶栏内联 `允许 AI / MCP 访问` 开关（即时落盘）+ 未保存离开守卫（`useDirtySessionRegistration`）；
 *   页头「返回知识域 / 删除 / 保存」为纯图标按钮（aria-label 同名，ADR-063）；
 * - 关联文档/目录复用文档库紧凑 `DataTree` 复选框视图，默认折叠、独立滚动、支持直跳文档库。
 */

export interface ZoneDetailPageProps {
  zoneId: string;
  onBack: () => void;
  onOpenDocument: (documentId: string) => void;
  onNameResolved?: (name: string) => void;
}

function serializeDraft(d: ZoneDraft): string {
  return JSON.stringify({
    name: d.name.trim(),
    description: d.description.trim(),
    color: d.color,
    matchTags: [...d.matchTags].sort(),
    conceptIds: [...d.conceptIds].sort(),
    linkedDocIds: [...d.linkedDocIds].sort(),
    linkedDirPrefixes: [...d.linkedDirPrefixes].sort(),
  });
}

export function ZoneDetailPage({
  zoneId,
  onBack,
  onOpenDocument,
  onNameResolved,
}: ZoneDetailPageProps) {
  const { token } = theme.useToken();
  const queryClient = useQueryClient();
  const sessionKey = `zone-edit-${zoneId}`;

  const domainsQuery = useQuery({
    queryKey: queryKeys.domains,
    queryFn: apiClient.listDomains,
    staleTime: 30_000,
  });

  const certifiedQuery = useQuery({
    queryKey: queryKeys.concepts({ status: "certified" }),
    queryFn: () => apiClient.listConcepts({ status: "certified" }),
    staleTime: 15_000,
  });

  const treeQuery = useQuery({
    queryKey: queryKeys.documentsTree(),
    queryFn: () => apiClient.getDocumentsTree(),
  });

  const domain = useMemo(
    () => domainsQuery.data?.domains.find((item) => item.id === zoneId),
    [domainsQuery.data, zoneId],
  );

  const attachedConceptIds = useMemo(() => {
    if (!certifiedQuery.data) return null;
    return certifiedQuery.data.items
      .filter((item) => (item.domain_ids ?? []).includes(zoneId))
      .map((item) => item.id);
  }, [certifiedQuery.data, zoneId]);

  const defaultFallbackConceptNames = useMemo(() => {
    if (!certifiedQuery.data) return [];
    return certifiedQuery.data.items
      .filter((item) => (item.domain_ids ?? []).includes(zoneId))
      .map((item) => item.name);
  }, [certifiedQuery.data, zoneId]);

  const [draft, setDraft] = useState<ZoneDraft | null>(null);
  const [baseline, setBaseline] = useState<ZoneDraft | null>(null);
  const [formError, setFormError] = useState<string | null>(null);
  // 仅镜像删除确认气泡的开关态：气泡打开期间强制收起「删除」的名称提示，避免两层浮层叠放。
  const [deleteConfirmOpen, setDeleteConfirmOpen] = useState(false);
  const dirtyRef = useRef(false);

  const dirty = Boolean(draft && baseline && serializeDraft(draft) !== serializeDraft(baseline));
  dirtyRef.current = dirty;

  useEffect(() => {
    if (domain?.name) {
      onNameResolved?.(domain.name);
    }
  }, [domain?.name, onNameResolved]);

  // 未产生本地脏改动前，始终与服务端最新权威数据（含刚保存后的重取结果）保持同步，
  // 杜绝旧缓存锁定或二次进入丢选；一旦进入脏态则不再覆盖用户正在编辑的草稿。
  useEffect(() => {
    if (!domain || dirtyRef.current) return;
    const synced: ZoneDraft = {
      name: domain.name,
      description: domain.description ?? "",
      color: domain.color,
      matchTags: [...domain.match_tags],
      conceptIds: attachedConceptIds ? [...attachedConceptIds] : [],
      linkedDocIds: [...domain.linked_doc_ids],
      linkedDirPrefixes: [...domain.linked_dir_prefixes],
    };
    setDraft(synced);
    setBaseline(synced);
  }, [domain, attachedConceptIds]);

  useDirtySessionRegistration(sessionKey, dirty, `知识域「${domain?.name ?? zoneId}」的未保存改动`);

  const refreshProjections = async () => {
    await queryClient.invalidateQueries({ queryKey: queryKeys.domains });
    await queryClient.invalidateQueries({ queryKey: ["concepts"] });
    await queryClient.invalidateQueries({ queryKey: ["documents-tree"] });
    await queryClient.invalidateQueries({ queryKey: queryKeys.graph() });
    await queryClient.invalidateQueries({ queryKey: queryKeys.systemStatus });
  };

  const toggleAccessibleMutation = useMutation({
    mutationFn: (aiAccessible: boolean) =>
      apiClient.updateDomain(zoneId, { ai_accessible: aiAccessible }),
    onSuccess: async (res) => {
      queryClient.setQueryData<ListDomainsResponse>(queryKeys.domains, (prev) =>
        prev
          ? {
              ontology_version: res.ontology_version,
              domains: prev.domains.map((item) => (item.id === zoneId ? res.domain : item)),
            }
          : prev,
      );
      await refreshProjections();
    },
    onError: (err) => {
      toast.error(err instanceof Error ? err.message : "更新访问授权失败，请重试。");
      void queryClient.invalidateQueries({ queryKey: queryKeys.domains });
    },
  });

  const saveMutation = useMutation({
    mutationFn: async (currentDraft: ZoneDraft) =>
      apiClient.updateDomain(zoneId, {
        name: currentDraft.name.trim(),
        description: currentDraft.description.trim(),
        color: currentDraft.color,
        match_tags: currentDraft.matchTags,
        linked_doc_ids: currentDraft.linkedDocIds,
        linked_dir_prefixes: currentDraft.linkedDirPrefixes,
        ...(zoneId === DEFAULT_DOMAIN_ID ? {} : { linked_concept_ids: currentDraft.conceptIds }),
      }),
    onSuccess: async (res, savedDraft) => {
      setFormError(null);
      const committed: ZoneDraft = {
        ...savedDraft,
        name: res.domain.name,
        description: res.domain.description ?? "",
        color: res.domain.color,
        matchTags: [...res.domain.match_tags],
        linkedDocIds: [...res.domain.linked_doc_ids],
        linkedDirPrefixes: [...res.domain.linked_dir_prefixes],
      };
      dirtyRef.current = false;
      setDraft(committed);
      setBaseline(committed);
      clearDirtySession(sessionKey);
      await refreshProjections();
      toast.success("已保存");
    },
    onError: (err) => {
      setFormError(err instanceof Error ? err.message : "保存失败，请重试。");
    },
  });

  const deleteMutation = useMutation({
    mutationFn: () => apiClient.deleteDomain(zoneId),
    onSuccess: async () => {
      clearDirtySession(sessionKey);
      toast.success("已删除知识域");
      await refreshProjections();
      onBack();
    },
    onError: (err) => {
      toast.error(err instanceof Error ? err.message : "删除失败，请重试。");
    },
  });

  const conceptOptions = useMemo(
    () =>
      (certifiedQuery.data?.items ?? []).map((item) => ({
        value: item.id,
        label: item.name,
        searchText: `${item.name} ${item.summary}`,
      })),
    [certifiedQuery.data],
  );

  if (domainsQuery.isLoading) {
    return (
      <div className="flex justify-center py-12">
        <Spin />
      </div>
    );
  }

  if (domainsQuery.isError) {
    return (
      <Card size="small">
        <QueryErrorState
          error={domainsQuery.error}
          onRetry={() => void domainsQuery.refetch()}
          compact
        />
      </Card>
    );
  }

  if (!domain || !draft) {
    return (
      <Card size="small" data-testid="zone-detail-not-found">
        <Empty description="未找到该知识域">
          <Button onClick={onBack}>返回知识域</Button>
        </Empty>
      </Card>
    );
  }

  const isDefault = domain.id === DEFAULT_DOMAIN_ID;
  const colorHex = DOMAIN_COLOR_HEX[draft.color] ?? token.colorPrimary;

  const handleSave = () => {
    if (!draft.name.trim()) {
      setFormError("知识域名称不能为空");
      return;
    }
    setFormError(null);
    saveMutation.mutate(draft);
  };

  return (
    <div className="flex flex-col gap-4" data-testid="zone-detail-page" data-zone-id={domain.id}>
      <div
        className="flex flex-wrap items-center justify-between gap-3 pb-3"
        style={{ borderBottom: `1px solid ${token.colorBorderSecondary}` }}
      >
        <div className="flex min-w-0 items-center gap-2.5">
          <Tooltip title="返回知识域" trigger={["hover", "focus"]}>
            <Button
              size="small"
              aria-label="返回知识域"
              icon={<ArrowLeft />}
              onClick={onBack}
              data-testid="btn-back-to-zones"
            />
          </Tooltip>
          <span
            aria-hidden="true"
            className="h-2.5 w-2.5 shrink-0 rounded-full"
            style={{ background: colorHex }}
          />
          <Typography.Title level={4} className="m-0! truncate">
            {domain.name}
          </Typography.Title>
        </div>

        <div className="flex shrink-0 flex-wrap items-center gap-2.5">
          <Tooltip title="开启后该域命中的文档与概念才允许被云端 AI / 本机 MCP 读取">
            <span className="flex items-center gap-1.5">
              <Typography.Text type="secondary" className="text-xs">
                允许 AI / MCP 访问
              </Typography.Text>
              <Switch
                size="small"
                checked={domain.ai_accessible}
                aria-label="允许 AI / MCP 访问"
                disabled={toggleAccessibleMutation.isPending}
                onChange={(next) => toggleAccessibleMutation.mutate(next)}
                data-testid={`zone-detail-ai-switch-${domain.id}`}
              />
            </span>
          </Tooltip>
          {!isDefault ? (
            <Popconfirm
              title="确认删除该知识域？"
              description="删除后关联概念将回挂默认知识域，关联文档/目录与标签一并解除。"
              okText="删除"
              cancelText="取消"
              okButtonProps={{ danger: true, loading: deleteMutation.isPending }}
              onOpenChange={setDeleteConfirmOpen}
              onConfirm={() => deleteMutation.mutate()}
            >
              <Tooltip
                title="删除"
                trigger={["hover", "focus"]}
                open={deleteConfirmOpen ? false : undefined}
              >
                <Button
                  size="small"
                  danger
                  aria-label="删除"
                  icon={<Trash2 />}
                  data-testid="btn-delete-zone"
                />
              </Tooltip>
            </Popconfirm>
          ) : null}
          <Tooltip title="保存" trigger={["hover", "focus"]}>
            <Button
              type="primary"
              aria-label="保存"
              icon={<Save />}
              disabled={!dirty}
              loading={saveMutation.isPending}
              onClick={handleSave}
              data-testid="btn-save-zone"
            />
          </Tooltip>
        </div>
      </div>

      {formError ? (
        <Alert type="error" showIcon title={formError} data-testid="zone-detail-error" />
      ) : null}

      <ZoneFormCards
        isDefault={isDefault}
        draft={draft}
        onPatchDraft={(patch) => setDraft((prev) => (prev ? { ...prev, ...patch } : prev))}
        conceptOptions={conceptOptions}
        defaultFallbackConceptNames={defaultFallbackConceptNames}
        conceptsLoading={certifiedQuery.isLoading}
        tree={treeQuery.data?.tree ?? []}
        treeLoading={treeQuery.isLoading}
        treeError={treeQuery.isError ? treeQuery.error : null}
        onRetryTree={() => void treeQuery.refetch()}
        onOpenDocument={onOpenDocument}
      />
    </div>
  );
}
