import {
  CheesesError,
  type Concept,
  DEFAULT_DOMAIN_ID,
  type Domain,
  EXCLUDED_SOURCE_TOP_DIRS,
  type RelationTypeDef,
  detectUnsafeRelPathReason,
  isAcyclicRelationType,
  normalizePosixRelPath,
  normalizeTerm,
} from "@cheeses/shared";

/**
 * VAL-07 生长型逻辑知识域校验（契约 06 §三，ADR-049）：纯校验/纯变换函数（零 I/O），
 * 供 domains/ontology 的知识域 CRUD 写路径在 Command 5 道关卡内调用。
 * 违规一律 422（删默认域另返 409 DEFAULT_DOMAIN_LOCKED）。
 */

const EXCLUDED_TOP_DIR_SET = new Set<string>(EXCLUDED_SOURCE_TOP_DIRS.map((d) => d.toLowerCase()));

/** VAL-07：默认知识域不可删除（409）。 */
export function assertDefaultDomainNotDeleted(domainId: string): void {
  if (domainId === DEFAULT_DOMAIN_ID) {
    throw new CheesesError(
      409,
      "DEFAULT_DOMAIN_LOCKED",
      "默认知识域不可删除，仅可编辑其名称与简介。",
      {
        details: [
          {
            rule: "VAL-07",
            field: "domain_id",
            message: `知识域 "${domainId}" 为系统默认域`,
          },
        ],
        remediation: "如需整理，请编辑默认域内容或删除其他自定义知识域。",
      },
    );
  }
}

/** VAL-01/VAL-07：知识域名称非空。 */
function validateDomainName(name: string): void {
  if (normalizeTerm(name).length === 0) {
    throw new CheesesError(422, "VALIDATION_ERROR", "知识域名称不能为空。", {
      details: [{ rule: "VAL-07", field: "name", message: "name 不能为空" }],
    });
  }
}

/** VAL-01/VAL-07：知识域名称全局唯一（归一化比较，排除自身）。 */
export function validateDomainNameUniqueness(
  name: string,
  domains: readonly Domain[],
  excludeDomainId?: string,
): void {
  const normalized = normalizeTerm(name);
  const conflict = domains.find(
    (domain) => domain.id !== excludeDomainId && normalizeTerm(domain.name) === normalized,
  );
  if (conflict) {
    throw new CheesesError(422, "VALIDATION_ERROR", `知识域名称「${name}」已存在，请更换。`, {
      details: [
        {
          rule: "VAL-07",
          field: "name",
          message: `与知识域 "${conflict.name}" (${conflict.id}) 重名`,
        },
      ],
      remediation: "知识域名称必须全局唯一，请调整后重试。",
    });
  }
}

/** VAL-07：`match_tags` 必须为非空元素且去重（归一化判重）。 */
export function validateMatchTags(matchTags: readonly string[]): void {
  const seen = new Set<string>();
  for (const raw of matchTags) {
    const tag = raw.trim();
    if (tag.length === 0) {
      throw new CheesesError(422, "VALIDATION_ERROR", "知识域关联标签不能为空字符串。", {
        details: [{ rule: "VAL-07", field: "match_tags", message: "存在空白标签" }],
        remediation: "请移除空白标签后保存。",
      });
    }
    const normalized = normalizeTerm(tag);
    if (seen.has(normalized)) {
      throw new CheesesError(422, "VALIDATION_ERROR", `知识域关联标签「${tag}」重复。`, {
        details: [{ rule: "VAL-07", field: "match_tags", message: `标签 "${tag}" 重复` }],
        remediation: "同一知识域内标签必须去重。",
      });
    }
    seen.add(normalized);
  }
}

/** VAL-07：`linked_dir_prefixes` 禁 `..` 穿越 / 绝对路径 / 系统硬排除目录 / 隐藏目录段。 */
export function validateLinkedDirPrefixes(prefixes: readonly string[]): void {
  for (const raw of prefixes) {
    const prefix = normalizePosixRelPath(raw);
    if (prefix.length === 0) {
      throw new CheesesError(422, "VALIDATION_ERROR", "知识域关联目录前缀不能为空。", {
        details: [{ rule: "VAL-07", field: "linked_dir_prefixes", message: "存在空前缀" }],
      });
    }
    if (
      prefix.startsWith("/") ||
      /^[A-Za-z]:/.test(raw.trim()) ||
      raw.trim().startsWith("\\\\") ||
      prefix.includes("\0")
    ) {
      throw new CheesesError(
        422,
        "VALIDATION_ERROR",
        `知识域关联目录前缀「${raw}」禁止使用绝对路径，请使用库内相对目录。`,
        {
          details: [{ rule: "VAL-07", field: "linked_dir_prefixes", message: `非法前缀 "${raw}"` }],
        },
      );
    }
    const unsafeReason = detectUnsafeRelPathReason(raw);
    const segments = prefix.split("/");
    for (const segment of segments) {
      if (segment === "..") {
        throw new CheesesError(
          422,
          "VALIDATION_ERROR",
          `知识域关联目录前缀「${raw}」禁止包含 ".." 目录穿越。`,
          {
            details: [
              { rule: "VAL-07", field: "linked_dir_prefixes", message: `非法前缀 "${raw}"` },
            ],
            remediation: "请填写知识库内的普通相对目录。",
          },
        );
      }
      if (segment === "." || segment.startsWith(".")) {
        throw new CheesesError(
          422,
          "VALIDATION_ERROR",
          `知识域关联目录前缀「${raw}」包含隐藏目录段「${segment}」，已拦截。`,
          {
            details: [
              { rule: "VAL-07", field: "linked_dir_prefixes", message: `非法前缀 "${raw}"` },
            ],
          },
        );
      }
      if (EXCLUDED_TOP_DIR_SET.has(segment.toLowerCase())) {
        throw new CheesesError(
          422,
          "VALIDATION_ERROR",
          `知识域关联目录前缀「${raw}」覆盖系统硬排除目录（concepts/ontology/.git/.obsidian/.cheeses），已拦截。`,
          {
            details: [
              { rule: "VAL-07", field: "linked_dir_prefixes", message: `非法前缀 "${raw}"` },
            ],
          },
        );
      }
    }
    if (unsafeReason !== null) {
      throw new CheesesError(
        422,
        "VALIDATION_ERROR",
        `知识域关联目录前缀「${raw}」非法（${unsafeReason}），已拦截。`,
        {
          details: [{ rule: "VAL-07", field: "linked_dir_prefixes", message: unsafeReason }],
        },
      );
    }
  }
}

export interface DomainWriteCandidate {
  readonly id: string;
  readonly name: string;
  readonly match_tags: readonly string[];
  readonly linked_dir_prefixes: readonly string[];
}

/** VAL-07 组合门：名称非空 + 全局唯一 + 标签去重非空 + 目录前缀安全。 */
export function validateDomainWrite(
  candidate: DomainWriteCandidate,
  domains: readonly Domain[],
): void {
  validateDomainName(candidate.name);
  validateDomainNameUniqueness(candidate.name, domains, candidate.id);
  validateMatchTags(candidate.match_tags);
  validateLinkedDirPrefixes(candidate.linked_dir_prefixes);
}

/**
 * VAL-07：删除自定义域后，把因此无域的概念自动回挂默认域（多对多语义下仅当
 * 该概念的全部 domain_ids 均为被删域时才回挂；否则仅移除被删域）。纯函数返回
 * 需要更新的概念清单（id + 新 domain_ids），落盘归 Command。
 */
export function reassignOrphanConceptDomains(
  concepts: Iterable<Concept>,
  removedDomainId: string,
  defaultDomainId: string = DEFAULT_DOMAIN_ID,
): Array<{ id: string; domain_ids: string[] }> {
  const updates: Array<{ id: string; domain_ids: string[] }> = [];
  for (const concept of concepts) {
    if (!concept.domain_ids.includes(removedDomainId)) {
      continue;
    }
    const remaining = concept.domain_ids.filter((id) => id !== removedDomainId);
    const nextDomainIds = remaining.length > 0 ? remaining : [defaultDomainId];
    updates.push({ id: concept.id, domain_ids: nextDomainIds });
  }
  return updates;
}

/**
 * VAL-07：`relation_types` 写路径校验——必须保留 `BROADER`；key 全局唯一且符合
 * `[A-Z][A-Z0-9_]{1,31}`；返回 `BROADER.acyclic` 强制为 true 的规范化定义集。
 */
export function normalizeRelationTypeDefs(defs: readonly RelationTypeDef[]): RelationTypeDef[] {
  const seenKeys = new Set<string>();
  let hasBroader = false;
  for (const def of defs) {
    if (!/^[A-Z][A-Z0-9_]{1,31}$/.test(def.key)) {
      throw new CheesesError(
        422,
        "VALIDATION_ERROR",
        `关系类型 key「${def.key}」不合法：必须为大写字母开头、仅含大写字母/数字/下划线（2-32 位）。`,
        {
          details: [{ rule: "VAL-07", field: "relation_types", message: `非法 key "${def.key}"` }],
        },
      );
    }
    if (seenKeys.has(def.key)) {
      throw new CheesesError(422, "VALIDATION_ERROR", `关系类型 key「${def.key}」重复。`, {
        details: [{ rule: "VAL-07", field: "relation_types", message: `key "${def.key}" 重复` }],
      });
    }
    seenKeys.add(def.key);
    if (def.key === "BROADER") {
      hasBroader = true;
    }
  }
  if (!hasBroader) {
    throw new CheesesError(
      422,
      "VALIDATION_ERROR",
      "relation_types 必须保留 BROADER（层级关系基准类型，且 acyclic 恒为 true）。",
      {
        details: [{ rule: "VAL-07", field: "relation_types", message: "缺少必留的 BROADER 类型" }],
        remediation: "请在 relation_types 中保留 BROADER 定义。",
      },
    );
  }
  return defs.map((def) => ({
    ...def,
    acyclic: isAcyclicRelationType(def.key, defs),
    ai_candidate: def.ai_candidate,
  }));
}
