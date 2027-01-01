import { Button, Input, Typography, theme } from "antd";
import { FreshnessDot } from "./FreshnessDot";
import type { DriftProjection } from "./evidence-drift-projection";

function DriftActionBar({
  generatingSummary,
  refreshing,
  applyingSummary,
  canGenerate,
  canSync,
  canReanchor,
  hasManualSelection,
  onOpenReanchor,
  onOpenSource,
  onEnterEdit,
  onGenerate,
  onSync,
}: {
  readonly generatingSummary: boolean;
  readonly refreshing: boolean;
  readonly applyingSummary: boolean;
  readonly canGenerate: boolean;
  readonly canSync: boolean;
  readonly canReanchor: boolean;
  readonly hasManualSelection: boolean;
  readonly onOpenReanchor?: () => void;
  readonly onOpenSource?: () => void;
  readonly onEnterEdit?: () => void;
  readonly onGenerate: () => void;
  readonly onSync: () => void;
}) {
  const busy = refreshing || generatingSummary || applyingSummary;
  return (
    <div className="flex flex-wrap items-center justify-between gap-2">
      <FreshnessDot freshness="source_changed" showLabel />
      <div className="flex flex-wrap items-center gap-2">
        {canReanchor && onOpenReanchor ? (
          <Button
            size="small"
            disabled={busy}
            onClick={onOpenReanchor}
            data-testid="btn-reanchor-evidence"
          >
            {hasManualSelection ? "重选行" : "重新定位"}
          </Button>
        ) : null}
        {onOpenSource ? (
          <Button
            size="small"
            type="link"
            className="h-auto! px-1! py-0!"
            disabled={busy}
            onClick={onOpenSource}
            data-testid="btn-open-drift-source"
          >
            打开原文
          </Button>
        ) : null}
        {onEnterEdit ? (
          <Button
            size="small"
            type="link"
            className="h-auto! px-1! py-0!"
            disabled={busy}
            onClick={onEnterEdit}
            data-testid="btn-enter-edit-from-drift"
          >
            移除引用
          </Button>
        ) : null}
        <Button
          size="small"
          loading={generatingSummary}
          disabled={refreshing || applyingSummary || !canGenerate}
          onClick={onGenerate}
          data-testid="btn-regenerate-summary-from-drift"
        >
          重新生成简介
        </Button>
        <Button
          size="small"
          type="primary"
          loading={refreshing}
          disabled={generatingSummary || applyingSummary || !canSync}
          onClick={onSync}
          data-testid="btn-sync-evidence"
        >
          同步引用
        </Button>
      </div>
    </div>
  );
}

export function EvidenceDriftDiffBody({
  token,
  drift,
  suggestedSummary,
  applyingSummary,
  generatingSummary,
  refreshing,
  canReanchor,
  selectedLocator,
  setSuggestedSummary,
  onOpenReanchor,
  onOpenSource,
  onEnterEdit,
  onCancelSummary,
  onApplySummary,
  onGenerateSummary,
  onSync,
}: {
  readonly token: ReturnType<typeof theme.useToken>["token"];
  readonly drift: DriftProjection;
  readonly suggestedSummary: string | null;
  readonly applyingSummary: boolean;
  readonly generatingSummary: boolean;
  readonly refreshing: boolean;
  readonly canReanchor: boolean;
  readonly selectedLocator: string | null;
  readonly setSuggestedSummary: (next: string | null) => void;
  readonly onOpenReanchor?: () => void;
  readonly onOpenSource?: () => void;
  readonly onEnterEdit?: () => void;
  readonly onCancelSummary: () => void;
  readonly onApplySummary: () => void;
  readonly onGenerateSummary: () => void;
  readonly onSync: () => void;
}) {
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
        canGenerate={!drift.unresolvedTarget && Boolean(drift.lineNo)}
        canSync={Boolean(drift.currentText?.trim() && drift.currentSourceHash)}
        canReanchor={canReanchor}
        hasManualSelection={selectedLocator !== null}
        onOpenReanchor={onOpenReanchor}
        onOpenSource={onOpenSource}
        onEnterEdit={onEnterEdit}
        onGenerate={onGenerateSummary}
        onSync={onSync}
      />

      <DriftDiffColumns
        storedText={drift.storedText}
        currentText={drift.currentText}
        currentLabel={selectedLocator ? `当前原文（已选 ${selectedLocator}）` : "当前原文"}
        unresolvedText={
          drift.unresolvedTarget
            ? "原文无法唯一匹配，请点击「重新定位」选择新行，或打开原文核对后再更新引用。"
            : "目标行暂无文本，请打开原文核对。"
        }
      />

      {suggestedSummary !== null ? (
        <SuggestedSummaryDraftBox
          value={suggestedSummary}
          applying={applyingSummary}
          onChange={setSuggestedSummary}
          onCancel={onCancelSummary}
          onApply={onApplySummary}
        />
      ) : null}
    </div>
  );
}

export function SourceDeletedNotice({ onEnterEdit }: { readonly onEnterEdit?: () => void }) {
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
  currentLabel = "当前原文",
  unresolvedText = "目标行暂无文本，请打开原文核对。",
}: {
  readonly storedText: string;
  readonly currentText: string | null;
  readonly currentLabel?: string;
  readonly unresolvedText?: string;
}) {
  const { token } = theme.useToken();
  const cardStyle = {
    background: token.colorBgContainer,
    border: `1px solid ${token.colorBorderSecondary}`,
  };
  return (
    <div className="grid grid-cols-1 gap-2 xl:grid-cols-2">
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
          {currentLabel}
        </Typography.Text>
        <Typography.Text
          className="block whitespace-pre-wrap"
          style={{ color: currentText ? token.colorText : token.colorTextTertiary }}
          data-testid="evidence-drift-current"
        >
          {currentText ?? unresolvedText}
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
