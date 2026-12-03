import { ApiClientError, apiClient } from "@/lib/api-client";
import { formatLocatorLabel } from "@/lib/obsidian";
import { queryKeys } from "@/lib/query-keys";
import { toast } from "@/lib/toast";
import { HistoryOutlined } from "@ant-design/icons";
import type { ConceptDetailResponse, WakeupSuggestion } from "@cheeses/shared";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Button, Collapse, Skeleton, Tag, theme } from "antd";
import { useState } from "react";
import { useDetailTileStyle } from "./CertifiedDetailSections";

export interface WakeupPanelProps {
  conceptId: string;
  detail: ConceptDetailResponse;
  /** Lifts 409 concurrent-conflict handling to the host page (ConflictDialog). */
  onConflict: () => void;
}

/**
 * FTS5 reverse wakeup of historical unlinked document fragments (AC-R4-05).
 * Read-only suggestions; evidence is appended only after the human clicks
 * 「收录此出处」. The original .md files are never touched.
 */
export function WakeupPanel({ conceptId, detail, onConflict }: WakeupPanelProps) {
  const queryClient = useQueryClient();
  const { token } = theme.useToken();
  const tileStyle = useDetailTileStyle();
  const [expanded, setExpanded] = useState(false);

  const wakeupQuery = useQuery({
    queryKey: queryKeys.conceptWakeup(conceptId),
    queryFn: () => apiClient.wakeup(conceptId),
    enabled: expanded,
  });

  const adoptMutation = useMutation({
    mutationFn: async (suggestion: WakeupSuggestion) => {
      // Suggestions carry no content_hash (read model), so the current hash of the
      // source document entity is fetched first to build a verifiable Evidence entry.
      const documentDetail = await apiClient.getDocumentDetail(suggestion.document_id);
      return apiClient.updateConcept(conceptId, {
        name: detail.concept.name,
        summary: detail.concept.summary,
        key_points: detail.concept.key_points,
        append_evidence: {
          document_id: suggestion.document_id,
          relative_path: suggestion.relative_path,
          content_hash: documentDetail.document.content_hash,
          locator: suggestion.locator,
          excerpt: suggestion.excerpt,
        },
        expected_file_sha256: detail.file_sha256,
      });
    },
    onSuccess: async () => {
      toast.success("已收录此出处到来源证据");
      await queryClient.invalidateQueries({ queryKey: queryKeys.conceptWakeup(conceptId) });
      await queryClient.invalidateQueries({ queryKey: queryKeys.conceptDetail(conceptId) });
    },
    onError: (err) => {
      if (err instanceof ApiClientError && err.status === 409) {
        onConflict();
        return;
      }
      toast.error(err instanceof ApiClientError ? err.message : "收录出处失败，请重试。");
    },
  });

  const suggestions = wakeupQuery.data?.suggestions ?? [];

  const renderSuggestion = (suggestion: WakeupSuggestion) => {
    const adoptTestId = `btn-adopt-evidence-${suggestion.document_id}-${suggestion.locator}`;
    return (
      <div
        key={`${suggestion.document_id}-${suggestion.locator}`}
        className="space-y-1.5 p-3"
        style={tileStyle}
        data-testid="wakeup-suggestion"
        data-document-id={suggestion.document_id}
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div
            className="t-12 flex min-w-0 flex-wrap items-center gap-2"
            style={{ color: token.colorTextSecondary }}
          >
            <span className="t-12 truncate font-medium" style={{ color: token.colorText }}>
              {suggestion.title || suggestion.relative_path}
            </span>
            <span className="t-12 font-mono truncate">{suggestion.relative_path}</span>
            <Tag color="processing" style={{ marginInlineEnd: 0 }}>
              {formatLocatorLabel(suggestion.locator)}
            </Tag>
          </div>
          <Button
            type="primary"
            size="small"
            ghost
            disabled={adoptMutation.isPending}
            loading={adoptMutation.isPending && adoptMutation.variables === suggestion}
            onClick={() => adoptMutation.mutate(suggestion)}
            data-testid={adoptTestId}
          >
            收录此出处
          </Button>
        </div>
        <p className="t-14 m-0" style={{ color: token.colorText }}>
          {suggestion.excerpt}
        </p>
      </div>
    );
  };

  return (
    <Collapse
      data-testid="wakeup-panel"
      activeKey={expanded ? ["wakeup"] : []}
      onChange={(keys) => setExpanded(keys.includes("wakeup"))}
      items={[
        {
          key: "wakeup",
          label: (
            <span
              className="t-14 inline-flex items-center gap-2"
              style={{ color: token.colorText }}
            >
              <HistoryOutlined aria-hidden="true" style={{ color: token.colorTextTertiary }} />
              发现历史相关文档（FTS5 反向唤醒）
            </span>
          ),
          children: wakeupQuery.isLoading ? (
            <Skeleton active paragraph={{ rows: 2 }} title={false} />
          ) : wakeupQuery.isError ? (
            <div
              className="t-12 px-3 py-2.5"
              style={{ ...tileStyle, color: token.colorTextSecondary }}
              data-testid="wakeup-error"
            >
              反向唤醒查询失败，请稍后重新展开重试。
            </div>
          ) : suggestions.length === 0 ? (
            <div
              className="t-12 px-3 py-2.5"
              style={{ ...tileStyle, color: token.colorTextTertiary }}
              data-testid="wakeup-empty"
            >
              暂未发现可唤醒的历史文档
            </div>
          ) : (
            <div className="space-y-2">
              <p className="t-12 m-0" style={{ color: token.colorTextTertiary }}>
                以下为库内尚未建立关联的历史句段，点「收录此出处」确认后方写入来源证据（原文零改动）
              </p>
              {suggestions.map(renderSuggestion)}
            </div>
          ),
        },
      ]}
    />
  );
}
