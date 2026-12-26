import {
  ChipListEditor,
  ConceptTypeSelectField,
  DuplicateNameAlert,
  type PropertyRow,
  SummaryField,
  useConceptTypesQuery,
  validateAndBuildConceptInput,
} from "@/features/glossary";
import { ApiClientError, apiClient } from "@/lib/api-client";
import { isProposalQueuedResponse } from "@/lib/api-client-m17";
import { notifyDuplicateWarningAuthors, useAuthorDisplay } from "@/lib/author-display";
import { toast } from "@/lib/toast";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Alert, Button, Card, Input, theme } from "antd";
import { useState } from "react";
import { QuickCreateConceptExtraCards } from "./QuickCreateConceptExtraCards";
import { useQuickCreateConceptL0Prefill } from "./useQuickCreateConceptL0Prefill";

export interface QuickCreateConceptFormProps {
  initialName: string;
  existingConflictName?: string;
  documentId: string;
  relativePath: string;
  contentHash: string;
  lineNo: number;
  excerpt: string;
  evidence?: {
    document_id?: string;
    locator?: string;
  };
  suggestedTags?: string[];
  onCreated: (conceptId: string, conceptName: string) => void;
  onCancel: () => void;
}

export function QuickCreateConceptForm({
  initialName,
  existingConflictName,
  documentId,
  relativePath,
  contentHash,
  lineNo,
  excerpt,
  evidence,
  suggestedTags,
  onCreated,
  onCancel,
}: QuickCreateConceptFormProps) {
  const queryClient = useQueryClient();
  const { token } = theme.useToken();
  const { displayAuthor } = useAuthorDisplay();
  const [name, setName] = useState(initialName);
  const [conceptType, setConceptType] = useState<string | undefined>(undefined);
  const [keyPoints, setKeyPoints] = useState<string[]>([""]);
  const [aliases, setAliases] = useState<string[]>([]);
  const [tags, setTags] = useState<string[]>([]);
  const [propertyRows, setPropertyRows] = useState<PropertyRow[]>([]);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const prefillDocId = evidence?.document_id ?? documentId;
  const { summary, isGenerating, canRegenerate, handleSummaryChange, handleRegenerate } =
    useQuickCreateConceptL0Prefill({
      documentId: prefillDocId,
      lineNo,
      locator: evidence?.locator,
    });

  const conceptTypesQuery = useConceptTypesQuery();
  const conceptTypes = conceptTypesQuery.data?.items ?? [];
  const suggestedPropertyKeys =
    conceptTypes.find((item) => item.key === conceptType)?.suggested_property_keys ?? [];

  const locator = evidence?.locator ?? `L${lineNo}`;

  const createMutation = useMutation({
    mutationFn: apiClient.createConcept,
    onSuccess: async (res) => {
      await queryClient.invalidateQueries();
      if (isProposalQueuedResponse(res)) {
        toast.info("已提交新建概念申请，等待域维护者审批");
        onCancel();
        return;
      }
      // v2.0 M18（R18 / 剧本 21 ②）：VAL-01 同名 200 放行时消费 duplicate_warning
      // （DuplicateConceptNotice），联表 org/users 弹「姓名（部门 · 角色）」消歧提示。
      if (res.duplicate_warning) {
        notifyDuplicateWarningAuthors(res.duplicate_warning, displayAuthor);
      }
      toast.success("概念已创建并绑定出处");
      onCreated(res.concept.id, res.concept.name);
    },
    onError: (err) => {
      setErrorMsg(err instanceof ApiClientError ? err.message : "创建概念失败，请重试。");
    },
  });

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
      setErrorMsg(validated.error);
      return;
    }
    setErrorMsg(null);
    createMutation.mutate({
      ...validated.data,
      evidence: [
        {
          document_id: documentId,
          relative_path: relativePath,
          content_hash: contentHash,
          locator,
          excerpt: excerpt.slice(0, 280),
        },
      ],
    });
  };

  return (
    <div className="flex flex-col gap-4" data-testid="quick-create-concept-form">
      <div style={{ color: token.colorTextTertiary }}>
        绑定当前行出处，不修改原始文档；创建后可立即建立关系。
      </div>

      {errorMsg ? (
        <div data-testid="quick-create-form-error">
          <Alert type="error" showIcon title={errorMsg} />
        </div>
      ) : null}

      <Card size="small" title="基本信息与简介">
        <div className="space-y-4">
          <div className="space-y-1.5">
            <label
              htmlFor="quick-create-name-input"
              className="block font-medium"
              style={{ color: token.colorTextSecondary }}
            >
              概念名称<span style={{ color: token.colorError }}> *</span>
            </label>
            <Input
              id="quick-create-name-input"
              value={name}
              onChange={(e) => setName(e.target.value)}
              autoFocus={Boolean(existingConflictName)}
              data-testid="quick-create-name-input"
            />
            <DuplicateNameAlert candidateName={name} candidateAliases={aliases} />
          </div>

          <SummaryField
            value={summary}
            onChange={handleSummaryChange}
            generating={isGenerating}
            showRegenerate={canRegenerate}
            onRegenerate={handleRegenerate}
            regenerateTestId="quick-create-summary-regenerate"
            testId="quick-create-summary-input"
          />

          <ConceptTypeSelectField
            value={conceptType}
            onChange={setConceptType}
            conceptTypes={conceptTypes}
            disabled={createMutation.isPending}
            testId="quick-create-type-select"
          />

          <ChipListEditor
            label="别名"
            items={aliases}
            onChange={setAliases}
            placeholder="输入别名后回车"
            addButtonLabel="别名"
            testIdPrefix="quick-create-alias"
          />

          <ChipListEditor
            label="标签"
            items={tags}
            onChange={setTags}
            placeholder="输入标签后回车"
            addButtonLabel="标签"
            suggestedItems={suggestedTags}
            suggestionLabel="来自原文标签"
            testIdPrefix="quick-create-tag"
          />
        </div>
      </Card>

      <QuickCreateConceptExtraCards
        keyPoints={keyPoints}
        onKeyPointsChange={setKeyPoints}
        propertyRows={propertyRows}
        onPropertyRowsChange={setPropertyRows}
        suggestedPropertyKeys={suggestedPropertyKeys}
        relativePath={relativePath}
        locator={locator}
        excerpt={excerpt}
      />

      <div
        className="sticky bottom-0 flex items-center gap-2 pt-3 pb-1"
        style={{
          background: token.colorBgContainer,
          borderTop: `1px solid ${token.colorBorderSecondary}`,
        }}
      >
        <Button
          type="primary"
          className="flex-1"
          onClick={handleSubmit}
          loading={createMutation.isPending}
          data-testid="btn-submit-quick-create-concept"
        >
          {createMutation.isPending ? "创建中..." : "创建并落盘"}
        </Button>
        <Button onClick={onCancel} disabled={createMutation.isPending}>
          取消
        </Button>
      </div>
    </div>
  );
}
