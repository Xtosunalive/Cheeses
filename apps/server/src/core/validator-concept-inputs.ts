import {
  CheesesError,
  type Domain,
  type Evidence,
  MAX_CONCEPT_ALIASES,
  MAX_CONCEPT_ALIAS_LENGTH,
  MAX_CONCEPT_NAME_LENGTH,
  MAX_CONCEPT_TAGS,
  MAX_CONCEPT_TAG_LENGTH,
  normalizeTerm,
} from "@cheeses/shared";
import { isBlacklistedRelPath } from "./ignore-paths.js";
import { type ActorFilter, canActorSeeAuthor } from "./member-source-dirs.js";
import type { ReadModelStore } from "./read-model.js";

function hasControlChars(value: string): boolean {
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code <= 0x1f || code === 0x7f) return true;
  }
  return false;
}

/**
 * VAL-01 (hard gate): Concept name must be non-empty, within length limit, and free of path/control chars.
 */
export function validateConceptNameNotEmpty(candidateName: string): void {
  const trimmed = candidateName.trim();
  const normalizedCandidate = normalizeTerm(trimmed);
  if (!normalizedCandidate) {
    throw new CheesesError(422, "VALIDATION_ERROR", "概念名称不能为空。", {
      details: [{ rule: "VAL-01", field: "name", message: "概念名称不能为空" }],
    });
  }
  if (Array.from(trimmed).length > MAX_CONCEPT_NAME_LENGTH) {
    throw new CheesesError(
      422,
      "VALIDATION_ERROR",
      `概念名称不能超过 ${MAX_CONCEPT_NAME_LENGTH} 字。`,
      {
        details: [
          {
            rule: "VAL-01",
            field: "name",
            message: `概念名称不能超过 ${MAX_CONCEPT_NAME_LENGTH} 字`,
          },
        ],
      },
    );
  }
  if (
    trimmed === "." ||
    trimmed === ".." ||
    trimmed.includes("/") ||
    trimmed.includes("\\") ||
    hasControlChars(trimmed)
  ) {
    throw new CheesesError(
      422,
      "VALIDATION_ERROR",
      "概念名称不能包含路径分隔符（/、\\）、控制字符或 . / ..。",
      {
        details: [{ rule: "VAL-01", field: "name", message: "概念名称包含非法字符" }],
      },
    );
  }
}

/**
 * Validates tags and aliases count & per-item length limits (Sweep #11).
 */
export function validateConceptTagsAndAliases(
  tags?: readonly string[],
  aliases?: readonly string[],
): void {
  if (tags) {
    if (tags.length > MAX_CONCEPT_TAGS) {
      throw new CheesesError(422, "VALIDATION_ERROR", `标签数量不能超过 ${MAX_CONCEPT_TAGS} 个。`, {
        details: [{ field: "tags", message: `标签数量不能超过 ${MAX_CONCEPT_TAGS} 个` }],
      });
    }
    for (const tag of tags) {
      if (Array.from(tag.trim()).length > MAX_CONCEPT_TAG_LENGTH) {
        throw new CheesesError(
          422,
          "VALIDATION_ERROR",
          `单个标签不能超过 ${MAX_CONCEPT_TAG_LENGTH} 字。`,
          {
            details: [{ field: "tags", message: `单个标签不能超过 ${MAX_CONCEPT_TAG_LENGTH} 字` }],
          },
        );
      }
    }
  }
  if (aliases) {
    if (aliases.length > MAX_CONCEPT_ALIASES) {
      throw new CheesesError(
        422,
        "VALIDATION_ERROR",
        `别名数量不能超过 ${MAX_CONCEPT_ALIASES} 个。`,
        { details: [{ field: "aliases", message: `别名数量不能超过 ${MAX_CONCEPT_ALIASES} 个` }] },
      );
    }
    for (const alias of aliases) {
      if (Array.from(alias.trim()).length > MAX_CONCEPT_ALIAS_LENGTH) {
        throw new CheesesError(
          422,
          "VALIDATION_ERROR",
          `单个别名不能超过 ${MAX_CONCEPT_ALIAS_LENGTH} 字。`,
          {
            details: [
              { field: "aliases", message: `单个别名不能超过 ${MAX_CONCEPT_ALIAS_LENGTH} 字` },
            ],
          },
        );
      }
    }
  }
}

/**
 * Validates that all referenced domain_ids exist in ontology.yaml (Sweep #11).
 */
export function validateDomainIdsExist(
  domainIds: readonly string[],
  domains: readonly Domain[],
): void {
  const validSet = new Set(domains.map((d) => d.id));
  const missing = domainIds.filter((id) => !validSet.has(id));
  if (missing.length > 0) {
    throw new CheesesError(
      422,
      "VALIDATION_ERROR",
      `包含不存在的知识域 ID：${missing.join("、")}。`,
      { details: [{ field: "domain_ids", message: "存在无效的知识域 ID" }] },
    );
  }
}

/**
 * Validates evidence entries against registered documents, ignore_paths blacklist, and actor visibility (Sweep #5),
 * returning sanitized copies with server-derived `relative_path` and authoritative `content_hash`.
 */
export function validateAndSanitizeEvidence(
  store: ReadModelStore,
  items: readonly Evidence[],
  actor?: ActorFilter,
): Evidence[] {
  const ignorePaths = store.getOntology().ignore_paths ?? [];
  return items.map((ev) => {
    const runtimeDoc = store.getDocumentById(ev.document_id);
    if (!runtimeDoc) {
      throw new CheesesError(422, "VALIDATION_ERROR", "引用的来源文档不存在。", {
        details: [{ field: "evidence", message: `未找到来源文档 ${ev.document_id}` }],
      });
    }
    if (
      runtimeDoc.document.excluded_by_blacklist ||
      isBlacklistedRelPath(runtimeDoc.document.relative_path, ignorePaths)
    ) {
      throw new CheesesError(403, "ROLE_FORBIDDEN", "排除目录中的文档不可作为概念来源引用。");
    }
    if (!canActorSeeAuthor(actor, runtimeDoc.document.author_user_id)) {
      throw new CheesesError(403, "ROLE_FORBIDDEN", "无权引用他人私有文档作为来源证据。");
    }
    if (runtimeDoc.content_markdown) {
      const normalizeWs = (s: string) => s.replace(/\r\n/g, "\n").replace(/\s+/g, " ").trim();
      const docNorm = normalizeWs(runtimeDoc.content_markdown);
      const excerptNorm = normalizeWs(ev.excerpt);
      if (excerptNorm && !docNorm.includes(excerptNorm)) {
        throw new CheesesError(
          422,
          "VALIDATION_ERROR",
          "来源摘录与目标文档内容不匹配，请引用原文真实片段。",
          { details: [{ field: "evidence.excerpt", message: "摘录文本未在来源文档中找到" }] },
        );
      }
    }
    return {
      ...ev,
      relative_path: runtimeDoc.document.relative_path,
      content_hash: runtimeDoc.document.content_hash,
    };
  });
}

export function validateConceptCreateInput(
  store: ReadModelStore,
  input: {
    readonly name: string;
    readonly tags?: readonly string[];
    readonly aliases?: readonly string[];
    readonly domain_ids?: readonly string[];
    readonly evidence?: readonly Evidence[];
  },
  actor?: ActorFilter,
): void {
  validateConceptNameNotEmpty(input.name);
  validateConceptTagsAndAliases(input.tags, input.aliases);
  if (input.domain_ids?.length) {
    validateDomainIdsExist(input.domain_ids, store.getOntology().domains);
  }
  if (input.evidence?.length) {
    validateAndSanitizeEvidence(store, input.evidence, actor);
  }
}

export function validateConceptUpdateInput(
  store: ReadModelStore,
  input: {
    readonly name?: string;
    readonly tags?: readonly string[];
    readonly aliases?: readonly string[];
    readonly domain_ids?: readonly string[];
    readonly append_evidence?: Evidence;
  },
  actor?: ActorFilter,
  existingConceptName?: string,
): void {
  if (input.name !== undefined) {
    const trimmed = input.name.trim();
    if (!trimmed) {
      throw new CheesesError(422, "VALIDATION_ERROR", "概念名称不能为空。", {
        details: [{ rule: "VAL-01", field: "name", message: "概念名称不能为空" }],
      });
    }
    if (existingConceptName === undefined || trimmed !== existingConceptName) {
      validateConceptNameNotEmpty(input.name);
    }
  }
  validateConceptTagsAndAliases(input.tags, input.aliases);
  if (input.domain_ids?.length) {
    validateDomainIdsExist(input.domain_ids, store.getOntology().domains);
  }
  if (input.append_evidence) {
    validateAndSanitizeEvidence(store, [input.append_evidence], actor);
  }
}
