import { apiClient } from "@/lib/api-client";
import { ApiClientError } from "@/lib/api-client-core";
import { refreshConceptEvidence } from "@/lib/api-client-freshness";
import { isProposalQueuedResponse } from "@/lib/api-client-m17";
import { formatSummaryErrorMessage, v38ApiClient } from "@/lib/api-client-v38";
import { queryKeys } from "@/lib/query-keys";
import { useDirtySessionRegistration } from "@/lib/unsaved-guard";
import type { ConceptDetailResponse, EvidenceWithStatus } from "@cheeses/shared";
import { useQueryClient } from "@tanstack/react-query";
import { App, Button, Input, Typography, theme } from "antd";
import { useState } from "react";
import { FreshnessDot } from "./FreshnessDot";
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

function SourceDeletedNotice({ onEnterEdit }: { readonly onEnterEdit?: () => void }) {
  const { token } = theme.useToken();
  return (
    <div
      className="mt-1.5 flex flex-wrap items-center justify-between gap-2 rounded-[6px] px-3 py-2"
      style={{
        background: token.colorFillQuaternary,
        border: `1px solid ${token.colorBorderSecondary}`,
      }}
      data-testid="evidence-source-deleted-box"
    >
      <div className="flex flex-wrap items-center gap-2">
        <FreshnessDot freshness="source_deleted" showLabel />
        <Typography.Text type="secondary" className="micro">
          原文件已删除，无法同步，可在编辑态移除该条来源。
        </Typography.Text>
      </div>
      {onEnterEdit ? (
        <Button
          type="link"
          size="small"
          className="h-auto! px-0! py-0!"
          onClick={onEnterEdit}
          data-testid="btn-enter-edit-remove-deleted"
        >
          进入编辑
        </Button>
      ) : null}
    </div>
  );
}

function DriftDiffColumns({
  storedText,
  currentText,
}: {
  readonly storedText: string;
  readonly currentText: string | null;
}) {
  const { token } = theme.useToken();
  const cardStyle = {
    background: token.colorBgContainer,
    border: `1px solid ${token.colorBorderSecondary}`,
  };
  return (
    <div className="grid grid-cols-1 gap-2 md:grid-cols-2">
      <div className="space-y-1 rounded-[6px] p-2.5" style={cardStyle}>
        <Typography.Text type="secondary" className="micro block">
          原引用内容
        </Typography.Text>
        <Typography.Text
          className="block whitespace-pre-wrap"
          style={{ color: token.colorTextSecondary }}
          data-testid="evidence-drift-stored"
        >
          {storedText}
        </Typography.Text>
      </div>
      <div className="space-y-1 rounded-[6px] p-2.5" style={cardStyle}>
        <Typography.Text type="secondary" className="micro block">
          当前原文
        </Typography.Text>
        <Typography.Text
          className="block whitespace-pre-wrap"
          style={{ color: currentText ? token.colorText : token.colorTextTertiary }}
          data-testid="evidence-drift-current"
        >
          {currentText ?? "目标行暂无文本，请打开原文核对。"}
        </Typography.Text>
      </div>
    </div>
  );
}

function SuggestedSummaryDraftBox({
  value,
  applying,
  onChange,
  onCancel,
  onApply,
}: {
  readonly value: string;
  readonly applying: boolean;
  readonly onChange: (next: string) => void;
  readonly onCancel: () => void;
  readonly onApply: () => void;
}) {
  const { token } = theme.useToken();
  return (
    <div
      className="space-y-2 rounded-[6px] p-2.5"
      style={{
        background: token.colorBgContainer,
        border: `1px solid ${token.colorBorderSecondary}`,
      }}
      data-testid="suggested-summary-draft"
    >
      <Typography.Text type="secondary" className="micro block">
        建议简介
      </Typography.Text>
      <Input.TextArea
        value={value}
        onChange={(e) => onChange(e.target.value)}
        autoSize={{ minRows: 2, maxRows: 5 }}
        aria-label="建议简介"
      />
      <div className="flex items-center justify-end gap-2">
        <Button size="small" disabled={applying} onClick={onCancel}>
          取消
        </Button>
        <Button
          size="small"
          type="primary"
          loading={applying}
          disabled={!value.trim()}
          onClick={onApply}
          data-testid="btn-apply-suggested-summary"
        >
          应用并保存
        </Button>
      </div>
    </div>
  );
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

  const storedText = evidence.drift_diff?.stored_excerpt ?? evidence.excerpt;
  const currentText = evidence.drift_diff?.current_excerpt ?? null;
  const targetLocator = evidence.drift_diff?.current_locator ?? evidence.locator;
  const lineNo = parseEvidenceLineNo(targetLocator);

  const executeRefresh = async () => {
    setRefreshing(true);
    try {
      await refreshConceptEvidence(context.conceptId, {
        document_id: evidence.document_id,
        locator: evidence.locator,
        ...(targetLocator !== evidence.locator ? { new_locator: targetLocator } : {}),
        expected_file_sha256: context.fileSha256,
        ...(evidence.drift_diff?.current_content_hash
          ? { expected_source_content_hash: evidence.drift_diff.current_content_hash }
          : {}),
      });
      setSuggestedSummary(null);
      await invalidateConceptCaches();
      message.success("已同步引用");
    } catch (err) {
      if (err instanceof ApiClientError && err.status === 409 && context.onConflict) {
        context.onConflict();
        return;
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

  const handleGenerateSummary = async () => {
    if (!lineNo) {
      message.warning("该条引用缺少有效行号，无法生成建议简介");
      return;
    }
    setGeneratingSummary(true);
    try {
      const res = await v38ApiClient.generateDocumentSummaryAtLine(evidence.document_id, {
        line: lineNo,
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
      <div className="flex flex-wrap items-center justify-between gap-2">
        <FreshnessDot freshness="source_changed" showLabel />
        <div className="flex flex-wrap items-center gap-2">
          <Button
            size="small"
            loading={generatingSummary}
            disabled={refreshing || applyingSummary || !lineNo}
            onClick={() => void handleGenerateSummary()}
            data-testid="btn-regenerate-summary-from-drift"
          >
            重新生成简介
          </Button>
          <Button
            size="small"
            type="primary"
            loading={refreshing}
            disabled={generatingSummary || applyingSummary || !currentText?.trim()}
            onClick={handleRefresh}
            data-testid="btn-sync-evidence"
          >
            同步引用
          </Button>
        </div>
      </div>

      <DriftDiffColumns storedText={storedText} currentText={currentText} />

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
