import { useDetailTileStyle } from "@/features/concepts/CertifiedDetailSections";
import {
  ChipListEditor,
  KeyPointsEditor,
  PropertiesEditor,
  type PropertyRow,
  SummaryField,
  validateAndBuildConceptInput,
} from "@/features/concepts/ConceptFormFields";
import { ApiClientError, apiClient } from "@/lib/api-client";
import { formatLocatorLabel } from "@/lib/obsidian";
import { toast } from "@/lib/toast";
import { CheckOutlined, FileTextOutlined, PlusOutlined } from "@ant-design/icons";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Alert, Button, Card, Input, theme } from "antd";
import { useState } from "react";

export interface QuickCreateConceptFormProps {
  initialName: string;
  existingConflictName?: string;
  documentId: string;
  relativePath: string;
  contentHash: string;
  lineNo: number;
  excerpt: string;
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
  suggestedTags,
  onCreated,
  onCancel,
}: QuickCreateConceptFormProps) {
  const queryClient = useQueryClient();
  const { token } = theme.useToken();
  const tileStyle = useDetailTileStyle();
  const [name, setName] = useState(initialName);
  const [summary, setSummary] = useState("");
  const [keyPoints, setKeyPoints] = useState<string[]>([""]);
  const [aliases, setAliases] = useState<string[]>([]);
  const [tags, setTags] = useState<string[]>([]);
  const [propertyRows, setPropertyRows] = useState<PropertyRow[]>([]);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const locator = `L${lineNo}`;

  const createMutation = useMutation({
    mutationFn: apiClient.createConcept,
    onSuccess: async (res) => {
      await queryClient.invalidateQueries();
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
    <div className="space-y-4" data-testid="quick-create-concept-form">
      <div className="t-12" style={{ color: token.colorTextTertiary }}>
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
              className="t-12 block font-medium"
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
            {existingConflictName ? (
              <p
                className="t-12 m-0"
                style={{ color: token.colorTextTertiary }}
                data-testid="quick-create-disambiguation-hint"
              >
                已有同名概念「{existingConflictName}」，建议补充区分后缀（例如「
                {existingConflictName}（领域或视角）」）。
              </p>
            ) : null}
          </div>

          <SummaryField value={summary} onChange={setSummary} testId="quick-create-summary-input" />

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

      <Card
        size="small"
        title={
          <span>
            核心要点<span style={{ color: token.colorError }}> *</span>
            <span
              className="t-12 ml-2 font-normal tabular-nums"
              style={{ color: token.colorTextTertiary }}
            >
              （1–5 条）
            </span>
          </span>
        }
        extra={
          <Button
            size="small"
            icon={<PlusOutlined />}
            onClick={() => setKeyPoints((prev) => [...prev, ""])}
            disabled={keyPoints.length >= 5}
            data-testid="btn-add-quick-keypoint"
          >
            要点
          </Button>
        }
      >
        <KeyPointsEditor
          items={keyPoints}
          onChange={setKeyPoints}
          hideLabel
          testIdPrefix="quick-keypoint"
        />
      </Card>

      <Card
        size="small"
        title={
          <span>
            自由属性
            <span className="t-12 ml-2 font-normal" style={{ color: token.colorTextTertiary }}>
              （选填，属性名唯一）
            </span>
          </span>
        }
        extra={
          <Button
            size="small"
            icon={<PlusOutlined />}
            onClick={() =>
              setPropertyRows((prev) => [
                ...prev,
                { id: `prop-${Date.now()}-${prev.length}`, key: "", value: "" },
              ])
            }
            data-testid="btn-add-quick-property"
          >
            添加属性
          </Button>
        }
      >
        <PropertiesEditor
          rows={propertyRows}
          onChange={setPropertyRows}
          hideLabel
          testIdPrefix="quick-property"
        />
      </Card>

      <Card
        size="small"
        title="自动绑定出处"
        extra={
          <span className="t-12" style={{ color: token.colorTextTertiary }}>
            只读溯源，不改原文
          </span>
        }
      >
        <div className="space-y-1.5 p-3" style={tileStyle}>
          <div className="t-12 flex items-center gap-2" style={{ color: token.colorTextSecondary }}>
            <FileTextOutlined style={{ color: token.colorTextTertiary }} />
            <span className="font-mono">{relativePath}</span>
            <span style={{ color: token.colorTextTertiary }}>{formatLocatorLabel(locator)}</span>
          </div>
          <p className="t-14 m-0" style={{ color: token.colorText }}>
            {excerpt}
          </p>
        </div>
      </Card>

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
          icon={<CheckOutlined />}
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
