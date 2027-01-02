import { QueryErrorState } from "@/components/shell/QueryErrorState";
import { SemanticPageTitle } from "@/components/shell/SemanticPageTitle";
import { SidePanel, SidePanelSection } from "@/components/shell/SidePanel";
import { SinglePageView } from "@/components/shell/SinglePageView";
import { ApiClientError } from "@/lib/api-client";
import { useOptionalAuth } from "@/lib/auth-context";
import { Alert, Button, Card, Popconfirm, Spin, theme } from "antd";
import { EvidenceSection } from "./CertifiedDetailSections";
import { ConceptBasicsCard } from "./ConceptBasicsCard";
import { ChipListEditor } from "./ConceptFormFields";
import { DuplicateNameAlert } from "./DuplicateNameAlert";
import { PendingDetailHeaderBar } from "./PendingDetailHeaderBar";
import { PendingDomainSelect } from "./PendingDomainSelect";
import { PendingKeyPointsCollapse } from "./PendingKeyPointsCollapse";
import { PendingPropertiesCollapse } from "./PendingPropertiesCollapse";
import { evidenceKey } from "./evidence-line";
import { usePendingConceptConfirmForm } from "./usePendingConceptConfirmForm";

export interface PendingConceptDetailProps {
  pendingKey: string;
  mode?: "page" | "drawer";
  suggestedTags?: string[];
  onConfirmed: (conceptId: string) => void;
  onRejected: () => void;
  onBackToOrigin?: () => void;
  onOpenDocument: (documentId: string, lineNo?: number) => void;
  onTitleResolved?: (title: string) => void;
}

function PendingConceptErrorCard({
  error,
  mode,
  onRejected,
  onRetry,
}: {
  error: unknown;
  mode: "page" | "drawer";
  onRejected: () => void;
  onRetry: () => void;
}) {
  const { token } = theme.useToken();
  const isNotFound = error instanceof ApiClientError && error.status === 404;
  return (
    <div className="flex h-full items-center justify-center p-6">
      <Card className="w-full max-w-[420px] text-center">
        {isNotFound ? (
          <>
            <p className="mb-3" style={{ color: token.colorText }}>
              该待确认概念不存在或已被处理。
            </p>
            <Button size="small" onClick={onRejected}>
              {mode === "drawer" ? "关闭" : "返回概念库"}
            </Button>
          </>
        ) : (
          <QueryErrorState
            error={error}
            onRetry={onRetry}
            compact
            extraAction={{
              label: mode === "drawer" ? "关闭" : "返回概念库",
              onClick: onRejected,
            }}
          />
        )}
      </Card>
    </div>
  );
}

function PendingConceptActionButtons({
  mode,
  rejectPending,
  confirmPending,
  onReject,
  onConfirm,
}: {
  mode: "page" | "drawer";
  rejectPending: boolean;
  confirmPending: boolean;
  onReject: () => void;
  onConfirm: () => void;
}) {
  return (
    <div className="flex shrink-0 items-center gap-2">
      <Popconfirm
        title="确认永久忽略该待确认概念？"
        description="忽略后该候选将写入永久驳回记录，以后不会再出现。"
        okText="永久忽略"
        cancelText="取消"
        okButtonProps={{ danger: true, loading: rejectPending }}
        onConfirm={onReject}
      >
        <Button loading={rejectPending} disabled={confirmPending} data-testid="btn-reject-concept">
          {rejectPending ? "处理中..." : "忽略"}
        </Button>
      </Popconfirm>
      <Button
        type="primary"
        className={mode === "drawer" ? "flex-1" : undefined}
        onClick={onConfirm}
        loading={confirmPending}
        disabled={rejectPending}
        data-testid="btn-confirm-concept"
      >
        {confirmPending ? "保存中..." : "确认保存"}
      </Button>
    </div>
  );
}

export function PendingConceptDetail({
  pendingKey,
  mode = "page",
  suggestedTags,
  onConfirmed,
  onRejected,
  onBackToOrigin,
  onOpenDocument,
  onTitleResolved,
}: PendingConceptDetailProps) {
  const { token } = theme.useToken();
  const auth = useOptionalAuth();
  const isSingleUserMode = auth?.status?.auth_mode === "disabled_local_only";
  const form = usePendingConceptConfirmForm({
    pendingKey,
    onConfirmed,
    onRejected,
    onTitleResolved,
  });
  if (form.detailQuery.isLoading) {
    return (
      <div className="flex h-full min-h-[200px] items-center justify-center">
        <Spin />
      </div>
    );
  }

  // AC-R7-07 诚实四态：按 ApiClientError.status 分流 404 与网络/服务错误，就近重试
  if (form.detailQuery.isError || !form.detailQuery.data) {
    return (
      <PendingConceptErrorCard
        error={form.detailQuery.error}
        mode={mode}
        onRejected={onRejected}
        onRetry={() => void form.detailQuery.refetch()}
      />
    );
  }

  const data = form.detailQuery.data;
  const busy = form.confirmMutation.isPending || form.rejectMutation.isPending;

  const actionButtons = (
    <PendingConceptActionButtons
      mode={mode}
      rejectPending={form.rejectMutation.isPending}
      confirmPending={form.confirmMutation.isPending}
      onReject={form.handleReject}
      onConfirm={form.handleConfirm}
    />
  );

  const editorSections = (
    <div className="flex flex-col gap-7" data-testid="pending-concept-detail">
      {mode === "page" ? <SemanticPageTitle title={form.name || data.name} /> : null}
      <PendingDetailHeaderBar
        data={data}
        name={form.name}
        mode={mode}
        actionButtons={actionButtons}
        onBackToOrigin={onBackToOrigin}
      />

      {isSingleUserMode ? null : (
        <Alert
          type="info"
          showIcon
          title="出处摘录将对团队可见：确认保存后，本概念的来源摘录将对所有协作成员可见。"
          data-testid="confirm-excerpt-visibility-notice"
        />
      )}

      {form.errorMsg ? (
        <div data-testid="pending-form-error">
          <Alert type="error" showIcon title={form.errorMsg} />
        </div>
      ) : null}

      <DuplicateNameAlert candidateName={form.name} candidateAliases={form.aliases} />

      <ConceptBasicsCard
        nameInputId="pending-name-input"
        name={form.name}
        onNameChange={form.setName}
        nameTestId="pending-name-input"
        summary={form.summary}
        onSummaryChange={form.handleSummaryChange}
        summaryTestId="pending-summary-input"
        summaryGenerating={form.summaryGenerating}
        showRegenerateSummary={form.canRegenerateSummary}
        onRegenerateSummary={form.handleRegenerateSummary}
        summaryRegenerateTestId="pending-summary-regenerate"
        conceptType={form.conceptType}
        onConceptTypeChange={form.setConceptType}
        conceptTypes={form.conceptTypes}
        conceptTypeTestId="pending-type-select"
        aliases={form.aliases}
        onAliasesChange={form.setAliases}
        aliasTestIdPrefix="pending-alias"
        showTagEditor={mode === "drawer"}
        tags={form.tags}
        onTagsChange={form.setTags}
        tagTestIdPrefix="pending-tag"
        suggestedTags={suggestedTags}
        tagSuggestionLabel="来自原文标签"
      />

      {mode === "drawer" ? (
        <PendingDomainSelect value={form.domainIds} onChange={form.setDomainIds} disabled={busy} />
      ) : null}

      <PendingKeyPointsCollapse
        items={form.keyPoints}
        onChange={form.setKeyPoints}
        addTestId="btn-add-keypoint"
      />

      <PendingPropertiesCollapse
        rows={form.propertyRows}
        onChange={form.setPropertyRows}
        suggestedKeys={form.suggestedPropertyKeys}
        addTestId="btn-add-property"
      />

      <EvidenceSection
        evidence={form.visibleEvidence}
        evidenceByDocument={form.removedSet.size > 0 ? undefined : data.evidence_by_document}
        allSourcesRemoved={false}
        onOpenDocument={mode === "page" ? onOpenDocument : undefined}
        onRemoveEvidence={(ev) => form.setRemovedEvidenceKeys((prev) => [...prev, evidenceKey(ev)])}
        minEvidenceCount={1}
        removeDisabled={busy}
        titleExtra={
          <span className="inline-flex items-center gap-2">
            {form.removedSet.size > 0 ? (
              <Button
                type="link"
                size="small"
                className="h-auto! px-0! py-0!"
                onClick={() => form.setRemovedEvidenceKeys([])}
                data-testid="btn-restore-pending-evidence"
              >
                恢复已移除（{form.removedSet.size}）
              </Button>
            ) : null}
            <span style={{ color: token.colorTextTertiary }}>确认后随概念卡片保存</span>
          </span>
        }
      />

      {mode === "drawer" ? (
        <div
          className="sticky bottom-0 pt-3 pb-1"
          style={{
            background: token.colorBgContainer,
            borderTop: `1px solid ${token.colorBorderSecondary}`,
          }}
        >
          {actionButtons}
        </div>
      ) : null}
    </div>
  );

  if (mode === "drawer") return editorSections;

  return (
    <SinglePageView
      sidePanel={
        <SidePanel ariaLabel="所属知识域与标签">
          <SidePanelSection title="所属知识域" count={form.domainIds.length}>
            <PendingDomainSelect
              value={form.domainIds}
              onChange={form.setDomainIds}
              showLabel={false}
              disabled={busy}
            />
          </SidePanelSection>
          <SidePanelSection title="标签" count={form.tags.length}>
            <ChipListEditor
              items={form.tags}
              onChange={form.setTags}
              placeholder="输入标签后回车"
              addButtonLabel="标签"
              testIdPrefix="pending-tag"
            />
          </SidePanelSection>
        </SidePanel>
      }
    >
      {editorSections}
    </SinglePageView>
  );
}
