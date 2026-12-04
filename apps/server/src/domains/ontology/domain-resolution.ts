import {
  type Concept,
  DEFAULT_DOMAIN_ID,
  type Domain,
  type SourceDocument,
  normalizeTerm,
} from "@cheeses/shared";

/**
 * 生长型逻辑知识域解析纯函数（ADR-049，契约 06 §三 VAL-07 / §5.1 计算态）：
 * - 文档侧 `resolveDocumentDomains`：`match_tags`（原文 source_tags ∪ 关联概念 tags，
 *   归一化比对）∪ `linked_doc_ids` ∪ `linked_dir_prefixes` 多对多联合命中；
 *   无任何命中 → 默认域兜底；`ai_accessible_all` = 命中 ≥1 个 `ai_accessible=true`
 *   域 **且** 不落入任何 `ai_accessible=false` 域（多域全授权 Fail-Closed）；
 * - 概念侧 `resolveConceptAiAccessible`：其所有 `domain_ids` 全部 `ai_accessible=true`
 *   才置 1（未知域 id 一律 Fail-Closed 视为 false）。
 * 零 I/O、零状态：调用侧（投影 enricher / 域 CRUD 同事务重算 / 扫描收尾）传入最新
 * 本体快照，本模块不做任何缓存。
 */

/** 目录前缀边界匹配（与 core/ignore-paths 匹配形态等价的本地实现：仅整段边界，
 * `notes` 命中 `notes/a.md` 但不吞同级兄弟 `notes-b/`；容忍手写尾斜杠）。 */
export function matchesDomainDirPrefix(relPath: string, prefix: string): boolean {
  const cleanRel = relPath
    .normalize("NFC")
    .replace(/\\/g, "/")
    .replace(/^\/+/, "")
    .replace(/\/+$/, "");
  const cleanPrefix = prefix
    .normalize("NFC")
    .replace(/\\/g, "/")
    .trim()
    .replace(/^(\.\/)+/, "")
    .replace(/^\/+/, "")
    .replace(/\/+$/, "");
  if (cleanRel.length === 0 || cleanPrefix.length === 0) {
    return false;
  }
  return cleanRel === cleanPrefix || cleanRel.startsWith(`${cleanPrefix}/`);
}

/** 归一化标签命中：`normalizeTerm` 统一空格/大小写/NFKC 后比对。 */
function hitsAnyMatchTag(matchTags: readonly string[], docTags: readonly string[]): boolean {
  if (matchTags.length === 0 || docTags.length === 0) {
    return false;
  }
  const normalizedDocTags = new Set(docTags.map(normalizeTerm));
  return matchTags.some((tag) => normalizedDocTags.has(normalizeTerm(tag)));
}

export interface DocumentDomainResolution {
  /** 命中知识域 id 集（保持 ontology.yaml 声明顺序；空命中回退 [默认域]）。 */
  readonly resolved_domain_ids: readonly string[];
  /** 多域全授权 Fail-Closed 计算态（1 = 可出域；0 = 默认零出域）。 */
  readonly ai_accessible_all: 0 | 1;
}

/** 文档域解析入参：`docTags` 为 `extractSourceTags(content)` 结果，`conceptTags`
 * 为该文关联（active + valid）概念 tags 的并集——均由调用侧现取，保证零缓存。 */
export function resolveDocumentDomains(input: {
  readonly document: Pick<SourceDocument, "id" | "relative_path">;
  readonly docTags: readonly string[];
  readonly conceptTags: readonly string[];
  readonly domains: readonly Domain[];
}): DocumentDomainResolution {
  const { document, domains } = input;
  const combinedTags = [...input.docTags, ...input.conceptTags];
  const hits: Domain[] = [];
  for (const domain of domains) {
    const tagHit = hitsAnyMatchTag(domain.match_tags, combinedTags);
    const docHit = domain.linked_doc_ids.includes(document.id);
    const dirHit = domain.linked_dir_prefixes.some((prefix) =>
      matchesDomainDirPrefix(document.relative_path, prefix),
    );
    if (tagHit || docHit || dirHit) {
      hits.push(domain);
    }
  }

  // 无任何命中 → 默认域兜底（默认域 ai_accessible=false，保持零出域基线）
  if (hits.length > 0) {
    const someAccessible = hits.some((domain) => domain.ai_accessible);
    const allAccessible = hits.every((domain) => domain.ai_accessible);
    return {
      resolved_domain_ids: hits.map((domain) => domain.id),
      ai_accessible_all: someAccessible && allAccessible ? 1 : 0,
    };
  }
  const defaultDomain = domains.find((domain) => domain.id === DEFAULT_DOMAIN_ID);
  return {
    resolved_domain_ids: [DEFAULT_DOMAIN_ID],
    ai_accessible_all: defaultDomain?.ai_accessible === true ? 1 : 0,
  };
}

/** 概念出域门禁计算态：所有所属域均 `ai_accessible=true` 才为 1；未知/缺失域 Fail-Closed。 */
export function resolveConceptAiAccessible(
  concept: Pick<Concept, "domain_ids">,
  domains: readonly Domain[],
): 0 | 1 {
  if (concept.domain_ids.length === 0) {
    return 0;
  }
  const domainById = new Map(domains.map((domain) => [domain.id, domain]));
  return concept.domain_ids.every((id) => domainById.get(id)?.ai_accessible === true) ? 1 : 0;
}
