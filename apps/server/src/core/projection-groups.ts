import type {
  ConceptCard,
  ConceptGroup,
  ConceptGroupBy,
  ConceptGroupJump,
  Evidence,
  OntologyFile,
  PendingConcept,
} from "@cheeses/shared";
import { type ActorFilter, canActorSeeAuthor } from "./member-source-dirs.js";
import type { RuntimeConcept, RuntimeDocument, RuntimeRelation } from "./read-model.js";

/**
 * M12（契约 06 §5.5 / ADR-068 ②⑩）：概念列表投影的归堆与组卡 `jump` 解析。
 * 纯只读函数，供 `read-model-projections.ts` 消费；`flat` 已退役（显式传参由
 * `ListConceptsQuerySchema.strict()` 在 API 门拒绝 422，投影层只收 3 分组视角）。
 */

export interface ProjectionSource {
  readonly documentsById: Map<string, RuntimeDocument>;
  readonly conceptsById: Map<string, RuntimeConcept>;
  readonly pendingConcepts: Map<string, PendingConcept>;
  readonly relationsById: Map<string, RuntimeRelation>;
  getOntology(): OntologyFile;
  /**
   * v3.0 M24（契约 06 §一.2）`updated_at` 时间源依赖倒置缝（Rule 1：core 禁读 collab）：
   * 返回概念最近更新时间 ISO 串——优先 `concept_revisions/activity_events` 最近时间，
   * 无协作记录回落概念页文件 `mtime`；接线由组合根（createApp）注入，未注入即缺省
   * （卡片不产 `updated_at`，诚实降级不猜时间）。
   */
  conceptUpdatedAtOf?: (conceptId: string) => string | undefined;
}

const STANDALONE_GROUP_KEY = "__standalone__";
const STANDALONE_GROUP_LABEL = "独立概念（无来源文档）";
const ROOT_DIR_KEY = "__root__";
const ROOT_DIR_LABEL = "根目录";
/** 候选组（ADR-095 ②）：`__pending_suggested__:<domain_id>`「建议归入：<域名>」与「未归域」；均不产 `jump`。 */
const PENDING_SUGGESTED_KEY_PREFIX = "__pending_suggested__:";
const PENDING_SUGGESTED_LABEL_PREFIX = "建议归入：";
const PENDING_UNASSIGNED_KEY = "__pending_unassigned__";
const PENDING_UNASSIGNED_LABEL = "未归域";
const PENDING_SUGGESTED_ORDER_BASE = 9_000;
const PENDING_UNASSIGNED_ORDER = 10_000;

function parentDirOf(relativePath: string): string {
  const normalized = relativePath.replace(/\\/g, "/").replace(/^\/+/, "");
  const idx = normalized.lastIndexOf("/");
  return idx === -1 ? "" : normalized.slice(0, idx);
}

export interface CardWithMeta {
  readonly card: ConceptCard;
  readonly domainIds: readonly string[];
  readonly evidencePaths: readonly string[];
}

export function resolveEvidencePaths(
  source: Pick<ProjectionSource, "documentsById">,
  evidence: readonly Evidence[],
  actor?: ActorFilter,
): string[] {
  const seen = new Set<string>();
  const paths: string[] = [];
  for (const ev of evidence) {
    const runtimeDoc = source.documentsById.get(ev.document_id);
    if (actor && runtimeDoc && !canActorSeeAuthor(actor, runtimeDoc.document.author_user_id)) {
      continue;
    }
    const livePath = runtimeDoc?.document.relative_path;
    const relPath = (livePath ?? ev.relative_path).replace(/\\/g, "/").replace(/^\/+/, "");
    if (!relPath || seen.has(relPath)) continue;
    seen.add(relPath);
    paths.push(relPath);
  }
  return paths;
}

/**
 * 契约 06 §5.5.3：`jump` 服务端一次性解析（前端零查表零猜测）。
 * domain 组取组键 `domain_id`；dir 组取目录前缀（根目录组产空串）；file 组按组键
 * 路径反查活文档 `doc_id`。候选组、「独立概念（无来源文档）」特殊组与解析失败
 * （文档已删 / 改名）不产 `jump`。
 */
function resolveGroupJump(
  source: ProjectionSource,
  groupBy: ConceptGroupBy,
  key: string,
  actor?: ActorFilter,
): ConceptGroupJump | undefined {
  if (groupBy === "domain") {
    if (key === PENDING_UNASSIGNED_KEY || key.startsWith(PENDING_SUGGESTED_KEY_PREFIX)) {
      return undefined;
    }
    return { kind: "domain", domain_id: key };
  }
  if (key === STANDALONE_GROUP_KEY) {
    return undefined;
  }
  if (groupBy === "dir") {
    return { kind: "dir", dir_prefix: key === ROOT_DIR_KEY ? "" : key };
  }
  // groupBy === "file"
  for (const doc of source.documentsById.values()) {
    if (actor && !canActorSeeAuthor(actor, doc.document.author_user_id)) {
      continue;
    }
    const relPath = doc.document.relative_path.replace(/\\/g, "/").replace(/^\/+/, "");
    if (relPath === key) {
      return { kind: "file", doc_id: doc.document.id };
    }
  }
  return undefined;
}

export function buildConceptGroups(
  source: ProjectionSource,
  entries: readonly CardWithMeta[],
  groupBy: ConceptGroupBy,
  actor?: ActorFilter,
): ConceptGroup[] {
  if (entries.length === 0) {
    return [];
  }

  const buckets = new Map<
    string,
    { label: string; items: ConceptCard[]; order: number; suggestedDomainId?: string }
  >();

  const pushToBucket = (
    key: string,
    label: string,
    card: ConceptCard,
    order = 0,
    suggestedDomainId?: string,
  ) => {
    let bucket = buckets.get(key);
    if (!bucket) {
      bucket = { label, items: [], order, ...(suggestedDomainId ? { suggestedDomainId } : {}) };
      buckets.set(key, bucket);
    }
    bucket.items.push(card);
  };

  if (groupBy === "domain") {
    const domains = source.getOntology().domains;
    const domainMeta = new Map<string, { name: string; order: number }>();
    domains.forEach((dom, index) => {
      domainMeta.set(dom.id, { name: dom.name, order: index });
    });

    for (const entry of entries) {
      if (entry.card.certification === "pending") {
        // ADR-095 ②：候选按首个建议域归「建议归入：<域名>」（沉在已确认组之后），无建议归「未归域」
        const suggestedId = entry.card.suggested_domain_ids?.[0];
        const meta = suggestedId ? domainMeta.get(suggestedId) : undefined;
        if (suggestedId && meta) {
          pushToBucket(
            `${PENDING_SUGGESTED_KEY_PREFIX}${suggestedId}`,
            `${PENDING_SUGGESTED_LABEL_PREFIX}${meta.name}`,
            entry.card,
            PENDING_SUGGESTED_ORDER_BASE + meta.order,
            suggestedId,
          );
        } else {
          pushToBucket(
            PENDING_UNASSIGNED_KEY,
            PENDING_UNASSIGNED_LABEL,
            entry.card,
            PENDING_UNASSIGNED_ORDER,
          );
        }
        continue;
      }
      const domIds = entry.domainIds.length > 0 ? entry.domainIds : [domains[0]?.id ?? "default"];
      const seenDom = new Set<string>();
      for (const did of domIds) {
        if (seenDom.has(did)) continue;
        seenDom.add(did);
        const meta = domainMeta.get(did);
        pushToBucket(did, meta?.name ?? did, entry.card, meta?.order ?? 5_000);
      }
    }
  } else if (groupBy === "dir") {
    for (const entry of entries) {
      if (entry.evidencePaths.length === 0) {
        pushToBucket(STANDALONE_GROUP_KEY, STANDALONE_GROUP_LABEL, entry.card, 10_000);
        continue;
      }
      const seenDir = new Set<string>();
      for (const relPath of entry.evidencePaths) {
        const dir = parentDirOf(relPath);
        const key = dir === "" ? ROOT_DIR_KEY : dir;
        if (seenDir.has(key)) continue;
        seenDir.add(key);
        pushToBucket(key, dir === "" ? ROOT_DIR_LABEL : `${dir}/`, entry.card, dir === "" ? -1 : 0);
      }
    }
  } else {
    // groupBy === "file"
    for (const entry of entries) {
      if (entry.evidencePaths.length === 0) {
        pushToBucket(STANDALONE_GROUP_KEY, STANDALONE_GROUP_LABEL, entry.card, 10_000);
        continue;
      }
      for (const relPath of entry.evidencePaths) {
        pushToBucket(relPath, relPath, entry.card, 0);
      }
    }
  }

  return [...buckets.entries()]
    .sort(([keyA, a], [keyB, b]) => {
      if (a.order !== b.order) {
        return a.order - b.order;
      }
      return a.label.localeCompare(b.label, "zh-CN") || keyA.localeCompare(keyB);
    })
    .map(([key, bucket]) => ({
      key,
      label: bucket.label,
      count: bucket.items.length,
      items: bucket.items,
      ...(bucket.suggestedDomainId ? { suggested_domain_id: bucket.suggestedDomainId } : {}),
      jump: resolveGroupJump(source, groupBy, key, actor),
    }));
}
