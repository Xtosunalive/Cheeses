import {
  type Concept,
  DEFAULT_DOMAIN_ID,
  type DocumentDomainReason,
  type Domain,
  type SourceDocument,
  normalizeTerm,
} from "@cheeses/shared";

/**
 * 生长型逻辑知识域解析纯函数（ADR-049 + v1.3 ADR-073，契约 06 §5.1 / 契约 07 §2.2）：
 * **零授权裁决、零安全职责**——本模块只回答「文档纯主题上属于哪些知识域、逐域命中
 * 来源是什么」；云端 AI 加工边界（`ai_batch_allowed`）与 MCP 暴露边界（`mcp_accessible`）
 * 唯一由 `core/policy.ts` 裁决投影。
 * - 文档侧 `resolveDocumentDomains`：`match_tags`（原文 source_tags ∪ 关联概念 tags，
 *   归一化比对）∪ `linked_doc_ids` ∪ `linked_dir_prefixes` ∪ `concept_ref`（关联概念
 *   所属域透传）多对多联合命中，逐域收集来源明细（`linked_doc / linked_dir /
 *   source_tag / concept_ref` + 可读 detail）；无任何命中 → 默认域兜底（列表投影口径）。
 *   `domain_hits[]` 只列真实命中域（默认域仅当有真实命中才出现；零命中为空数组——
 *   文档详情「所属知识域」节据此显「未归类」）。
 * 零 I/O、零状态、零缓存：调用侧（投影 enricher / 域 CRUD 同事务重算 / 扫描收尾 /
 * 文档详情实时组装）传入最新本体快照。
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

/** 归一化标签命中：`normalizeTerm` 统一空格/大小写/NFKC 后比对，返回首个命中的规则标签。 */
function findMatchingTag(matchTags: readonly string[], docTags: readonly string[]): string | null {
  if (matchTags.length === 0 || docTags.length === 0) {
    return null;
  }
  const normalizedDocTags = new Set(docTags.map(normalizeTerm));
  for (const tag of matchTags) {
    if (normalizedDocTags.has(normalizeTerm(tag))) {
      return tag;
    }
  }
  return null;
}

/** 单域命中条目：域 id + 全部来源明细（可读 detail 收进前端 Tooltip，契约 07 §三.9）。 */
export interface ResolvedDomainHit {
  readonly domain_id: string;
  readonly reasons: readonly DocumentDomainReason[];
}

export interface DocumentDomainResolution {
  /**
   * 命中知识域 id 集（保持 ontology.yaml 声明顺序；无命中回退 [默认域]——列表/落库投影口径）。
   */
  readonly resolved_domain_ids: readonly string[];
  /**
   * 真实命中域明细（零命中为 `[]`，默认域仅当有真实命中才出现）——文档详情
   * 「所属知识域」节投影口径，零授权字段。
   */
  readonly domain_hits: readonly ResolvedDomainHit[];
}

/** 概念引用命中源（concept_ref 通道）：关联概念名 + 所属域。 */
export interface LinkedConceptRef {
  readonly name: string;
  readonly domain_ids: readonly string[];
}

/** 来源短词固定优先级（前端 reasons[0] 渲染口径：手工挂载行显「挂载」+ 移出钮）。 */
const REASON_PRIORITY: Record<DocumentDomainReason["kind"], number> = {
  linked_doc: 0,
  linked_dir: 1,
  source_tag: 2,
  concept_ref: 3,
};

function sortReasonsByPriority(reasons: readonly DocumentDomainReason[]): DocumentDomainReason[] {
  return [...reasons].sort((a, b) => REASON_PRIORITY[a.kind] - REASON_PRIORITY[b.kind]);
}

/** 文档域解析入参：`docTags` 为 `extractSourceTags(content)` 结果，`conceptTags`
 * 为该文关联（active + valid）概念 tags 的并集、`linkedConcepts` 为该文关联概念的
 * (name, domain_ids)——均由调用侧现取，保证零缓存。 */
export function resolveDocumentDomains(input: {
  readonly document: Pick<SourceDocument, "id" | "relative_path">;
  readonly docTags: readonly string[];
  readonly conceptTags: readonly string[];
  readonly linkedConcepts?: readonly LinkedConceptRef[];
  readonly domains: readonly Domain[];
}): DocumentDomainResolution {
  const { document, domains } = input;
  const combinedTags = [...input.docTags, ...input.conceptTags];
  const hits = new Map<string, DocumentDomainReason[]>();
  const addReason = (domainId: string, reason: DocumentDomainReason): void => {
    const list = hits.get(domainId);
    if (list) {
      list.push(reason);
    } else {
      hits.set(domainId, [reason]);
    }
  };

  for (const domain of domains) {
    const matchedTag = findMatchingTag(domain.match_tags, combinedTags);
    if (matchedTag !== null) {
      addReason(domain.id, { kind: "source_tag", detail: `#${matchedTag}` });
    }
    if (domain.linked_doc_ids.includes(document.id)) {
      addReason(domain.id, { kind: "linked_doc", detail: "手工挂载本文档" });
    }
    for (const prefix of domain.linked_dir_prefixes) {
      if (matchesDomainDirPrefix(document.relative_path, prefix)) {
        const cleanPrefix = prefix.replace(/\/+$/, "");
        addReason(domain.id, { kind: "linked_dir", detail: `${cleanPrefix}/` });
      }
    }
  }

  // concept_ref 通道：关联概念所属域透传（默认域兜底概念同样如实带出默认域命中）。
  const conceptNameByDomain = new Map<string, string[]>();
  for (const concept of input.linkedConcepts ?? []) {
    for (const domainId of concept.domain_ids) {
      const names = conceptNameByDomain.get(domainId);
      if (names) {
        names.push(concept.name);
      } else {
        conceptNameByDomain.set(domainId, [concept.name]);
      }
    }
  }
  for (const [domainId, names] of conceptNameByDomain) {
    if (domains.some((domain) => domain.id === domainId)) {
      addReason(domainId, { kind: "concept_ref", detail: `概念《${names.join("》《")}》` });
    }
  }

  // 保持 ontology.yaml 声明顺序输出
  const hitIdsInOrder = domains.filter((domain) => hits.has(domain.id)).map((domain) => domain.id);

  if (hitIdsInOrder.length > 0) {
    return {
      resolved_domain_ids: hitIdsInOrder,
      domain_hits: hitIdsInOrder.map((domainId) => ({
        domain_id: domainId,
        // 固定来源短词优先级（契约 07 §1.2 线框口径）：linked_doc（挂载，前端唯一显移出钮）
        // → linked_dir → source_tag → concept_ref；同域多通道命中按此序稳定输出。
        reasons: sortReasonsByPriority(hits.get(domainId) ?? []),
      })),
    };
  }

  // 无任何命中 → 默认域兜底（仅落 resolved_domain_ids 列表口径；domain_hits 保持空——
  // 文档详情据空数组显「未归类」，默认域不充当安全防火墙也不虚报主题命中）
  return {
    resolved_domain_ids: [DEFAULT_DOMAIN_ID],
    domain_hits: [],
  };
}

/**
 * 概念详情逐域来源明细补齐辅助（v1.3 文档详情 concept_ref 通道数据源）：
 * 从 store 侧现取「证据指向本文的 active + valid 已确认概念」。纯过滤函数。
 */
export function listDocumentLinkedConcepts(
  concepts: Iterable<
    Pick<
      Concept,
      "name" | "domain_ids" | "evidence" | "lifecycle" | "format_status" | "certification"
    >
  >,
  documentId: string,
): LinkedConceptRef[] {
  const refs: LinkedConceptRef[] = [];
  for (const concept of concepts) {
    if (
      concept.lifecycle !== "active" ||
      concept.format_status !== "valid" ||
      concept.certification !== "certified"
    ) {
      continue;
    }
    if (concept.evidence.some((ev) => ev.document_id === documentId)) {
      refs.push({ name: concept.name, domain_ids: [...concept.domain_ids] });
    }
  }
  return refs;
}
