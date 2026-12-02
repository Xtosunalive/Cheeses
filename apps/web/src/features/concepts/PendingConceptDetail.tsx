import { SidePanel, SidePanelSection } from "@/components/shell/SidePanel";
import { SinglePageView } from "@/components/shell/SinglePageView";
import { Badge } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { Input } from "@/components/ui/Field";
import { ConceptStatusBadge } from "@/components/ui/StatusBadge";
import { ApiClientError, apiClient } from "@/lib/api-client";
import { formatLocatorLabel } from "@/lib/obsidian";
import { queryKeys } from "@/lib/query-keys";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Check, EyeOff, FileText } from "lucide-react";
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
  onConfirmed: (conceptId: string) => void;
  onRejected: () => void;
  onOpenDocument: (documentId: string) => void;
  onTitleResolved?: (title: string) => void;
}

export function PendingConceptDetail({
  pendingKey,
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
      <div className="flex h-full items-center justify-center t-13 text-[var(--text-muted)]">
        正在加载待确认概念...
      </div>
    );
  }

  if (detailQuery.isError || !detailQuery.data) {
    return (
      <div className="flex h-full items-center justify-center p-6">
        <div className="rounded-[10px] border-hairline bg-[var(--surface-elevated)] p-5 text-center space-y-3 max-w-[420px]">
          <p className="t-13 text-[var(--text-primary)]">该待确认概念不存在或已被处理。</p>
          <Button variant="secondary" size="sm" onClick={onRejected}>
            返回概念库
          </Button>
        </div>
      </div>
    );
  }

  const data = detailQuery.data;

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
            <div className="flex flex-col gap-2 pt-1.5">
              <Button
                variant="primary"
                size="md"
                className="w-full"
                onClick={handleConfirm}
                disabled={confirmMutation.isPending || rejectMutation.isPending}
                data-testid="btn-confirm-concept"
              >
                <Check className="h-3.5 w-3.5" />
                <span>{confirmMutation.isPending ? "落盘中..." : "确认并落盘"}</span>
              </Button>
              <Button
                variant="secondary"
                size="md"
                className="w-full"
                onClick={handleReject}
                disabled={confirmMutation.isPending || rejectMutation.isPending}
                data-testid="btn-reject-concept"
              >
                <EyeOff className="h-3.5 w-3.5" />
                <span>{rejectMutation.isPending ? "处理中..." : "忽略"}</span>
              </Button>
            </div>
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
            <p className="t-12 text-[var(--text-muted)]">
              未落盘前暂不生成本地文件，也无法建立关联关系。补齐简介与核心要点后点「确认并落盘」即可正式收录。
            </p>
          </SidePanelSection>
        </SidePanel>
      }
    >
      <div className="space-y-5" data-testid="pending-concept-detail">
        <div className="flex items-center justify-between gap-3 pb-3 border-b-hairline">
          <div className="flex items-center gap-2.5 min-w-0">
            <h1 className="t-16 font-semibold text-[var(--text-primary)] truncate">
              {name || data.name}
            </h1>
            <Badge tone="amber">提炼与确认</Badge>
          </div>
        </div>

        {errorMsg ? (
          <div
            className="rounded-[6px] px-3.5 py-2.5 t-12"
            style={{
              backgroundColor: "var(--red-3)",
              borderWidth: "0.5px",
              borderStyle: "solid",
              borderColor: "var(--red-6)",
              color: "var(--red-11)",
            }}
            data-testid="pending-form-error"
          >
            {errorMsg}
          </div>
        ) : null}

        <section className="rounded-[10px] border-hairline bg-[var(--surface-elevated)] p-5 space-y-4">
          <div className="space-y-1.5">
            <label
              htmlFor="pending-name-input"
              className="t-12 font-medium text-[var(--text-secondary)]"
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

          <div className="pt-2 border-t-hairline">
            <KeyPointsEditor items={keyPoints} onChange={setKeyPoints} testIdPrefix="keypoint" />
          </div>

          <div className="pt-2 border-t-hairline">
            <PropertiesEditor
              rows={propertyRows}
              onChange={setPropertyRows}
              testIdPrefix="property"
            />
          </div>
        </section>

        <section className="rounded-[10px] border-hairline bg-[var(--surface-elevated)] p-5 space-y-3">
          <div>
            <h2 className="t-13 font-semibold text-[var(--text-primary)]">来源证据</h2>
            <p className="t-12 text-[var(--text-muted)]">
              来自原始笔记的双链发现，确认后将随概念页一同保留。
            </p>
          </div>

          <div className="space-y-2">
            {data.evidence.map((ev, index) => (
              <div
                key={`${ev.document_id}-${ev.locator}-${index}`}
                className="rounded-[6px] border-hairline bg-[var(--surface-panel)] p-3 space-y-1.5"
              >
                <div className="flex items-center justify-between gap-2 flex-wrap">
                  <div className="flex items-center gap-2 t-12 text-[var(--text-secondary)]">
                    <FileText className="h-3.5 w-3.5 shrink-0 text-[var(--text-muted)]" />
                    <span className="font-mono">{ev.relative_path}</span>
                    <span className="text-[var(--text-muted)]">
                      {formatLocatorLabel(ev.locator)}
                    </span>
                  </div>
                  {ev.source_exists ? (
                    <Button
                      variant="ghost"
                      size="sm"
                      onClick={() => onOpenDocument(ev.document_id)}
                    >
                      查看原文文档
                    </Button>
                  ) : (
                    <Badge tone="slate">原文件已移除</Badge>
                  )}
                </div>
                <p className="t-13 text-[var(--text-primary)]">{ev.excerpt}</p>
              </div>
            ))}
          </div>
        </section>
      </div>
    </SinglePageView>
  );
}
