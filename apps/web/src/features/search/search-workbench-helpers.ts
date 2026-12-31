import type {
  ConceptDetailResponse,
  ContextLayerStatus,
  PassageKind,
  SearchConceptHit,
} from "@cheeses/shared";

export type SearchScopeTab = "all" | "documents" | "passages" | "concepts";

export const PASSAGE_KIND_LABELS: Record<PassageKind, string> = {
  prose: "正文",
  list: "列表",
  code: "代码",
  blockquote: "引语",
  callout: "提示块",
};

const PASSAGE_COLLAPSE_MAX_LINES = 8;
const PASSAGE_COLLAPSE_MAX_CHARS = 360;

export function isPassageContentCollapsible(content: string): boolean {
  if (content.length > PASSAGE_COLLAPSE_MAX_CHARS) return true;
  let lineCount = 1;
  for (let i = 0; i < content.length; i += 1) {
    if (content.charCodeAt(i) === 10) {
      lineCount += 1;
      if (lineCount > PASSAGE_COLLAPSE_MAX_LINES) return true;
    }
  }
  return false;
}

interface SearchConceptChild {
  id: string;
  name: string;
  relationLabel: string;
  summary: string;
}

export interface SearchConceptDisplayNode {
  id: string;
  pendingKey?: string;
  name: string;
  domainName: string;
  summary: string;
  aliases: string[];
  hasPii: boolean;
  children: SearchConceptChild[];
}

export function hitToConceptDisplayNode(
  hit: SearchConceptHit,
  detail?: ConceptDetailResponse | null,
  domainNameById?: ReadonlyMap<string, string>,
): SearchConceptDisplayNode {
  const children: SearchConceptChild[] = detail
    ? detail.relations.slice(0, 5).map((rel) => ({
        id: rel.peer_id,
        name: rel.peer_name,
        relationLabel: rel.relation_display_name,
        summary: rel.direction === "outgoing" ? "出向关联" : "入向关联",
      }))
    : [];
  const primaryDomainId = detail?.concept.domain_ids[0];
  const resolvedDomainName = primaryDomainId ? domainNameById?.get(primaryDomainId) : undefined;
  return {
    id: hit.pending_key ?? hit.id,
    pendingKey: hit.pending_key,
    name: hit.name,
    domainName: resolvedDomainName ?? (hit.certification === "pending" ? "待确认候选" : "概念库"),
    summary: detail?.concept.summary || hit.summary || hit.snippet,
    aliases: detail?.concept.aliases ?? hit.aliases,
    hasPii: detail?.pii_tagged ?? false,
    children,
  };
}

export type PassageSummaryDotState = ContextLayerStatus | "error" | null;

export const PASSAGE_SUMMARY_PLAIN_META: Partial<
  Record<ContextLayerStatus, { suffix: string; text: string }>
> = {
  not_generated: { suffix: "not-generated", text: "尚未生成摘要" },
  no_match: { suffix: "no-match", text: "当前文档已排除或暂无匹配摘要" },
  unauthorized: {
    suffix: "unauthorized",
    text: "未配置对话模型，请先在「设置 → 模型与索引」中配置",
  },
};

const MAX_SHARED_SUMMARY_DOTS = 200;
const sharedSummaryDots = new Map<string, PassageSummaryDotState>();
const summaryDotListeners = new Set<() => void>();

export function subscribePassageSummaryDot(listener: () => void): () => void {
  summaryDotListeners.add(listener);
  return () => {
    summaryDotListeners.delete(listener);
  };
}

export function getPassageSummaryDot(targetKey: string): PassageSummaryDotState {
  return sharedSummaryDots.get(targetKey) ?? null;
}

export function setPassageSummaryDot(targetKey: string, next: PassageSummaryDotState): void {
  const prev = sharedSummaryDots.get(targetKey) ?? null;
  if (prev === next) return;
  if (next === null) {
    sharedSummaryDots.delete(targetKey);
  } else {
    sharedSummaryDots.set(targetKey, next);
    if (sharedSummaryDots.size > MAX_SHARED_SUMMARY_DOTS) {
      const oldestKey = sharedSummaryDots.keys().next().value;
      if (oldestKey !== undefined) sharedSummaryDots.delete(oldestKey);
    }
  }
  for (const listener of summaryDotListeners) {
    listener();
  }
}
