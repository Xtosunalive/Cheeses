import {
  type AuthContext,
  CheesesError,
  type ConceptCard,
  type ConceptWriteResponse,
  type Evidence,
  type EvidenceFreshnessStatus,
  type EvidenceWithStatus,
  type ListConceptsResponse,
  type RefreshConceptEvidenceRequest,
  assertWriteRole,
  isUserAuth,
} from "@cheeses/shared";
import type { CommandService } from "../../core/command.js";
import { isBlacklistedRelPath } from "../../core/ignore-paths.js";
import { type ActorFilter, canActorSeeAuthor } from "../../core/member-source-dirs.js";
import type { ReadModelStore, RuntimeConcept, RuntimeDocument } from "../../core/read-model.js";
import {
  aggregateConceptFreshness,
  evaluateEvidenceFreshnessPure,
  parseLocatorLineNo,
} from "./evidence-freshness-pure.js";

function readDocLinesSafe(
  runtimeDoc: RuntimeDocument,
  cache: Map<string, readonly string[] | null>,
): readonly string[] | null {
  const docId = runtimeDoc.document.id;
  if (cache.has(docId)) {
    return cache.get(docId) ?? null;
  }
  if (typeof runtimeDoc.content_markdown === "string") {
    const lines = runtimeDoc.content_markdown.split(/\r?\n/);
    cache.set(docId, lines);
    return lines;
  }
  cache.set(docId, null);
  return null;
}

function isMountedDoc(runtimeDoc: RuntimeDocument | undefined): runtimeDoc is RuntimeDocument {
  return Boolean(runtimeDoc && runtimeDoc.document.mount_status === "mounted");
}

/**
 * 为已富集的证据条目附加确定性鲜度状态与漂移对照（ADR-133）：
 * - 仅对有权查看且未被排除的文档读盘核对行内容；
 * - 正常（hash 相同）零磁盘读取；无权查看他人私有材料时不暴露原文与路径。
 */
export function attachEvidenceFreshness(
  store: ReadModelStore,
  evidence: readonly EvidenceWithStatus[],
  actor?: ActorFilter,
  lineCache = new Map<string, readonly string[] | null>(),
): { readonly evidence: EvidenceWithStatus[]; readonly freshness: EvidenceFreshnessStatus } {
  const ignorePaths = store.getOntology().ignore_paths ?? [];
  const statuses: EvidenceFreshnessStatus[] = [];

  const enriched = evidence.map((ev): EvidenceWithStatus => {
    if (isBlacklistedRelPath(ev.relative_path, ignorePaths)) {
      statuses.push("fresh");
      return { ...ev, freshness: "fresh" };
    }
    const runtimeDoc = store.getDocumentById(ev.document_id);
    if (runtimeDoc) {
      const excluded =
        runtimeDoc.document.excluded_by_blacklist ||
        isBlacklistedRelPath(runtimeDoc.document.relative_path, ignorePaths);
      if (excluded || !canActorSeeAuthor(actor, runtimeDoc.document.author_user_id)) {
        statuses.push("fresh");
        return { ...ev, freshness: "fresh" };
      }
    }
    if (!isMountedDoc(runtimeDoc)) {
      const evaluated = evaluateEvidenceFreshnessPure({ evidence: ev, docExists: false });
      statuses.push(evaluated.status);
      return {
        ...ev,
        freshness: evaluated.status,
        ...(evaluated.diff ? { drift_diff: evaluated.diff } : {}),
      };
    }

    const docLines =
      runtimeDoc.document.content_hash === ev.content_hash
        ? undefined
        : (readDocLinesSafe(runtimeDoc, lineCache) ?? undefined);
    const evaluated = evaluateEvidenceFreshnessPure({
      evidence: ev,
      docExists: true,
      docRelativePath: runtimeDoc.document.relative_path,
      docContentHash: runtimeDoc.document.content_hash,
      ...(docLines ? { docLines } : {}),
    });
    statuses.push(evaluated.status);
    return {
      ...ev,
      freshness: evaluated.status,
      ...(evaluated.diff ? { drift_diff: evaluated.diff } : {}),
    };
  });

  return {
    evidence: enriched,
    freshness: aggregateConceptFreshness(statuses),
  };
}

function computeConceptCardFreshness(
  store: ReadModelStore,
  runtime: RuntimeConcept,
  actor: ActorFilter | undefined,
  lineCache: Map<string, readonly string[] | null>,
): EvidenceFreshnessStatus {
  const ignorePaths = store.getOntology().ignore_paths ?? [];
  const statuses: EvidenceFreshnessStatus[] = [];
  for (const ev of runtime.concept.evidence) {
    if (isBlacklistedRelPath(ev.relative_path, ignorePaths)) {
      statuses.push("fresh");
      continue;
    }
    const runtimeDoc = store.getDocumentById(ev.document_id);
    if (runtimeDoc) {
      const excluded =
        runtimeDoc.document.excluded_by_blacklist ||
        isBlacklistedRelPath(runtimeDoc.document.relative_path, ignorePaths);
      if (excluded || !canActorSeeAuthor(actor, runtimeDoc.document.author_user_id)) {
        statuses.push("fresh");
        continue;
      }
    }
    if (!isMountedDoc(runtimeDoc)) {
      statuses.push("source_deleted");
      continue;
    }
    if (runtimeDoc.document.content_hash === ev.content_hash) {
      statuses.push("fresh");
      continue;
    }
    const docLines = readDocLinesSafe(runtimeDoc, lineCache) ?? undefined;
    statuses.push(
      evaluateEvidenceFreshnessPure({
        evidence: ev,
        docExists: true,
        docRelativePath: runtimeDoc.document.relative_path,
        docContentHash: runtimeDoc.document.content_hash,
        ...(docLines ? { docLines } : {}),
      }).status,
    );
  }
  return aggregateConceptFreshness(statuses);
}

/** 为概念列表响应的已确认概念卡附加确定性鲜度（正常文档 0 磁盘 I/O）。 */
export function enrichConceptCardsFreshness(
  store: ReadModelStore,
  response: ListConceptsResponse,
  actor?: ActorFilter,
): ListConceptsResponse {
  const lineCache = new Map<string, readonly string[] | null>();
  const freshnessById = new Map<string, EvidenceFreshnessStatus>();

  const enrichCard = (card: ConceptCard): ConceptCard => {
    if (card.certification !== "certified" || !card.id) return card;
    let freshness = freshnessById.get(card.id);
    if (!freshness) {
      const runtime = store.getConceptById(card.id);
      freshness = runtime ? computeConceptCardFreshness(store, runtime, actor, lineCache) : "fresh";
      freshnessById.set(card.id, freshness);
    }
    return { ...card, freshness };
  };

  return {
    ...response,
    items: response.items.map(enrichCard),
    ...(response.groups
      ? {
          groups: response.groups.map((group) => ({
            ...group,
            items: group.items.map(enrichCard),
          })),
        }
      : {}),
  };
}

function canActorWriteConcept(
  store: ReadModelStore,
  runtime: RuntimeConcept,
  auth: AuthContext,
): boolean {
  if (!isUserAuth(auth)) return false;
  if (auth.system_role === "owner") return true;
  if (runtime.concept.created_by_user_id === auth.user_id) return true;
  const domains = store.getOntology().domains ?? [];
  return domains.some(
    (dom) =>
      runtime.concept.domain_ids.includes(dom.id) &&
      (dom.steward_user_ids ?? []).includes(auth.user_id),
  );
}

/**
 * `POST /api/concepts/:id/evidence/refresh`（ADR-133 / UI-R6-03）：
 * L1 低风险确定性基线同步，经 `CommandService.runExclusive` 串行落盘并校验
 * `expected_file_sha256` 乐观并发锁；`source_deleted` 拒收 422、越权/排除拒收 403/404。
 */
export async function refreshConceptEvidenceAction(
  store: ReadModelStore,
  command: CommandService,
  conceptId: string,
  input: RefreshConceptEvidenceRequest,
  auth: AuthContext,
): Promise<ConceptWriteResponse> {
  assertWriteRole(auth);

  // P1-02：全部来源版本、定位、权限、排除与冲突校验均移入串行队列执行阶段，
  // 保证落盘时引用的原文严格等于用户确认时所见的来源版本。
  return command.refreshConceptEvidence(
    conceptId,
    () => {
      const runtime = store.getConceptById(conceptId);
      if (!runtime) {
        throw new CheesesError(404, "NOT_FOUND", "未找到目标概念，请刷新后重试。");
      }
      if (runtime.concept.format_status !== "valid") {
        throw new CheesesError(422, "VALIDATION_ERROR", "概念页格式异常，已处于只读保护状态。");
      }
      if (!canActorWriteConcept(store, runtime, auth)) {
        throw new CheesesError(403, "ROLE_FORBIDDEN", "无权同步该概念的来源引用。");
      }

      const targetIdx = runtime.concept.evidence.findIndex(
        (ev) => ev.document_id === input.document_id && ev.locator === input.locator,
      );
      if (targetIdx < 0) {
        throw new CheesesError(404, "NOT_FOUND", "未找到对应的来源引用条目。");
      }

      const runtimeDoc = store.getDocumentById(input.document_id);
      if (!isMountedDoc(runtimeDoc)) {
        throw new CheesesError(
          422,
          "VALIDATION_ERROR",
          "原来源文档已删除，无法同步引用，请进入编辑态移除该条失效来源。",
        );
      }
      const ignorePaths = store.getOntology().ignore_paths ?? [];
      const excluded =
        runtimeDoc.document.excluded_by_blacklist ||
        isBlacklistedRelPath(runtimeDoc.document.relative_path, ignorePaths);
      if (excluded || !canActorSeeAuthor(auth, runtimeDoc.document.author_user_id)) {
        throw new CheesesError(404, "NOT_FOUND", "目标来源文档不可访问或已被排除。");
      }

      if (runtimeDoc.document.content_hash !== input.expected_source_content_hash) {
        throw new CheesesError(
          409,
          "CONFLICT_DISK_MODIFIED",
          "来源文档已再次更新，请刷新对照后再同步引用。",
          {
            details: [{ field: "expected_source_content_hash", message: "来源文档内容哈希已变化" }],
          },
        );
      }

      const lines = readDocLinesSafe(runtimeDoc, new Map());
      if (!lines) {
        throw new CheesesError(
          422,
          "VALIDATION_ERROR",
          "原来源文档无法读取，请进入编辑态移除该条失效来源。",
        );
      }

      const nextLocator = (input.new_locator ?? input.locator).trim();
      const lineNo = parseLocatorLineNo(nextLocator);
      if (lineNo === null || lineNo < 1 || lineNo > lines.length) {
        throw new CheesesError(422, "VALIDATION_ERROR", "目标行号超出当前文档范围，请重新核对。");
      }
      const nextExcerpt = (lines[lineNo - 1] ?? "").trim();
      if (!nextExcerpt) {
        throw new CheesesError(422, "VALIDATION_ERROR", "目标行为空，无法作为有效引用摘录。");
      }

      const refreshedLocator = `L${lineNo}`;
      // P1-01：禁止隐式去重吞掉同概念下另一条引用；目标行号与同概念其他条目冲突时明确拒收
      const collidesWithOther = runtime.concept.evidence.some(
        (ev, idx) =>
          idx !== targetIdx &&
          ev.document_id === runtimeDoc.document.id &&
          ev.locator === refreshedLocator,
      );
      if (collidesWithOther) {
        throw new CheesesError(
          422,
          "VALIDATION_ERROR",
          `目标定位 ${refreshedLocator} 与当前概念下另一条来源引用冲突，请先同步下方引用或进入编辑态调整。`,
          {
            details: [
              { field: "new_locator", message: `目标定位 ${refreshedLocator} 已被另一条引用占用` },
            ],
          },
        );
      }

      const updatedEntry: Evidence = {
        document_id: runtimeDoc.document.id,
        relative_path: runtimeDoc.document.relative_path,
        content_hash: runtimeDoc.document.content_hash,
        locator: refreshedLocator,
        excerpt: nextExcerpt,
      };
      const nextEvidence = runtime.concept.evidence.map((ev, idx) =>
        idx === targetIdx ? updatedEntry : ev,
      );

      return {
        input: {
          name: runtime.concept.name,
          type: runtime.concept.type ?? null,
          aliases: runtime.concept.aliases,
          summary: runtime.concept.summary,
          key_points: runtime.concept.key_points,
          tags: runtime.concept.tags,
          properties: runtime.concept.properties,
          domain_ids: runtime.concept.domain_ids,
          expected_file_sha256: input.expected_file_sha256,
        },
        replaceEvidence: nextEvidence,
      };
    },
    auth,
  );
}
