import { ApiClientError, apiClient } from "@/lib/api-client";
import { isProposalQueuedResponse } from "@/lib/api-client-m17";
import { toast } from "@/lib/toast";
import { type ConceptDetailResponse, normalizeTerm } from "@cheeses/shared";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Button, theme } from "antd";
import { useState } from "react";
import type { ExistingConceptOption } from "./SelectionToolbar";

interface HoverEvidenceActionState {
  readonly canRemove: boolean;
  readonly isRemoving: boolean;
  readonly removeEvidence: () => void;
  readonly needsManageFallback: boolean;
}

export function useHoverEvidenceAction({
  detail,
  documentId,
  documentHash,
  lineNo,
  line,
  concepts,
  onClose,
}: {
  readonly detail?: ConceptDetailResponse;
  readonly documentId: string;
  readonly documentHash?: string;
  readonly lineNo: number;
  readonly line: string;
  readonly concepts: ExistingConceptOption[];
  readonly onClose: () => void;
}): HoverEvidenceActionState {
  const queryClient = useQueryClient();
  const sessionKey = detail ? `${documentId}:${detail.concept.id}:${lineNo}` : null;
  const [capturedVersion, setCapturedVersion] = useState<{
    readonly key: string;
    readonly sha: string;
  } | null>(() => (sessionKey && detail ? { key: sessionKey, sha: detail.file_sha256 } : null));

  if (sessionKey && detail && capturedVersion?.key !== sessionKey) {
    setCapturedVersion({ key: sessionKey, sha: detail.file_sha256 });
  } else if (!sessionKey && capturedVersion !== null) {
    setCapturedVersion(null);
  }

  const version = capturedVersion?.key === sessionKey ? capturedVersion.sha : detail?.file_sha256;
  const concept = detail?.concept;
  const matches = detail
    ? detail.evidence.filter((ev) => ev.document_id === documentId && ev.locator === `L${lineNo}`)
    : [];
  const terms = concept
    ? new Set([concept.name, ...concept.aliases].map(normalizeTerm))
    : new Set<string>();
  const ambiguous = concept
    ? concepts.some(
        (c) =>
          c.id !== concept.id && [c.name, ...c.aliases].some((t) => terms.has(normalizeTerm(t))),
      )
    : false;
  const target = matches.length === 1 ? matches[0] : undefined;
  const hasMatches = matches.length > 0;
  const canRemove = Boolean(
    detail &&
      concept &&
      target &&
      documentHash === target.content_hash &&
      target.source_exists &&
      target.can_open_source !== false &&
      version === detail.file_sha256 &&
      Boolean(line) &&
      target.excerpt.trim() === line &&
      !ambiguous &&
      concepts.some((c) => c.id === concept.id),
  );

  const remove = useMutation({
    mutationFn: async () => {
      if (!target || !concept || !version) throw new Error();
      const { document_id, locator, excerpt } = target;
      const current = await apiClient.getDocumentDetail(document_id, {
        ifMatch: target.content_hash,
      });
      if (
        current.document.excluded_by_blacklist ||
        current.document.mount_status !== "mounted" ||
        current.document.content_hash !== target.content_hash ||
        current.content_markdown.split(/\r?\n/)[lineNo - 1]?.trim() !== excerpt.trim()
      ) {
        throw new Error("原文已变化，请刷新后核对出处。");
      }
      return apiClient.updateConcept(concept.id, {
        name: concept.name,
        summary: concept.summary,
        key_points: concept.key_points,
        remove_evidence: [{ document_id, locator, excerpt }],
        expected_file_sha256: version,
      });
    },
    onSuccess: async (res) => {
      onClose();
      if (isProposalQueuedResponse(res)) toast.info("已提交移除出处申请，等待域维护者审批");
      else toast.success("已移除此条出处绑定");
      await queryClient.invalidateQueries();
    },
    onError: (err) => {
      toast.error(err instanceof ApiClientError ? err.message : "请刷新后核对出处，未移除。");
    },
  });

  return {
    canRemove,
    isRemoving: remove.isPending,
    removeEvidence: () => {
      if (canRemove && !remove.isPending) {
        remove.mutate();
      }
    },
    needsManageFallback: hasMatches && !canRemove,
  };
}

export function HoverEvidence({
  conceptId,
  needsManageFallback,
  onClose,
  onManage,
}: {
  readonly conceptId: string;
  readonly needsManageFallback: boolean;
  readonly onClose: () => void;
  readonly onManage?: (id: string) => void;
}) {
  const { token } = theme.useToken();
  if (!needsManageFallback || !onManage) return null;
  return (
    <div
      className="pt-2"
      style={{ borderTop: `1px solid ${token.colorBorderSecondary}` }}
      data-testid="hover-evidence-container"
    >
      <Button
        size="small"
        data-testid="hover-card-manage-evidence-btn"
        onClick={() => {
          onClose();
          onManage(conceptId);
        }}
      >
        核对出处
      </Button>
    </div>
  );
}
