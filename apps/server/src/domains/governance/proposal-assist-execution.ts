import type {
  ChangeProposal,
  ConceptWriteResponse,
  DedupeAcceptRequest,
  RelationSuggestionAcceptRequest,
} from "@cheeses/shared";
import type { CommandService } from "../../core/command.js";
import type { ReadModelStore } from "../../core/read-model.js";

/**
 * v3.0 M23 建库辅助采纳提案的审批落盘执行与派单域解析（从 proposal-execution 抽出
 * 保持宿主 ≤400 行，AGENTS §3 物理模块化红线）：B 档审批通过后按原始采纳载荷重放
 * Command 串行队列，不走 3-Way 概念更新分支（`assist.dedupe_accept` 的 target_kind
 * 为 concept 的早退拦截点）。
 */

interface AssistProposalOutcome {
  readonly writeResponse?: ConceptWriteResponse;
}

function uniqueStrings(items: readonly (string | undefined)[]): string[] {
  return [...new Set(items.filter((x): x is string => typeof x === "string" && x.length > 0))];
}

/**
 * 去重归并提案派单域：双端域并集（concept 取概念域；pending 取证据文档推导域）。
 * 载荷不含 left/right 引用（非 assist.dedupe_accept）时返回 null 交回宿主通用分支。
 */
export function resolveAssistProposalDomainIds(
  store: ReadModelStore,
  patchPayload: Record<string, unknown>,
): string[] | null {
  if (
    typeof patchPayload.left_ref_kind !== "string" ||
    typeof patchPayload.right_ref_kind !== "string"
  ) {
    return null;
  }
  const domainIds = new Set<string>();
  const collectRefDomains = (refKind: unknown, refId: unknown) => {
    if (refKind === "concept" && typeof refId === "string") {
      for (const id of store.getConceptById(refId)?.concept.domain_ids ?? []) domainIds.add(id);
    } else if (refKind === "pending" && typeof refId === "string") {
      const pending = store.getPendingConcept(refId);
      for (const ev of pending?.evidence ?? []) {
        for (const id of store.getDocumentById(ev.document_id)?.resolved_domain_ids ?? []) {
          domainIds.add(id);
        }
      }
    }
  };
  collectRefDomains(patchPayload.left_ref_kind, patchPayload.left_ref_id);
  collectRefDomains(patchPayload.right_ref_kind, patchPayload.right_ref_id);
  if (domainIds.size > 0) return uniqueStrings([...domainIds]);
  const fallback = patchPayload.domain_ids;
  return Array.isArray(fallback)
    ? uniqueStrings(fallback.filter((v): v is string => typeof v === "string"))
    : [];
}

/** 命中 assist.* 采纳动作时执行并返回结果；非 assist 动作返回 null 交回宿主分发。 */
export async function executeAssistProposal(
  store: ReadModelStore,
  command: CommandService,
  proposal: ChangeProposal,
  auth: import("@cheeses/shared").AuthContext,
): Promise<AssistProposalOutcome | null> {
  const payload = proposal.patch_payload;

  if (proposal.action_id === "assist.dedupe_accept") {
    const result = await command.acceptDedupeMerge(payload as unknown as DedupeAcceptRequest, auth);
    return {
      writeResponse:
        result.primary_concept && result.file_sha256
          ? {
              concept: result.primary_concept,
              file_sha256: result.file_sha256,
              ontology_version: result.ontology_version ?? store.getMeta().currentOntologyVersion,
            }
          : undefined,
    };
  }

  if (proposal.action_id === "assist.relation_accept") {
    await command.createSuggestedRelation(
      payload as unknown as RelationSuggestionAcceptRequest,
      auth,
    );
    return {};
  }

  return null;
}
