import { ApiClientError, apiClient } from "@/lib/api-client";
import { normalizeTerm } from "@cheeses/shared";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";

export interface LinkExistingConceptParams {
  conceptId: string;
  addAsAlias: boolean;
  selectedText: string;
  lineNo: number;
  excerpt: string;
}

/**
 * Links a text selection to an existing certified concept: appends the line
 * evidence (idempotent `append_evidence`) and optionally records the selected
 * text as an alias — never touching the source .md (AC-R3-02).
 */
export function useLinkExistingConcept(
  document: { id: string; relative_path: string; content_hash: string } | undefined,
  onLinked: (conceptId: string) => void,
) {
  const queryClient = useQueryClient();
  const [linkExistingError, setLinkExistingError] = useState<string | null>(null);

  const mutation = useMutation({
    mutationFn: async (params: LinkExistingConceptParams) => {
      if (!document) {
        throw new Error("当前文档尚未加载完成");
      }
      const conceptDetail = await apiClient.getConceptDetail(params.conceptId);
      const c = conceptDetail.concept;
      const nextAliases = [...c.aliases];
      const trimmedSelected = params.selectedText.trim();
      const normSelected = normalizeTerm(trimmedSelected);
      if (
        params.addAsAlias &&
        trimmedSelected &&
        normSelected !== normalizeTerm(c.name) &&
        !nextAliases.some((a) => normalizeTerm(a) === normSelected)
      ) {
        nextAliases.push(trimmedSelected);
      }

      await apiClient.updateConcept(params.conceptId, {
        name: c.name,
        aliases: nextAliases,
        summary: c.summary,
        key_points: c.key_points,
        tags: c.tags,
        properties: c.properties,
        append_evidence: {
          document_id: document.id,
          relative_path: document.relative_path,
          content_hash: document.content_hash,
          locator: `L${params.lineNo}`,
          excerpt: params.excerpt.slice(0, 280),
        },
        expected_file_sha256: conceptDetail.file_sha256,
      });

      return { conceptId: params.conceptId };
    },
    onSuccess: async ({ conceptId }) => {
      setLinkExistingError(null);
      await queryClient.invalidateQueries();
      onLinked(conceptId);
    },
    onError: (err) => {
      setLinkExistingError(
        err instanceof ApiClientError ? err.message : "关联已有概念失败，请重试。",
      );
    },
  });

  return { mutation, linkExistingError };
}
