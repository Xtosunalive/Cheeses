import { ApiClientError, apiClient } from "@/lib/api-client";
import { getExpectedLibraryId, getLibraryGeneration } from "@/lib/api-client-core";
import { isProposalQueuedResponse } from "@/lib/api-client-m17";
import { notifyDuplicateWarningAuthors, useAuthorDisplay } from "@/lib/author-display";
import { queryKeys } from "@/lib/query-keys";
import { toast } from "@/lib/toast";
import { extractStartLineFromLocator, useOnDemandSummaryAtLine } from "@/lib/use-summary-at-line";
import { extractFirstSentenceFallback } from "@cheeses/shared";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Alert, Button, Input, Modal, Typography, theme } from "antd";
import { useCallback, useEffect, useState } from "react";
import { type PropertyRow, SummaryField, validateAndBuildConceptInput } from "./ConceptFormFields";
import { useConceptTypesQuery } from "./ConceptTypeField";
import { CreateConceptOptionalFields } from "./CreateConceptOptionalFields";
import { DuplicateNameAlert } from "./DuplicateNameAlert";

export interface CreateConceptInitialEvidence {
  readonly document_id: string;
  readonly relative_path: string;
  readonly locator: string;
  readonly excerpt: string;
  readonly line_no?: number;
  readonly document_title?: string;
}

export interface CreateConceptDialogProps {
  open: boolean;
  onClose: () => void;
  onCreated: (conceptId: string) => void;
  initialEvidence?: CreateConceptInitialEvidence | null;
}

function EvidencePreviewCard({ evidence }: { evidence: CreateConceptInitialEvidence }) {
  const { token } = theme.useToken();
  const lineNo = extractStartLineFromLocator(evidence.line_no, evidence.locator);
  const locationLabel =
    lineNo !== null ? `${evidence.relative_path} 第 ${lineNo} 行` : evidence.relative_path;

  return (
    <div
      className="space-y-1 rounded-lg px-3 py-2.5"
      style={{
        background: token.colorFillQuaternary,
        border: `1px solid ${token.colorBorderSecondary}`,
      }}
      data-testid="create-concept-evidence-preview"
    >
      <div className="micro flex items-center justify-between gap-2">
        <Typography.Text type="secondary">原文出处</Typography.Text>
        <Typography.Text type="secondary" className="tabular-nums">
          {locationLabel}
        </Typography.Text>
      </div>
      <Typography.Text className="micro block">{evidence.excerpt}</Typography.Text>
    </div>
  );
}

function useCreateConceptDialogState({
  open,
  initialEvidence,
  onClose,
  onCreated,
}: CreateConceptDialogProps) {
  const queryClient = useQueryClient();
  const { displayAuthor } = useAuthorDisplay();
  const evidenceLineNo = initialEvidence
    ? extractStartLineFromLocator(initialEvidence.line_no, initialEvidence.locator)
    : null;
  const sessionKey =
    open && initialEvidence
      ? `${getLibraryGeneration()}:${getExpectedLibraryId() ?? ""}:${initialEvidence.document_id}:${initialEvidence.locator}`
      : "closed";
  const l0Prefill = useOnDemandSummaryAtLine({
    sessionKey,
    documentId: open && initialEvidence ? initialEvidence.document_id : "",
    lineNo: open && initialEvidence ? evidenceLineNo : null,
    autoTrigger: Boolean(open && initialEvidence && evidenceLineNo !== null),
    allowAutoReplacePrefill: true,
  });
  const { applyExternalPrefill } = l0Prefill;

  const [name, setName] = useState("");
  const [conceptType, setConceptType] = useState<string | undefined>(undefined);
  const [manualSummary, setManualSummary] = useState("");
  const [keyPoints, setKeyPoints] = useState<string[]>([""]);
  const [aliases, setAliases] = useState<string[]>([]);
  const [tags, setTags] = useState<string[]>([]);
  const [domainIds, setDomainIds] = useState<string[]>([]);
  const [propertyRows, setPropertyRows] = useState<PropertyRow[]>([]);
  const [formError, setFormError] = useState<string | null>(null);

  const domainsQuery = useQuery({
    queryKey: queryKeys.domains,
    queryFn: apiClient.listDomains,
    enabled: open,
    staleTime: 30_000,
  });
  const conceptTypesQuery = useConceptTypesQuery(open);
  const conceptTypes = conceptTypesQuery.data?.items ?? [];
  const suggestedPropertyKeys =
    conceptTypes.find((item) => item.key === conceptType)?.suggested_property_keys ?? [];

  const resetForm = useCallback(() => {
    setName("");
    setConceptType(undefined);
    setManualSummary("");
    setKeyPoints([""]);
    setAliases([]);
    setTags([]);
    setDomainIds([]);
    setPropertyRows([]);
    setFormError(null);
  }, []);

  useEffect(() => {
    if (!open) {
      resetForm();
      return;
    }
    if (initialEvidence) {
      applyExternalPrefill(extractFirstSentenceFallback(initialEvidence.excerpt));
    }
  }, [open, initialEvidence, resetForm, applyExternalPrefill]);

  const summary = initialEvidence ? l0Prefill.summary : manualSummary;
  const setSummary = initialEvidence ? l0Prefill.handleSummaryChange : setManualSummary;
  const summaryDirty = initialEvidence
    ? l0Prefill.isSummaryDirty()
    : manualSummary.trim().length > 0;
  const isDirty =
    name.trim().length > 0 ||
    Boolean(conceptType) ||
    summaryDirty ||
    keyPoints.some((k) => k.trim().length > 0) ||
    aliases.length > 0 ||
    tags.length > 0 ||
    domainIds.length > 0 ||
    propertyRows.some((r) => r.key.trim().length > 0 || r.value.trim().length > 0);

  const createMutation = useMutation({
    mutationFn: apiClient.createConcept,
    onSuccess: async (res) => {
      await queryClient.invalidateQueries();
      resetForm();
      if (isProposalQueuedResponse(res)) {
        toast.info("已提交新建概念申请，等待域维护者审批");
        onClose();
        return;
      }
      if (res.duplicate_warning) {
        notifyDuplicateWarningAuthors(res.duplicate_warning, displayAuthor);
      }
      onCreated(res.concept.id);
    },
    onError: (err) => {
      setFormError(err instanceof ApiClientError ? err.message : "创建概念失败，请重试。");
    },
  });

  const handleClose = () => {
    if (isDirty && !createMutation.isPending) {
      Modal.confirm({
        title: "放弃未保存的概念草稿？",
        content: "关闭后当前已填写的内容将丢失。",
        okText: "放弃并关闭",
        cancelText: "继续编辑",
        okButtonProps: { danger: true },
        onOk: () => {
          resetForm();
          onClose();
        },
      });
      return;
    }
    resetForm();
    onClose();
  };

  const handleSubmit = () => {
    const validated = validateAndBuildConceptInput({
      name,
      type: conceptType,
      summary,
      keyPoints,
      aliases,
      tags,
      propertyRows,
    });
    if (!validated.ok) {
      setFormError(validated.error);
      return;
    }
    setFormError(null);
    createMutation.mutate({
      ...validated.data,
      ...(domainIds.length > 0 ? { domain_ids: domainIds } : {}),
      ...(initialEvidence
        ? {
            evidence: [
              {
                document_id: initialEvidence.document_id,
                relative_path: initialEvidence.relative_path,
                content_hash: "",
                locator: initialEvidence.locator,
                excerpt: Array.from(initialEvidence.excerpt).slice(0, 280).join(""),
              },
            ],
          }
        : {}),
    });
  };

  return {
    name,
    setName,
    conceptType,
    setConceptType,
    summary,
    setSummary,
    summaryGenerating: initialEvidence ? l0Prefill.isGenerating : false,
    canRegenerateSummary: initialEvidence ? l0Prefill.canRegenerate : false,
    handleRegenerateSummary: initialEvidence ? l0Prefill.handleRegenerate : undefined,
    keyPoints,
    setKeyPoints,
    aliases,
    setAliases,
    tags,
    setTags,
    domainIds,
    setDomainIds,
    propertyRows,
    setPropertyRows,
    formError,
    domains: domainsQuery.data?.domains ?? [],
    conceptTypes,
    suggestedPropertyKeys,
    isPending: createMutation.isPending,
    handleClose,
    handleSubmit,
  };
}

export function CreateConceptDialog({
  open,
  onClose,
  onCreated,
  initialEvidence = null,
}: CreateConceptDialogProps) {
  const { token } = theme.useToken();
  const state = useCreateConceptDialogState({ open, onClose, onCreated, initialEvidence });

  return (
    <Modal
      open={open}
      onCancel={state.handleClose}
      title={<Typography.Title level={4}>新建概念</Typography.Title>}
      width={580}
      destroyOnHidden
      modalRender={(node) => <div data-testid="create-concept-dialog">{node}</div>}
      footer={
        <>
          <Button onClick={state.handleClose}>取消</Button>
          <Button
            type="primary"
            onClick={state.handleSubmit}
            disabled={state.isPending}
            data-testid="btn-submit-create-concept"
          >
            {state.isPending ? "保存中..." : "确认保存"}
          </Button>
        </>
      }
    >
      <div className="space-y-4 pt-2">
        {state.formError ? (
          <div data-testid="create-concept-error">
            <Alert type="error" showIcon title={state.formError} />
          </div>
        ) : null}

        <div className="space-y-1.5">
          <label
            htmlFor="create-concept-name-input"
            className="font-medium"
            style={{ color: token.colorTextSecondary }}
          >
            概念名称<span style={{ color: token.colorError }}> *</span>
          </label>
          <Input
            id="create-concept-name-input"
            value={state.name}
            onChange={(e) => state.setName(e.target.value)}
            placeholder="例如：Apache Kafka"
            data-testid="create-concept-name-input"
          />
          <DuplicateNameAlert
            candidateName={state.name}
            candidateAliases={state.aliases}
            enabled={open}
          />
        </div>

        <SummaryField
          value={state.summary}
          onChange={state.setSummary}
          generating={state.summaryGenerating}
          showRegenerate={state.canRegenerateSummary}
          onRegenerate={state.handleRegenerateSummary}
          regenerateTestId="create-concept-summary-regenerate"
          testId="create-concept-summary-input"
        />

        {initialEvidence ? <EvidencePreviewCard evidence={initialEvidence} /> : null}

        <CreateConceptOptionalFields
          conceptType={state.conceptType}
          onConceptTypeChange={state.setConceptType}
          conceptTypes={state.conceptTypes}
          domainIds={state.domainIds}
          onDomainIdsChange={state.setDomainIds}
          domains={state.domains}
          keyPoints={state.keyPoints}
          onKeyPointsChange={state.setKeyPoints}
          aliases={state.aliases}
          onAliasesChange={state.setAliases}
          tags={state.tags}
          onTagsChange={state.setTags}
          propertyRows={state.propertyRows}
          onPropertyRowsChange={state.setPropertyRows}
          suggestedPropertyKeys={state.suggestedPropertyKeys}
          collapsedByDefault={Boolean(initialEvidence)}
        />
      </div>
    </Modal>
  );
}
