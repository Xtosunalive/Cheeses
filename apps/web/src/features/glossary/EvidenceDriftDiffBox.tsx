import { apiClient } from "@/lib/api-client";
import { ApiClientError } from "@/lib/api-client-core";
import { refreshConceptEvidence } from "@/lib/api-client-freshness";
import { isProposalQueuedResponse } from "@/lib/api-client-m17";
import { formatSummaryErrorMessage, v38ApiClient } from "@/lib/api-client-v38";
import { queryKeys } from "@/lib/query-keys";
import { useDirtySessionRegistration } from "@/lib/unsaved-guard";
import type { ConceptDetailResponse, EvidenceWithStatus } from "@cheeses/shared";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { App, theme } from "antd";
import { useCallback, useEffect, useState } from "react";
import { EvidenceDriftDiffBody, SourceDeletedNotice } from "./EvidenceDriftParts";
import {
  type ManualDriftSelection,
  applyManualDriftSelection,
  resolveDriftProjection,
  useClearDraftWhenTargetUnresolved,
} from "./evidence-drift-projection";
import { EvidenceLinePickerModal } from "./evidence-line";

export interface EvidenceFreshnessContext {
  readonly conceptId: string;
  readonly fileSha256: string;
  readonly concept: ConceptDetailResponse["concept"];
  readonly onConflict?: () => void;
  readonly onEnterEdit?: () => void;
}

export interface EvidenceDriftDiffBoxProps {
  readonly evidence: EvidenceWithStatus;
  readonly context: EvidenceFreshnessContext;
  readonly onOpenSource?: () => void;
}

function isSourceHashConflict(err: ApiClientError): boolean {
  return (
    Array.isArray(err.details) &&
    err.details.some(
      (item) =>
        typeof item === "object" &&
        item !== null &&
        (item as { field?: unknown }).field === "expected_source_content_hash",
    )
  );
}

function useEvidenceDriftActions({
  evidence,
  context,
  drift,
  suggestedSummary,
  setSuggestedSummary,
  onResetManualSelection,
}: {
  readonly evidence: EvidenceWithStatus;
  readonly context: EvidenceFreshnessContext;
  readonly drift: ReturnType<typeof applyManualDriftSelection>;
  readonly suggestedSummary: string | null;
  readonly setSuggestedSummary: (next: string | null) => void;
  readonly onResetManualSelection: () => void;
}) {
  const { message, modal } = App.useApp();
  const queryClient = useQueryClient();
  const [refreshing, setRefreshing] = useState(false);
  const [generatingSummary, setGeneratingSummary] = useState(false);
  const [applyingSummary, setApplyingSummary] = useState(false);

  const invalidateConceptCaches = async () => {
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: queryKeys.conceptDetail(context.conceptId) }),
      queryClient.invalidateQueries({ queryKey: ["concepts"] }),
    ]);
  };

  const executeRefresh = async () => {
    if (!drift.currentSourceHash) {
      message.warning("缺少当前来源文档版本信息，请先刷新页面后再试");
      return;
    }
    setRefreshing(true);
    try {
      await refreshConceptEvidence(context.conceptId, {
        document_id: evidence.document_id,
        locator: evidence.locator,
        ...(drift.targetLocator !== evidence.locator ? { new_locator: drift.targetLocator } : {}),
        expected_file_sha256: context.fileSha256,
        expected_source_content_hash: drift.currentSourceHash,
      });
      setSuggestedSummary(null);
      onResetManualSelection();
      await invalidateConceptCaches();
      message.success("已同步引用");
    } catch (err) {
      if (err instanceof ApiClientError && err.status === 409) {
        if (isSourceHashConflict(err)) {
          message.warning(err.message);
          onResetManualSelection();
          await invalidateConceptCaches();
          return;
        }
        if (context.onConflict) {
          context.onConflict();
          return;
        }
      }
      message.error(err instanceof Error ? err.message : "同步引用失败，请重试");
    } finally {
      setRefreshing(false);
    }
  };

  const handleRefresh = () => {
    if (suggestedSummary !== null) {
      modal.confirm({
        title: "放弃未保存的建议简介？",
        content:
          "同步引用后当前对比区将收起，未保存的建议简介草稿会丢失。建议先点击「应用并保存」，或确认继续同步引用。",
        okText: "继续同步引用",
        cancelText: "取消",
        onOk: () => executeRefresh(),
      });
      return;
    }
    void executeRefresh();
  };

  const executeGenerateSummary = async () => {
    if (!drift.lineNo) {
      message.warning("该条引用缺少有效行号，无法生成建议简介");
      return;
    }
    setGeneratingSummary(true);
    try {
      const res = await v38ApiClient.generateDocumentSummaryAtLine(evidence.document_id, {
        line: drift.lineNo,
        force: true,
      });
      const text = res.l0?.trim();
      if (text) {
        setSuggestedSummary(text);
      } else {
        message.error(formatSummaryErrorMessage(res.error_message ?? "summary_generation_failed"));
      }
    } catch (err) {
      message.error(
        err instanceof Error ? err.message : formatSummaryErrorMessage("summary_generation_failed"),
      );
    } finally {
      setGeneratingSummary(false);
    }
  };

  const handleGenerateSummary = () => {
    if (suggestedSummary !== null) {
      modal.confirm({
        title: "覆盖当前建议简介草稿？",
        content: "重新生成将替换当前已编辑的建议简介内容，是否继续？",
        okText: "继续重新生成",
        cancelText: "取消",
        onOk: () => executeGenerateSummary(),
      });
      return;
    }
    void executeGenerateSummary();
  };

  const handleApplySummary = async () => {
    const trimmed = suggestedSummary?.trim() ?? "";
    if (!trimmed) return;
    setApplyingSummary(true);
    try {
      const res = await apiClient.updateConcept(context.conceptId, {
        name: context.concept.name,
        type: context.concept.type ?? null,
        aliases: context.concept.aliases,
        summary: trimmed,
        key_points: context.concept.key_points,
        tags: context.concept.tags,
        properties: context.concept.properties,
        domain_ids: context.concept.domain_ids,
        expected_file_sha256: context.fileSha256,
      });
      setSuggestedSummary(null);
      await invalidateConceptCaches();
      if (isProposalQueuedResponse(res)) {
        message.info("已提交变更申请，等待域维护者审批");
      } else {
        message.success("已更新简介");
      }
    } catch (err) {
      if (err instanceof ApiClientError && err.status === 409 && context.onConflict) {
        context.onConflict();
        return;
      }
      message.error(err instanceof Error ? err.message : "更新简介失败，请重试");
    } finally {
      setApplyingSummary(false);
    }
  };

  return {
    refreshing,
    generatingSummary,
    applyingSummary,
    handleRefresh,
    handleGenerateSummary,
    handleApplySummary,
  };
}

/**
 * 概念详情「概览 → 来源证据」原地对照与基线同步卡（v3.11 ADR-133 / v3.14 ADR-134 / #325）：
 * - `source_changed`：双列展示「原引用内容 / 当前原文」+「同步引用」（L1 确定性同步）
 *   +「重新生成简介」（复用 v3.10 按行摘要生成「建议简介」草稿区，人审后「应用并保存」）；
 *   无法自动唯一匹配时提供「重新定位」行选择器（拉取源文档只读行点选后即时激活同步与生成）；
 * - `source_deleted`：红点 +「来源已删除」+「进入编辑」引导移除，不提供无意义的同步按钮。
 */
export function EvidenceDriftDiffBox({
  evidence,
  context,
  onOpenSource,
}: EvidenceDriftDiffBoxProps) {
  const { token } = theme.useToken();
  const { modal } = App.useApp();

  const [suggestedSummary, setSuggestedSummary] = useState<string | null>(null);
  const [pickerOpen, setPickerOpen] = useState(false);
  const [manualSelection, setManualSelection] = useState<ManualDriftSelection | null>(null);
  const clearSuggestedSummary = useCallback(() => setSuggestedSummary(null), []);
  const resetManualSelection = useCallback(() => setManualSelection(null), []);

  const evidenceIdentity = `${evidence.document_id}:${evidence.locator}:${evidence.content_hash}:${evidence.drift_diff?.current_content_hash ?? ""}`;
  useEffect(() => {
    void evidenceIdentity;
    setManualSelection(null);
    setPickerOpen(false);
  }, [evidenceIdentity]);

  useDirtySessionRegistration(
    `concept-drift-summary-${context.conceptId}-${evidence.document_id}-${evidence.locator}`,
    suggestedSummary !== null,
    `概念「${context.concept.name}」的未保存建议简介草稿`,
  );

  const canReanchor =
    evidence.freshness === "source_changed" &&
    evidence.source_exists &&
    evidence.can_open_source !== false;

  const sourceDocQuery = useQuery({
    queryKey: ["evidence-reanchor-doc", evidence.document_id],
    queryFn: () => apiClient.getDocumentDetail(evidence.document_id),
    enabled: pickerOpen && canReanchor,
    staleTime: 0,
  });

  const baseDrift = resolveDriftProjection(evidence);
  const drift = applyManualDriftSelection(baseDrift, manualSelection);

  useClearDraftWhenTargetUnresolved(drift.unresolvedTarget, clearSuggestedSummary);

  const actions = useEvidenceDriftActions({
    evidence,
    context,
    drift,
    suggestedSummary,
    setSuggestedSummary,
    onResetManualSelection: resetManualSelection,
  });

  if (evidence.freshness !== "source_changed" && evidence.freshness !== "source_deleted") {
    return null;
  }

  if (evidence.freshness === "source_deleted") {
    return <SourceDeletedNotice onEnterEdit={context.onEnterEdit} />;
  }

  const handleOpenReanchor = () => {
    if (suggestedSummary !== null) {
      modal.confirm({
        title: "放弃未保存的建议简介？",
        content: "重新定位目标行后，当前未保存的建议简介草稿将丢失，是否继续？",
        okText: "继续重新定位",
        cancelText: "取消",
        onOk: () => {
          setSuggestedSummary(null);
          setPickerOpen(true);
        },
      });
      return;
    }
    setPickerOpen(true);
  };

  return (
    <>
      <EvidenceDriftDiffBody
        token={token}
        drift={drift}
        suggestedSummary={suggestedSummary}
        applyingSummary={actions.applyingSummary}
        generatingSummary={actions.generatingSummary}
        refreshing={actions.refreshing}
        canReanchor={canReanchor}
        selectedLocator={manualSelection?.locator ?? null}
        setSuggestedSummary={setSuggestedSummary}
        onOpenReanchor={handleOpenReanchor}
        onOpenSource={onOpenSource}
        onEnterEdit={context.onEnterEdit}
        onCancelSummary={clearSuggestedSummary}
        onApplySummary={() => void actions.handleApplySummary()}
        onGenerateSummary={actions.handleGenerateSummary}
        onSync={actions.handleRefresh}
      />
      {canReanchor ? (
        <EvidenceLinePickerModal
          open={pickerOpen}
          documentLabel={
            sourceDocQuery.data?.document.relative_path ||
            evidence.relative_path ||
            evidence.document_title ||
            evidence.document_id
          }
          originalLocator={evidence.locator}
          selectedLocator={manualSelection?.locator ?? null}
          markdown={sourceDocQuery.data?.content_markdown ?? null}
          loading={sourceDocQuery.isLoading}
          error={sourceDocQuery.isError ? sourceDocQuery.error : null}
          onRetry={() => void sourceDocQuery.refetch()}
          onSelect={(line) => {
            setManualSelection({
              locator: line.locator,
              lineNo: line.lineNo,
              excerpt: line.text,
              sourceContentHash:
                sourceDocQuery.data?.document.content_hash ?? baseDrift.currentSourceHash,
            });
            setPickerOpen(false);
          }}
          onClose={() => setPickerOpen(false)}
        />
      ) : null}
    </>
  );
}
