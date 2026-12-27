import { ApiClientError, apiClient } from "@/lib/api-client";
import { isProposalQueuedResponse } from "@/lib/api-client-m17";
import { toast } from "@/lib/toast";
import { type ConceptDetailResponse, normalizeTerm } from "@cheeses/shared";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Button, theme } from "antd";
import { useState } from "react";
import type { ExistingConceptOption } from "./SelectionToolbar";

export function HoverEvidence({
  detail,
  documentId,
  documentHash,
  lineNo,
  line,
  concepts,
  onClose,
  onManage,
}: {
  detail: ConceptDetailResponse;
  documentId: string;
  documentHash?: string;
  lineNo: number;
  line: string;
  concepts: ExistingConceptOption[];
  onClose: () => void;
  onManage?: (id: string) => void;
}) {
  const { token } = theme.useToken();
  const queryClient = useQueryClient();
  const [version] = useState(detail.file_sha256);
  const { concept } = detail;
  const matches = detail.evidence.filter(
    (ev) => ev.document_id === documentId && ev.locator === `L${lineNo}`,
  );
  const terms = new Set([concept.name, ...concept.aliases].map(normalizeTerm));
  const ambiguous = concepts.some(
    (c) => c.id !== concept.id && [c.name, ...c.aliases].some((t) => terms.has(normalizeTerm(t))),
  );
  const target = matches.length === 1 ? matches[0] : undefined;
  const remove = useMutation({
    mutationFn: async () => {
      if (!target) throw new Error();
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
  if (!matches.length) return null;
  const borderStyle = { borderTop: `1px solid ${token.colorBorderSecondary}` };
  if (
    !target ||
    documentHash !== target.content_hash ||
    !target.source_exists ||
    target.can_open_source === false ||
    version !== detail.file_sha256 ||
    !line ||
    target.excerpt.trim() !== line ||
    ambiguous ||
    !concepts.some((c) => c.id === concept.id)
  ) {
    return onManage ? (
      <div className="pt-2" style={borderStyle} data-testid="hover-evidence-container">
        <Button
          size="small"
          data-testid="hover-card-manage-evidence-btn"
          onClick={() => {
            onClose();
            onManage(concept.id);
          }}
        >
          核对出处
        </Button>
      </div>
    ) : null;
  }
  return (
    <div
      className="flex w-full min-w-0 flex-col items-start gap-1 pt-2"
      style={borderStyle}
      data-testid="hover-evidence-container"
    >
      <div
        className="max-h-28 w-full overflow-auto break-words"
        data-testid="hover-evidence-excerpt"
      >
        {target.locator}　{target.excerpt}
      </div>
      <Button
        size="small"
        type="text"
        danger
        loading={remove.isPending}
        onClick={() => remove.mutate()}
        data-testid="hover-card-remove-evidence-btn"
      >
        移除此条出处
      </Button>
    </div>
  );
}
