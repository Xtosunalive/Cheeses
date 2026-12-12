import { QueryErrorState } from "@/components/shell/QueryErrorState";
import { ApiClientError, apiClient } from "@/lib/api-client";
import { isProposalQueuedResponse } from "@/lib/api-client-m17";
import { queryKeys } from "@/lib/query-keys";
import { toast } from "@/lib/toast";
import type { ConceptDetailResponse, WakeupSuggestion } from "@cheeses/shared";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Button, Collapse, Skeleton, Tag, theme } from "antd";
import { useState } from "react";
import { EvidenceLineRow, parseEvidenceLineNo, useDetailTileStyle } from "./evidence-line";

export interface WakeupPanelProps {
  conceptId: string;
  detail: ConceptDetailResponse;
  /** Lifts 409 concurrent-conflict handling to the host page (ConflictDialog). */
  onConflict: () => void;
  /** 与来源证据一致的「点行跳原文」交互（按建议 locator 行号精确跳转）。 */
  onOpenDocument?: (documentId: string, lineNo?: number) => void;
}

/**
 * FTS5 reverse wakeup of historical unlinked document fragments (AC-R4-05).
 * Read-only suggestions; evidence is appended only after the human clicks
 * 「收录此出处」. The original .md files are never touched.
 */
export function WakeupPanel({ conceptId, detail, onConflict, onOpenDocument }: WakeupPanelProps) {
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
    onSuccess: async (res) => {
      if (isProposalQueuedResponse(res)) {
        toast.info("已提交收录出处申请，等待域维护者审批");
      } else {
        toast.success("已收录此出处到来源证据");
      }
      await queryClient.invalidateQueries({ queryKey: queryKeys.conceptWakeup(conceptId) });
      await queryClient.invalidateQueries({ queryKey: queryKeys.conceptDetail(conceptId) });
    },
    onError: (err) => {
      if (
        err instanceof ApiClientError &&
        err.status === 409 &&
        err.code !== "ACTIVE_LIBRARY_CHANGED"
      ) {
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
            className="flex min-w-0 flex-wrap items-center gap-2"
            style={{ color: token.colorTextSecondary }}
          >
            <span className="truncate font-medium" style={{ color: token.colorText }}>
              {suggestion.title || suggestion.relative_path}
            </span>
            <span className="truncate">{suggestion.relative_path}</span>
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
        {/* 与来源证据同一证据行表达：点击摘录行即按行号跳原文 */}
        <EvidenceLineRow
          locator={suggestion.locator}
          excerpt={suggestion.excerpt}
          onClick={
            onOpenDocument
              ? () =>
                  onOpenDocument(suggestion.document_id, parseEvidenceLineNo(suggestion.locator))
              : undefined
          }
          testId="wakeup-suggestion-line"
        />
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
          label: <span style={{ color: token.colorText }}>历史关联推荐</span>,
          children: wakeupQuery.isLoading ? (
            <Skeleton active paragraph={{ rows: 2 }} title={false} />
          ) : wakeupQuery.isError ? (
            <div style={{ ...tileStyle }} data-testid="wakeup-error" className="pt-1">
              {/* AC-R7-07 诚实四态：就近重试，不再要求「重新展开」 */}
              <QueryErrorState
                error={wakeupQuery.error}
                onRetry={() => void wakeupQuery.refetch()}
                compact
                testId="wakeup-error-state"
              />
            </div>
          ) : suggestions.length === 0 ? (
            <div
              className="px-3 py-2.5"
              style={{ ...tileStyle, color: token.colorTextTertiary }}
              data-testid="wakeup-empty"
            >
              暂未发现可唤醒的历史文档
            </div>
          ) : (
            <div className="space-y-2">
              <p className="m-0" style={{ color: token.colorTextTertiary }}>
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
