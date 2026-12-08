import type { DocumentDetailResponse } from "@cheeses/shared";
import { useMemo } from "react";
import type { ExistingConceptOption } from "./SelectionToolbar";
import type { PlainTextConceptTarget } from "./WikilinkMarkdownPreview";
import {
  computeDocCertifiedEntityById,
  computeEnrichedMentions,
  computeLineBindingMap,
  computePlainTextConcepts,
  computeTargetConceptMap,
} from "./document-mentions";

/** `listConcepts({ status: "certified" })` 行的最小结构（仅取挂载候选所需字段）。 */
interface CertifiedItemStub {
  id: string;
  name: string;
  aliases: string[];
  summary: string;
  certification: string;
  format_status: string;
  owner_user_id?: string | null;
}

/**
 * 文档详情「本文概念」派生模型（从 DocumentDetailView 拆出保持单组件 ≤400 行）：
 * 全部 memo 集中一处，输入仅 detail 响应与已确认概念列表，输出供右侧 SidePanel 与
 * 正文高亮、划词动作共用。
 */
export function useDocumentMentionModel(
  detail: DocumentDetailResponse | undefined,
  certifiedItems: readonly CertifiedItemStub[],
) {
  const mentionedConcepts = detail?.mentioned_concepts ?? [];
  const sourceTags = detail?.source_tags ?? [];
  const ambiguousWikilinks = detail?.ambiguous_wikilinks ?? [];

  const enrichedMentions = useMemo(
    () => computeEnrichedMentions(mentionedConcepts),
    [mentionedConcepts],
  );
  const pendingMentions = useMemo(
    () => enrichedMentions.filter((e) => e.item.kind === "pending"),
    [enrichedMentions],
  );
  const certifiedMentions = useMemo(
    () => enrichedMentions.filter((e) => e.item.kind === "certified"),
    [enrichedMentions],
  );
  const targetConceptMap = useMemo(
    () => computeTargetConceptMap(enrichedMentions),
    [enrichedMentions],
  );
  const lineBindingByLine = useMemo(
    () => computeLineBindingMap(detail?.line_bindings, enrichedMentions),
    [detail?.line_bindings, enrichedMentions],
  );
  const plainTextConcepts = useMemo<PlainTextConceptTarget[]>(
    () => computePlainTextConcepts(enrichedMentions),
    [enrichedMentions],
  );
  const docCertifiedEntityById = useMemo(
    () => computeDocCertifiedEntityById(enrichedMentions),
    [enrichedMentions],
  );
  // v2.0 M18（R18 / 剧本 21 ②）：certified 提及的确认人 id 按概念 id 对位（防御式，
  // Server 同期填充 `DocumentMentionedConcept.created_by_user_id`），供划词同名候选消歧。
  const createdByByConceptId = useMemo(() => {
    const map = new Map<string, string>();
    for (const mention of mentionedConcepts) {
      if (mention.kind === "certified" && mention.id && mention.created_by_user_id) {
        map.set(mention.id, mention.created_by_user_id);
      }
    }
    return map;
  }, [mentionedConcepts]);

  const existingConceptOptions = useMemo<ExistingConceptOption[]>(() => {
    return certifiedItems
      .filter((item) => item.certification === "certified" && item.format_status === "valid")
      .map((item) => ({
        id: item.id,
        name: item.name,
        aliases: item.aliases,
        summary: item.summary,
        colorIndex: docCertifiedEntityById.get(item.id)?.colorIndex,
        created_by_user_id: createdByByConceptId.get(item.id) ?? item.owner_user_id ?? null,
      }));
  }, [certifiedItems, docCertifiedEntityById, createdByByConceptId]);

  return {
    mentionedConcepts,
    sourceTags,
    ambiguousWikilinks,
    enrichedMentions,
    pendingMentions,
    certifiedMentions,
    targetConceptMap,
    lineBindingByLine,
    plainTextConcepts,
    docCertifiedEntityById,
    existingConceptOptions,
  };
}
