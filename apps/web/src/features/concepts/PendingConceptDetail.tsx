import { SidePanel, SidePanelSection } from "@/components/shell/SidePanel";
import { SinglePageView } from "@/components/shell/SinglePageView";
import { Badge } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { Input } from "@/components/ui/Field";
import { ConceptStatusBadge } from "@/components/ui/StatusBadge";
import { ApiClientError, apiClient } from "@/lib/api-client";
import { formatLocatorLabel } from "@/lib/obsidian";
import { queryKeys } from "@/lib/query-keys";
import {
  CheckOutlined,
  EyeInvisibleOutlined,
  FileTextOutlined,
  PlusOutlined,
} from "@ant-design/icons";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Alert, Card, Spin } from "antd";
import { useEffect, useState } from "react";
import {
  ChipListEditor,
  KeyPointsEditor,
  PropertiesEditor,
  type PropertyRow,
  SummaryField,
  validateAndBuildConceptInput,
} from "./ConceptFormFields";

export interface PendingConceptDetailProps {
  pendingKey: string;
  mode?: "page" | "drawer";
  suggestedTags?: string[];
  onConfirmed: (conceptId: string) => void;
  onRejected: () => void;
  onOpenDocument: (documentId: string) => void;
  onTitleResolved?: (title: string) => void;
}

export function PendingConceptDetail({
  pendingKey,
  mode = "page",
  suggestedTags,
  onConfirmed,
  onRejected,
  onOpenDocument,
  onTitleResolved,
}: PendingConceptDetailProps) {
  const queryClient = useQueryClient();
  const detailQuery = useQuery({
    queryKey: queryKeys.pendingConceptDetail(pendingKey),
    queryFn: () => apiClient.getPendingConceptDetail(pendingKey),
  });

  const [name, setName] = useState("");
  const [summary, setSummary] = useState("");
  const [keyPoints, setKeyPoints] = useState<string[]>([""]);
  const [aliases, setAliases] = useState<string[]>([]);
  const [tags, setTags] = useState<string[]>([]);
  const [propertyRows, setPropertyRows] = useState<PropertyRow[]>([]);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  useEffect(() => {
    if (!detailQuery.data) return;
    setName(detailQuery.data.name);
    setSummary("");
    setKeyPoints([""]);
    setAliases([]);
    setTags([]);
    setPropertyRows([]);
    setErrorMsg(null);
    onTitleResolved?.(detailQuery.data.name);
  }, [detailQuery.data, onTitleResolved]);

  const confirmMutation = useMutation({
    mutationFn: apiClient.confirmConcept,
    onSuccess: async (res) => {
      await queryClient.invalidateQueries();
      onConfirmed(res.concept.id);
    },
    onError: (err) => {
      setErrorMsg(err instanceof ApiClientError ? err.message : "确认并落盘失败，请重试。");
    },
  });

  const rejectMutation = useMutation({
    mutationFn: apiClient.rejectConcept,
    onSuccess: async () => {
      await queryClient.invalidateQueries();
      onRejected();
    },
    onError: (err) => {
      setErrorMsg(err instanceof ApiClientError ? err.message : "忽略失败，请重试。");
    },
  });

  const handleConfirm = () => {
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
    confirmMutation.mutate({
      pending_key: pendingKey,
      ...validated.data,
    });
  };

  const handleReject = () => {
    setErrorMsg(null);
    rejectMutation.mutate({ pending_key: pendingKey });
  };

  if (detailQuery.isLoading) {
    return (
      <div className="flex h-full min-h-[200px] items-center justify-center">
        <Spin />
      </div>
    );
  }

  if (detailQuery.isError || !detailQuery.data) {
    return (
      <div className="flex h-full items-center justify-center p-6">
        <Card className="text-center max-w-[420px]">
          <p className="t-13 text-[var(--text-primary)] mb-3">该待确认概念不存在或已被处理。</p>
          <Button variant="secondary" size="sm" onClick={onRejected}>
            {mode === "drawer" ? "关闭" : "返回概念库"}
          </Button>
        </Card>
      </div>
    );
  }

  const data = detailQuery.data;

  const actionButtons = (
    <div className={mode === "drawer" ? "flex items-center gap-2" : "flex flex-col gap-2 pt-1.5"}>
      <Button
        variant="primary"
        size="md"
        className={mode === "drawer" ? "flex-1" : "w-full"}
        icon={<CheckOutlined />}
        onClick={handleConfirm}
        loading={confirmMutation.isPending}
        disabled={rejectMutation.isPending}
        data-testid="btn-confirm-concept"
      >
        {confirmMutation.isPending ? "落盘中..." : "确认并落盘"}
      </Button>
      <Button
        variant="secondary"
        size="md"
        className={mode === "drawer" ? "" : "w-full"}
        icon={<EyeInvisibleOutlined />}
        onClick={handleReject}
        loading={rejectMutation.isPending}
        disabled={confirmMutation.isPending}
        data-testid="btn-reject-concept"
      >
        {rejectMutation.isPending ? "处理中..." : "忽略"}
      </Button>
    </div>
  );

  const editorSections = (
    <div className="space-y-4" data-testid="pending-concept-detail">
      {mode === "page" ? (
        <div className="flex items-center justify-between gap-3 pb-3 border-b-hairline">
          <div className="flex items-center gap-2.5 min-w-0">
            <h1 className="t-16 font-semibold text-[var(--text-primary)] truncate m-0">
              {name || data.name}
            </h1>
            <Badge tone="amber">提炼与确认</Badge>
          </div>
        </div>
      ) : (
        <div className="t-12 text-[var(--text-muted)]">
          对照左侧高亮原文补齐简介与核心要点，确认后自动落盘至概念库。
        </div>
      )}

      {errorMsg ? (
        <div data-testid="pending-form-error">
          <Alert type="error" showIcon title={errorMsg} />
        </div>
      ) : null}

      <Card size="small" title="基本信息与简介">
        <div className="space-y-4">
          <div className="space-y-1.5">
            <label
              htmlFor="pending-name-input"
              className="t-12 font-medium text-[var(--text-secondary)] block"
            >
              概念名称<span style={{ color: "var(--red-10)" }}> *</span>
            </label>
            <Input
              id="pending-name-input"
              value={name}
              onChange={(e) => setName(e.target.value)}
              data-testid="pending-name-input"
            />
          </div>

          <SummaryField value={summary} onChange={setSummary} testId="pending-summary-input" />

          <ChipListEditor
            label="别名"
            items={aliases}
            onChange={setAliases}
            placeholder="输入别名后回车"
            addButtonLabel="别名"
            testIdPrefix="pending-alias"
          />

          {mode === "drawer" ? (
            <ChipListEditor
              label="标签"
              items={tags}
              onChange={setTags}
              placeholder="输入标签后回车"
              addButtonLabel="标签"
              suggestedItems={suggestedTags}
              suggestionLabel="来自原文标签"
              testIdPrefix="pending-tag"
            />
          ) : null}
        </div>
      </Card>

      <Card
        size="small"
        title={
          <span>
            核心要点<span style={{ color: "var(--red-10)" }}> *</span>
            <span className="ml-2 t-12 font-normal text-[var(--text-muted)] tabular-nums">
              （1–5 条）
            </span>
          </span>
        }
        extra={
          <Button
            variant="secondary"
            size="sm"
            icon={<PlusOutlined />}
            onClick={() => setKeyPoints((prev) => [...prev, ""])}
            disabled={keyPoints.length >= 5}
            data-testid="btn-add-keypoint"
          >
            要点
          </Button>
        }
      >
        <KeyPointsEditor
          items={keyPoints}
          onChange={setKeyPoints}
          hideLabel
          testIdPrefix="keypoint"
        />
      </Card>

      <Card
        size="small"
        title={
          <span>
            自由属性
            <span className="ml-2 t-12 font-normal text-[var(--text-muted)]">
              （选填，属性名唯一）
            </span>
          </span>
        }
        extra={
          <Button
            variant="secondary"
            size="sm"
            icon={<PlusOutlined />}
            onClick={() =>
              setPropertyRows((prev) => [
                ...prev,
                { id: `prop-${Date.now()}-${prev.length}`, key: "", value: "" },
              ])
            }
            data-testid="btn-add-property"
          >
            添加属性
          </Button>
        }
      >
        <PropertiesEditor
          rows={propertyRows}
          onChange={setPropertyRows}
          hideLabel
          testIdPrefix="property"
        />
      </Card>

      <Card
        size="small"
        title="来源证据"
        extra={<span className="t-12 text-[var(--text-muted)]">确认后随概念页内嵌落盘</span>}
      >
        <div className="space-y-2">
          {data.evidence.map((ev, index) => (
            <div
              key={`${ev.document_id}-${ev.locator}-${index}`}
              className="rounded-[6px] border-hairline bg-[var(--surface-panel)] p-3 space-y-1.5"
            >
              <div className="flex items-center justify-between gap-2 flex-wrap">
                <div className="flex items-center gap-2 t-12 text-[var(--text-secondary)]">
                  <FileTextOutlined className="text-[var(--text-muted)]" />
                  <span className="font-mono">{ev.relative_path}</span>
                  <span className="text-[var(--text-muted)]">{formatLocatorLabel(ev.locator)}</span>
                </div>
                {ev.source_exists && mode === "page" ? (
                  <Button variant="ghost" size="sm" onClick={() => onOpenDocument(ev.document_id)}>
                    查看原文文档
                  </Button>
                ) : !ev.source_exists ? (
                  <Badge tone="slate">原文件已移除</Badge>
                ) : null}
              </div>
              <p className="t-13 text-[var(--text-primary)] m-0">{ev.excerpt}</p>
            </div>
          ))}
        </div>
      </Card>

      {mode === "drawer" ? (
        <div className="sticky bottom-0 pt-3 pb-1 bg-[var(--surface-elevated)] border-t-hairline">
          {actionButtons}
        </div>
      ) : null}
    </div>
  );

  if (mode === "drawer") {
    return editorSections;
  }

  return (
    <SinglePageView
      sidePanel={
        <SidePanel title="状态与操作">
          <SidePanelSection title="当前状态">
            <div className="flex items-center justify-between">
              <ConceptStatusBadge
                certification="pending"
                formatStatus="valid"
                testId="detail-status-badge"
              />
              <span className="t-12 text-[var(--text-muted)]">尚未落盘</span>
            </div>
            {actionButtons}
          </SidePanelSection>

          <SidePanelSection title="标签">
            <ChipListEditor
              items={tags}
              onChange={setTags}
              placeholder="输入标签后回车"
              addButtonLabel="标签"
              testIdPrefix="pending-tag"
            />
          </SidePanelSection>

          <SidePanelSection>
            <p className="t-12 text-[var(--text-muted)] m-0">
              未落盘前暂不生成本地文件，也无法建立关联关系。补齐简介与核心要点后点「确认并落盘」即可正式收录。
            </p>
          </SidePanelSection>
        </SidePanel>
      }
    >
      {editorSections}
    </SinglePageView>
  );
}
