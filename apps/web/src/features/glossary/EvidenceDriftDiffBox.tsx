import { apiClient } from "@/lib/api-client";
import { ApiClientError } from "@/lib/api-client-core";
import { refreshConceptEvidence } from "@/lib/api-client-freshness";
import { isProposalQueuedResponse } from "@/lib/api-client-m17";
import { formatSummaryErrorMessage, v38ApiClient } from "@/lib/api-client-v38";
import { queryKeys } from "@/lib/query-keys";
import { useDirtySessionRegistration } from "@/lib/unsaved-guard";
import type { ConceptDetailResponse, EvidenceWithStatus } from "@cheeses/shared";
import { useQueryClient } from "@tanstack/react-query";
import { App, theme } from "antd";
import { useState } from "react";
import {
  DriftActionBar,
  DriftDiffColumns,
  SourceDeletedNotice,
  SuggestedSummaryDraftBox,
} from "./EvidenceDriftParts";
import { parseEvidenceLineNo } from "./evidence-line";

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

function resolveDriftProjection(evidence: EvidenceWithStatus) {
  const driftDiff = evidence.drift_diff;
  const targetLocator = driftDiff?.current_locator ?? evidence.locator;
  return {
    storedText: driftDiff?.stored_excerpt ?? evidence.excerpt,
    currentText: driftDiff?.current_excerpt ?? null,
    targetLocator,
    unresolvedTarget: (driftDiff?.current_locator ?? null) === null,
    lineNo: parseEvidenceLineNo(targetLocator),
    currentSourceHash: driftDiff?.current_content_hash ?? null,
  };
}

/**
 * 概念详情「概览 → 来源证据」原地对照与基线同步卡（v3.11 ADR-133 / UI-R6-03）：
 * - `source_changed`：双列展示「原引用内容 / 当前原文」+「同步引用」（L1 确定性同步）
 *   +「重新生成简介」（复用 v3.10 按行摘要生成「建议简介」草稿区，人审后「应用并保存」）；
 * - `source_deleted`：红点 +「来源已删除」+「进入编辑」引导移除，不提供无意义的同步按钮。
 */
export function EvidenceDriftDiffBox({ evidence, context }: EvidenceDriftDiffBoxProps) {
  const { token } = theme.useToken();
  const { message, modal } = App.useApp();
  const queryClient = useQueryClient();

  const [refreshing, setRefreshing] = useState(false);
  const [generatingSummary, setGeneratingSummary] = useState(false);
  const [applyingSummary, setApplyingSummary] = useState(false);
  const [suggestedSummary, setSuggestedSummary] = useState<string | null>(null);

  useDirtySessionRegistration(
    `concept-drift-summary-${context.conceptId}-${evidence.document_id}-${evidence.locator}`,
    suggestedSummary !== null,
    `概念「${context.concept.name}」的未保存建议简介草稿`,
  );

  if (evidence.freshness !== "source_changed" && evidence.freshness !== "source_deleted") {
    return null;
  }

  const invalidateConceptCaches = async () => {
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: queryKeys.conceptDetail(context.conceptId) }),
      queryClient.invalidateQueries({ queryKey: ["concepts"] }),
    ]);
  };

  if (evidence.freshness === "source_deleted") {
    return <SourceDeletedNotice onEnterEdit={context.onEnterEdit} />;
  }

  const drift = resolveDriftProjection(evidence);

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
      await invalidateConceptCaches();
      message.success("已同步引用");
    } catch (err) {
      if (err instanceof ApiClientError && err.status === 409) {
        if (isSourceHashConflict(err)) {
          message.warning(err.message);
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

  return (
    <div
      className="mt-1.5 space-y-2.5 rounded-[6px] p-3"
      style={{
        background: token.colorFillQuaternary,
        border: `1px solid ${token.colorBorderSecondary}`,
      }}
      data-testid="evidence-drift-diff-box"
    >
      <DriftActionBar
        generatingSummary={generatingSummary}
        refreshing={refreshing}
        applyingSummary={applyingSummary}
        canGenerate={Boolean(drift.lineNo)}
        canSync={Boolean(drift.currentText?.trim() && drift.currentSourceHash)}
        onGenerate={handleGenerateSummary}
        onSync={handleRefresh}
      />

      <DriftDiffColumns
        storedText={drift.storedText}
        currentText={drift.currentText}
        unresolvedText={
          drift.unresolvedTarget
            ? "原文无法唯一匹配，请打开原文核对后再更新引用。"
            : "目标行暂无文本，请打开原文核对。"
        }
      />

      {suggestedSummary !== null ? (
        <SuggestedSummaryDraftBox
          value={suggestedSummary}
          applying={applyingSummary}
          onChange={setSuggestedSummary}
          onCancel={() => setSuggestedSummary(null)}
          onApply={() => void handleApplySummary()}
        />
      ) : null}
    </div>
  );
}
