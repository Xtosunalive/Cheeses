import {
  CheesesError,
  type Concept,
  type ConceptProperties,
  type DuplicateConceptNotice,
  type DuplicateWarning,
  type Evidence,
  type EvidenceRef,
  MAX_KEY_POINTS,
  MAX_SUMMARY_LENGTH,
  MIN_KEY_POINTS,
  RESERVED_CONCEPT_KEY_SET,
  SPEC_VERSION,
  normalizeTerm,
} from "@cheeses/shared";

/**
 * VAL-06 目录黑名单校验面（M5，契约 06 §三）：纯校验函数实现在 `ignore-paths.ts`
 * （零 I/O），此处并入 validator 统一校验面供后续 domains 调用；写盘仍必须走 Command。
 * （VAL-02 在 `validator-relations.ts`、VAL-07 在 `validator-domain.ts`、VAL-08 在
 * `validator-ai.ts`、VAL-13 在 `validator-concept-types.ts`：1.0 起按域拆分模块，
 * domains 直接按文件引用。）
 */
export {
  isBlacklistedRelPath,
  matchesIgnorePath,
  normalizeIgnorePathPrefix,
  validateIgnorePathEntry,
} from "./ignore-paths.js";

export { validateConceptTypeDefs, validateConceptTypeKey } from "./validator-concept-types.js";

export { validateAliasGlossaryDefs } from "./validator-alias-glossary.js";

/**
 * Validates `spec_version === "1.0"`.
 */
export function validateSpecVersion(version: unknown, file?: string): void {
  if (version !== SPEC_VERSION) {
    throw new CheesesError(
      422,
      "UNSUPPORTED_SPEC_VERSION",
      `不支持的规范版本 "${String(version)}"（仅支持 "${SPEC_VERSION}"）。`,
      {
        details: [
          {
            ...(file ? { file } : {}),
            field: "spec_version",
            message: `spec_version 必须为 "${SPEC_VERSION}"`,
          },
        ],
      },
    );
  }
}

export { validateConceptNameNotEmpty } from "./validator-concept-inputs.js";

/**
 * VAL-01 (M6 soft warning, ADR-038): Duplicate concept names and same-domain alias
 * collisions are NO LONGER hard-blocked with 422. Instead, returns a structured soft
 * warning listing existing active certified concepts so callers can surface disambiguation
 * hints while allowing homonymous concepts (e.g. `token` 词元 vs 令牌) to coexist cleanly.
 */
export function findDuplicateConceptMatches(input: {
  readonly name: string;
  readonly aliases?: readonly string[];
  readonly domainIds: readonly string[];
  readonly existingConcepts: Iterable<Concept>;
  readonly excludeConceptId?: string;
}): DuplicateWarning | undefined {
  const normalizedName = normalizeTerm(input.name);
  if (!normalizedName) {
    return undefined;
  }

  const candidateAliasNorms = new Set(
    (input.aliases ?? []).map((alias) => normalizeTerm(alias)).filter((norm) => norm.length > 0),
  );
  const targetDomains = new Set(input.domainIds);
  const matches: DuplicateConceptNotice[] = [];

  for (const existing of input.existingConcepts) {
    if (input.excludeConceptId && existing.id === input.excludeConceptId) {
      continue;
    }
    if (
      existing.certification !== "certified" ||
      existing.format_status !== "valid" ||
      existing.lifecycle !== "active"
    ) {
      continue;
    }

    const existingNameNorm = normalizeTerm(existing.name);
    if (existingNameNorm === normalizedName) {
      // v2.0 M18（R18 / 剧本 21 ②）：certified 撞名消歧锚点（owner 恒 null，created_by 为确认人）
      matches.push({
        id: existing.id,
        name: existing.name,
        summary: existing.summary,
        match_type: "name",
        owner_user_id: null,
        created_by_user_id: existing.created_by_user_id ?? null,
      });
      continue;
    }

    const sharesDomain = existing.domain_ids.some((did) => targetDomains.has(did));
    if (!sharesDomain) {
      continue;
    }

    const existingAliasNorms = existing.aliases
      .map((alias) => normalizeTerm(alias))
      .filter((norm) => norm.length > 0);
    const aliasCollision =
      existingAliasNorms.includes(normalizedName) ||
      candidateAliasNorms.has(existingNameNorm) ||
      existingAliasNorms.some((norm) => candidateAliasNorms.has(norm));

    if (aliasCollision) {
      // v2.0 M18（R18 / 剧本 21 ②）：别名撞车同款消歧锚点
      matches.push({
        id: existing.id,
        name: existing.name,
        summary: existing.summary,
        match_type: "alias",
        owner_user_id: null,
        created_by_user_id: existing.created_by_user_id ?? null,
      });
    }
  }

  if (matches.length === 0) {
    return undefined;
  }

  matches.sort((a, b) => {
    if (a.match_type !== b.match_type) {
      return a.match_type === "name" ? -1 : 1;
    }
    return a.name.localeCompare(b.name);
  });

  return { existing_concepts: matches };
}

/**
 * VAL-03 (Concept): `summary` (1..140 chars) and `key_points` (1..5 non-empty items) are required
 * when confirming or saving a certified concept. Pending confirmation also requires evidence.
 */
export function validateConceptKnowledgeGranularity(input: {
  readonly summary: string;
  readonly key_points: readonly string[];
  readonly requireEvidence?: boolean;
  readonly evidence?: readonly Evidence[];
}): void {
  const trimmedSummary = input.summary.trim();
  if (trimmedSummary.length === 0) {
    throw new CheesesError(
      422,
      "VALIDATION_ERROR",
      "确认或保存概念时，一句话简介（summary）必填。",
      {
        details: [{ rule: "VAL-03", field: "summary", message: "summary 不能为空" }],
        remediation: "请填写不超过 140 字的一句话简介。",
      },
    );
  }
  if (Array.from(trimmedSummary).length > MAX_SUMMARY_LENGTH) {
    throw new CheesesError(
      422,
      "VALIDATION_ERROR",
      `一句话简介不能超过 ${MAX_SUMMARY_LENGTH} 字。`,
      {
        details: [
          {
            rule: "VAL-03",
            field: "summary",
            message: `当前长度 ${Array.from(trimmedSummary).length} 超过上限 ${MAX_SUMMARY_LENGTH}`,
          },
        ],
      },
    );
  }

  const validPoints = input.key_points.map((p) => p.trim()).filter((p) => p.length > 0);
  if (validPoints.length < MIN_KEY_POINTS || validPoints.length !== input.key_points.length) {
    throw new CheesesError(
      422,
      "VALIDATION_ERROR",
      `确认或保存概念时，至少需要填写 ${MIN_KEY_POINTS} 条非空要点（## 要点）。`,
      {
        details: [
          {
            rule: "VAL-03",
            field: "key_points",
            message: "key_points 至少包含 1 条非空内容",
          },
        ],
        remediation: "请补充至少 1 条核心要点后保存。",
      },
    );
  }
  if (validPoints.length > MAX_KEY_POINTS) {
    throw new CheesesError(422, "VALIDATION_ERROR", `要点数量不能超过 ${MAX_KEY_POINTS} 条。`, {
      details: [
        {
          rule: "VAL-03",
          field: "key_points",
          message: `key_points 最多允许 ${MAX_KEY_POINTS} 条`,
        },
      ],
    });
  }

  if (input.requireEvidence && (!input.evidence || input.evidence.length === 0)) {
    throw new CheesesError(
      422,
      "VALIDATION_ERROR",
      "双链待确认候选必须携带至少 1 条来源证据（evidence[]）。",
      {
        details: [
          {
            rule: "VAL-03",
            field: "evidence",
            message: "待确认候选缺少来源证据",
          },
        ],
      },
    );
  }
}

/** 构造单条来源证据的稳定标识键（document_id + locator + excerpt）。 */
export function evidenceIdentityKey(ev: {
  readonly document_id: string;
  readonly locator: string;
  readonly excerpt: string;
}): string {
  return JSON.stringify([ev.document_id, ev.locator, ev.excerpt]);
}

/** 直写和审批都只允许移除唯一可识别的历史摘录，合并时还要核对基线。 */
export function validateEvidenceRemoval(
  current: readonly Evidence[],
  targets: readonly EvidenceRef[] | undefined,
  base: readonly Evidence[] = current,
): void {
  for (const target of targets ?? []) {
    const key = evidenceIdentityKey(target);
    const matches = (ev: Evidence) => evidenceIdentityKey(ev) === key;
    const live = current.filter(matches);
    const original = base === current ? live : base.filter(matches);
    if (
      live.length !== 1 ||
      original.length !== 1 ||
      live[0]?.content_hash !== original[0]?.content_hash
    ) {
      if (base !== current)
        throw new CheesesError(409, "CONFLICT_DISK_MODIFIED", "所选出处已变化，请刷新后重新核对。");
      throw new CheesesError(422, "VALIDATION_ERROR", "无法唯一确定所选出处，请核对后再移除。");
    }
  }
}

/**
 * AC-R4-06：待确认概念转正时校验并解析保留的来源证据。
 * - 未传 `selected` 时沿用全部 `pendingEvidence`（向下兼容）；
 * - 传入 `selected` 时必须为 `pendingEvidence` 的真实子集并回取权威条目，杜绝伪造出处。
 */
export function resolveConfirmedEvidence(
  pendingEvidence: readonly Evidence[],
  selected?: readonly Evidence[],
): Evidence[] {
  if (!selected) {
    return [...pendingEvidence];
  }
  const byKey = new Map<string, Evidence>();
  for (const ev of pendingEvidence) {
    byKey.set(evidenceIdentityKey(ev), ev);
  }
  const resolved: Evidence[] = [];
  const seen = new Set<string>();
  for (const item of selected) {
    const key = evidenceIdentityKey(item);
    const canonical = byKey.get(key);
    if (!canonical) {
      throw new CheesesError(
        422,
        "VALIDATION_ERROR",
        "所选来源证据不在原待确认候选清单内，已拦截以防伪造出处。",
        {
          details: [
            { rule: "VAL-03", field: "evidence", message: "evidence 必须为原待确认候选的子集" },
          ],
        },
      );
    }
    if (!seen.has(key)) {
      seen.add(key);
      resolved.push(canonical);
    }
  }
  return resolved;
}

/**
 * VAL-03 (Relation): `rationale` is mandatory for every explicit relation.
 */
export function validateRelationRationale(rationale: string): void {
  if (rationale.trim().length === 0) {
    throw new CheesesError(422, "VALIDATION_ERROR", "新建关系时成立依据（rationale）必填。", {
      details: [{ rule: "VAL-03", field: "rationale", message: "rationale 不能为空" }],
      remediation: "请简述两个概念之间存在该关系的理由。",
    });
  }
}

/**
 * VAL-05: Free property keys must be non-empty, unique (after trimming),
 * must not hijack system reserved keys, and values must be scalars.
 */
export function validateProperties(properties: ConceptProperties, file?: string): void {
  const seenKeys = new Set<string>();
  for (const [rawKey, value] of Object.entries(properties)) {
    const trimmedKey = rawKey.trim();
    if (trimmedKey.length === 0) {
      throw new CheesesError(422, "VALIDATION_ERROR", "自由属性键名不能为空。", {
        details: [
          {
            rule: "VAL-05",
            ...(file ? { file } : {}),
            field: "properties",
            message: "属性键名不能为空白字符串",
          },
        ],
      });
    }

    const lowered = trimmedKey.toLowerCase();
    if (RESERVED_CONCEPT_KEY_SET.has(lowered)) {
      throw new CheesesError(
        422,
        "VALIDATION_ERROR",
        `自由属性键名 "${trimmedKey}" 劫持了系统保留键，已拦截。`,
        {
          details: [
            {
              rule: "VAL-05",
              ...(file ? { file } : {}),
              field: `properties.${trimmedKey}`,
              message: `"${trimmedKey}" 为系统保留字段，禁止用作自由属性`,
            },
          ],
          remediation: "请更换为非保留的自定义属性名称。",
        },
      );
    }

    if (seenKeys.has(lowered)) {
      throw new CheesesError(422, "VALIDATION_ERROR", `自由属性存在重复键 "${trimmedKey}"。`, {
        details: [
          {
            rule: "VAL-05",
            ...(file ? { file } : {}),
            field: `properties.${trimmedKey}`,
            message: `属性键 "${trimmedKey}" 重复`,
          },
        ],
      });
    }
    seenKeys.add(lowered);

    if (typeof value !== "string" && typeof value !== "number" && typeof value !== "boolean") {
      throw new CheesesError(
        422,
        "VALIDATION_ERROR",
        `自由属性 "${trimmedKey}" 的值必须为标量（字符串、数字或布尔值）。`,
        {
          details: [
            {
              rule: "VAL-05",
              ...(file ? { file } : {}),
              field: `properties.${trimmedKey}`,
              message: "属性值不支持嵌套对象或数组",
            },
          ],
        },
      );
    }
  }
}
