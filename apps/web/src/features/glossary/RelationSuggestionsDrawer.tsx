import { QueryErrorState } from "@/components/shell/QueryErrorState";
import { ApiClientError, apiClient } from "@/lib/api-client";
import { toast } from "@/lib/toast";
import { type RelationSuggestion, relationTypeDisplayName } from "@cheeses/shared";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  Alert,
  Button,
  Drawer,
  Empty,
  Input,
  Modal,
  Popconfirm,
  Progress,
  Select,
  Spin,
  Tooltip,
  Typography,
  theme,
} from "antd";
import { ArrowRight, RefreshCw } from "lucide-react";
import { useEffect, useState } from "react";
import { RelationPreviewCard } from "./RelationPreviewCard";

export interface RelationSuggestionsDrawerProps {
  open: boolean;
  onClose: () => void;
  /** 域工作区内打开时限定扫描范围（缺省全库）。 */
  domainId?: string;
}

const STEWARD_WARNING = "涉及跨人或跨知识域，确认后将转目标知识域维护者审批";

/** 建图建议抽屉（v3.0 M23 / VAL-15）：共现 ‖ 拓扑双路隔离展示；落盘前必经只读预览。 */
export function RelationSuggestionsDrawer({
  open,
  onClose,
  domainId,
}: RelationSuggestionsDrawerProps) {
  const { token } = theme.useToken();
  const queryClient = useQueryClient();
  const [selectedTypes, setSelectedTypes] = useState<Record<string, string>>({});
  const [previewedKeys, setPreviewedKeys] = useState<ReadonlySet<string>>(new Set());
  const [previewFingerprint, setPreviewFingerprint] = useState<string | null>(null);
  const [rationale, setRationale] = useState("");
  const [acceptError, setAcceptError] = useState<string | null>(null);

  const suggestionsQuery = useQuery({
    queryKey: ["assist-relation-suggestions", domainId ?? null],
    queryFn: () =>
      apiClient.fetchRelationSuggestions(domainId ? { domain_id: domainId } : undefined),
    enabled: open,
  });

  // 打开即重置选择与已预览标记（跨开合防串态）
  useEffect(() => {
    if (open) {
      setSelectedTypes({});
      setPreviewedKeys(new Set());
      setPreviewFingerprint(null);
    }
  }, [open]);
  const items = suggestionsQuery.data?.items ?? [];

  const typeName = (key: string): string =>
    suggestionsQuery.data?.allowed_relation_types.find((def) => def.key === key)?.display_name ??
    relationTypeDisplayName(key);

  const rejectMutation = useMutation({
    mutationFn: (suggestion: RelationSuggestion) =>
      apiClient.rejectRelationSuggestion({
        fingerprint: suggestion.fingerprint,
        source_id: suggestion.source.concept_id,
        target_id: suggestion.target.concept_id,
        relation_type: suggestion.recommended_relation_type,
      }),
    onSuccess: async () => {
      toast.success("已永久忽略该建议，以后不会再出现");
      // 全量失效联动缓存：概念列表 / 待确认徽标 / 图谱 / 提案队列即时刷新（与 CreateRelationDialog 同口径）
      await queryClient.invalidateQueries();
    },
    onError: (err) =>
      toast.error(err instanceof ApiClientError ? err.message : "忽略建议失败，请重试。"),
  });

  const acceptMutation = useMutation({
    mutationFn: (input: { suggestion: RelationSuggestion; relationType: string }) =>
      apiClient.acceptRelationSuggestion({
        fingerprint: input.suggestion.fingerprint,
        source_id: input.suggestion.source.concept_id,
        target_id: input.suggestion.target.concept_id,
        relation_type: input.relationType,
        rationale: rationale.trim(),
      }),
    onSuccess: async (res) => {
      toast.success(res.queued ? "已转维护者审批" : "已写入关系图谱");
      setPreviewFingerprint(null);
      setAcceptError(null);
      await queryClient.invalidateQueries();
    },
    onError: (err) => {
      setAcceptError(err instanceof ApiClientError ? err.message : "写入关系失败，请重试。");
    },
  });

  const previewSuggestion =
    previewFingerprint !== null
      ? (items.find((item) => item.fingerprint === previewFingerprint) ?? null)
      : null;
  const previewType = previewSuggestion
    ? (selectedTypes[previewSuggestion.fingerprint] ?? previewSuggestion.recommended_relation_type)
    : "";
  const previewKey = previewSuggestion ? `${previewSuggestion.fingerprint}|${previewType}` : "";

  const previewQuery = useQuery({
    queryKey: [
      "assist-relation-preview",
      previewSuggestion?.source.concept_id ?? null,
      previewSuggestion?.target.concept_id ?? null,
      previewType || null,
    ],
    queryFn: () =>
      apiClient.fetchRelationPreview({
        source_id: previewSuggestion?.source.concept_id ?? "",
        target_id: previewSuggestion?.target.concept_id ?? "",
        relation_type: previewType,
      }),
    enabled: previewSuggestion !== null && previewType !== "",
  });

  // 预览数据就绪即登记 fingerprint|relation_type 为已预览（落盘按钮解锁前提）
  useEffect(() => {
    if (previewQuery.data && previewKey) {
      setPreviewedKeys((prev) => (prev.has(previewKey) ? prev : new Set(prev).add(previewKey)));
    }
  }, [previewQuery.data, previewKey]);

  const openPreview = (suggestion: RelationSuggestion) => {
    setAcceptError(null);
    setPreviewFingerprint(suggestion.fingerprint);
    setRationale(suggestion.rationale_draft);
  };
  const closePreview = () => {
    setPreviewFingerprint(null);
    setAcceptError(null);
  };

  const confirmDisabled =
    !previewKey ||
    !previewedKeys.has(previewKey) ||
    rationale.trim().length === 0 ||
    previewQuery.data?.would_create_cycle === true ||
    previewQuery.data?.relation_type_allowed === false ||
    previewQuery.data?.already_exists === true;

  const busy = acceptMutation.isPending || rejectMutation.isPending;

  return (
    <>
      <Drawer
        open={open}
        onClose={onClose}
        title="建图建议"
        width={720}
        destroyOnHidden
        extra={
          <Tooltip title="重新扫描" trigger={["hover", "focus"]}>
            <Button
              type="text"
              size="small"
              aria-label="重新扫描"
              icon={<RefreshCw aria-hidden="true" />}
              loading={suggestionsQuery.isFetching}
              onClick={() => void suggestionsQuery.refetch()}
              data-testid="btn-refresh-relation-suggestions"
            />
          </Tooltip>
        }
      >
        <div className="space-y-3" data-testid="relation-suggestion-drawer">
          {suggestionsQuery.isLoading ? (
            <div className="flex justify-center py-12">
              <Spin />
            </div>
          ) : suggestionsQuery.isError ? (
            <QueryErrorState
              error={suggestionsQuery.error}
              onRetry={() => void suggestionsQuery.refetch()}
              compact
              testId="relation-suggestions-error"
            />
          ) : items.length === 0 ? (
            <Empty description="暂无建图建议" data-testid="relation-suggestion-empty" />
          ) : (
            <>
              <Typography.Text type="secondary">
                共 {suggestionsQuery.data?.total ?? 0} 条建议，可用关系类型{" "}
                {suggestionsQuery.data?.allowed_relation_types.length ?? 0}
              </Typography.Text>
              {items.map((suggestion) => {
                const currentType =
                  selectedTypes[suggestion.fingerprint] ?? suggestion.recommended_relation_type;
                return (
                  <div
                    key={suggestion.fingerprint}
                    data-testid="relation-suggestion-row"
                    className="space-y-2 rounded-lg p-3"
                    style={{ border: `1px solid ${token.colorBorderSecondary}` }}
                  >
                    <div className="flex flex-wrap items-center gap-1.5">
                      <Typography.Text strong>{suggestion.source.name}</Typography.Text>
                      <span aria-hidden="true" style={{ color: token.colorTextQuaternary }}>
                        —
                      </span>
                      <Select<string>
                        size="small"
                        value={currentType}
                        onChange={(value) =>
                          setSelectedTypes((prev) => ({
                            ...prev,
                            [suggestion.fingerprint]: value,
                          }))
                        }
                        options={suggestion.allowed_relation_types.map((key) => ({
                          value: key,
                          label: typeName(key),
                        }))}
                        className="min-w-[104px]"
                        popupMatchSelectWidth={false}
                        aria-label="关系类型"
                        data-testid={`select-relation-type-${suggestion.fingerprint}`}
                      />
                      <ArrowRight aria-hidden="true" style={{ color: token.colorTextQuaternary }} />
                      <Typography.Text strong>{suggestion.target.name}</Typography.Text>
                    </div>

                    {/* 双路得分严格分区：文档共现 ‖ 已确认边图拓扑，综合分独立行 */}
                    <div className="grid grid-cols-2 gap-3">
                      <div className="space-y-1">
                        <Typography.Text type="secondary">文档共现分</Typography.Text>
                        <Progress
                          percent={Math.round(suggestion.cooccurrence.score * 100)}
                          size="small"
                          className="mb-0!"
                        />
                        <Tooltip
                          title={
                            <div className="space-y-0.5">
                              {suggestion.cooccurrence.shared_docs.map((doc) => (
                                <div key={doc.document_id}>
                                  {doc.relative_path || doc.title || "受保护来源"}
                                </div>
                              ))}
                            </div>
                          }
                        >
                          <Typography.Text type="secondary" className="micro cursor-default">
                            共同文档 {suggestion.cooccurrence.shared_doc_count}
                          </Typography.Text>
                        </Tooltip>
                      </div>
                      <div className="space-y-1">
                        <Typography.Text type="secondary">已确认边图拓扑分</Typography.Text>
                        <Progress
                          percent={Math.round(suggestion.topology.score * 100)}
                          size="small"
                          className="mb-0!"
                        />
                        <Typography.Text type="secondary" className="micro block truncate!">
                          共同邻居 {suggestion.topology.common_neighbor_count}
                          {suggestion.topology.common_neighbor_names.length > 0
                            ? `：${suggestion.topology.common_neighbor_names.join("、")}`
                            : ""}
                        </Typography.Text>
                        <Typography.Text type="secondary" className="micro block">
                          Adamic-Adar {suggestion.topology.adamic_adar.toFixed(2)}
                        </Typography.Text>
                      </div>
                    </div>
                    <div className="flex items-center gap-2">
                      <Typography.Text type="secondary">综合分</Typography.Text>
                      <Progress
                        percent={Math.round(suggestion.combined_score * 100)}
                        size="small"
                        className="mb-0! min-w-0 flex-1"
                      />
                    </div>

                    <Typography.Paragraph className="mb-0!" type="secondary">
                      {suggestion.rationale_draft}
                    </Typography.Paragraph>

                    {suggestion.requires_steward_approval ? (
                      <Alert type="warning" showIcon title={STEWARD_WARNING} />
                    ) : null}

                    <div className="flex items-center justify-end gap-1.5">
                      <Popconfirm
                        title="确认永久忽略该建议？"
                        description="忽略后该建议不再出现在建图扫描中（写入裁决记录，不可恢复）。"
                        okText="确认忽略"
                        cancelText="取消"
                        okButtonProps={{ danger: true }}
                        onConfirm={() => rejectMutation.mutate(suggestion)}
                      >
                        <Button
                          type="text"
                          size="small"
                          disabled={busy}
                          data-testid={`btn-ignore-suggestion-${suggestion.fingerprint}`}
                        >
                          忽略
                        </Button>
                      </Popconfirm>
                      <Button
                        size="small"
                        disabled={busy}
                        onClick={() => openPreview(suggestion)}
                        data-testid={`btn-preview-suggestion-${suggestion.fingerprint}`}
                      >
                        写入前预览
                      </Button>
                    </div>
                  </div>
                );
              })}
            </>
          )}
        </div>
      </Drawer>

      <Modal
        open={previewSuggestion !== null}
        onCancel={closePreview}
        title={
          previewSuggestion
            ? `写入前预览（${previewSuggestion.source.name} → ${previewSuggestion.target.name}）`
            : "写入前预览"
        }
        width={640}
        destroyOnHidden
        footer={[
          <Button key="cancel" onClick={closePreview} data-testid="btn-cancel-relation-preview">
            取消
          </Button>,
          <Button
            key="confirm"
            type="primary"
            disabled={confirmDisabled}
            loading={acceptMutation.isPending}
            onClick={() => {
              if (previewSuggestion) {
                acceptMutation.mutate({ suggestion: previewSuggestion, relationType: previewType });
              }
            }}
            data-testid="btn-confirm-relation"
          >
            确认并落盘
          </Button>,
        ]}
      >
        <div className="space-y-3" data-testid="relation-preview-modal">
          {previewQuery.isLoading ? (
            <div className="flex justify-center py-8">
              <Spin />
            </div>
          ) : previewQuery.isError ? (
            <QueryErrorState
              error={previewQuery.error}
              onRetry={() => void previewQuery.refetch()}
              compact
              testId="relation-preview-error"
            />
          ) : previewQuery.data && previewSuggestion ? (
            <>
              <RelationPreviewCard
                preview={previewQuery.data}
                relationTypeDisplayName={typeName(previewType)}
              />
              <div>
                <Typography.Text type="secondary" className="mb-1 block">
                  落盘理由
                </Typography.Text>
                <Input.TextArea
                  rows={2}
                  maxLength={200}
                  value={rationale}
                  onChange={(e) => setRationale(e.target.value)}
                  placeholder="填写落盘理由（必填）"
                  data-testid="relation-rationale-input"
                />
              </div>
              {acceptError ? <Alert type="error" showIcon title={acceptError} /> : null}
            </>
          ) : null}
        </div>
      </Modal>
    </>
  );
}
