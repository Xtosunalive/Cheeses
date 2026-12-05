import {
  CheesesError,
  type DecisionEntry,
  type RelationTypeDef,
  isAiCandidateRelationType,
  normalizeTerm,
} from "@cheeses/shared";
import { isRejectedRelation } from "./normalize.js";

/**
 * VAL-08 AI 产出确定性硬门框架（契约 06 §三，ADR-052；M9 接线）：
 * - `evidence[]` 字节级核验（给定文档内容与 locator 行号、摘录逐字存在性）；
 * - 候选关系端点「在当次上下文中」核验 + `ai_candidate: true` 过滤 + decisions 驳回过滤；
 * - LLM Schema 禁含权限字段（`domain_ids / ai_accessible`）断言；
 * - Wiki CAS 双指纹（`draft_sha256` + `base_file_sha256`）校验。
 * 全部为确定性纯函数（零 I/O / 零 LLM 调用），幻觉与违规一律 422、CAS 失配 409。
 */

const LOCATOR_RE = /^L(\d+)$/;

/**
 * VAL-08：字节级核验 `evidence[]` —— 摘录必须逐字出现在「本次上下文文档」的
 * `locator`（`L<n>`）行内。幻觉行号或幻觉摘录一律 422。
 * 注：证据摘录按行捕获（loader 契约），此处按单行子串核验；跨行摘录由 M9 管线
 * 切块时按行拆分校验。
 */
export function verifyEvidenceByteLevel(input: {
  readonly content: string;
  readonly locator: string;
  readonly excerpt: string;
  readonly documentLabel?: string;
}): void {
  const match = LOCATOR_RE.exec(input.locator.trim());
  const excerpt = input.excerpt;
  const fail = (message: string, detail: string) => {
    throw new CheesesError(422, "VALIDATION_ERROR", message, {
      details: [
        {
          rule: "VAL-08",
          ...(input.documentLabel ? { file: input.documentLabel } : {}),
          field: "evidence",
          message: detail,
        },
      ],
      remediation: "AI 产出的证据必须逐字来自本次上下文文档；该候选将被拦截。",
    });
  };

  if (!match) {
    fail("证据行号定位格式非法。", `locator "${input.locator}" 不符合 L<数字> 格式`);
    return;
  }
  const lineNumber = Number(match[1]);
  const lines = input.content.split(/\r?\n/);
  const line = lines[lineNumber - 1];
  if (line === undefined) {
    fail("证据行号超出来源文档范围（幻觉行号拦截）。", `locator "${input.locator}" 不存在`);
    return;
  }
  if (excerpt.trim().length === 0) {
    fail("证据摘录不能为空。", "excerpt 为空");
    return;
  }
  if (!line.includes(excerpt)) {
    fail(
      "证据摘录未在来源文档对应行号逐字出现（幻觉摘录拦截）。",
      `excerpt 未出现在 ${input.locator}`,
    );
  }
}

export interface CandidateRelationCheckInput {
  readonly sourceName: string;
  readonly targetName: string;
  readonly relationType: string;
  /** 当次上下文中全部可用概念名（概念名 + 别名，归一化集合）。 */
  readonly contextNormalizedNames: ReadonlySet<string>;
  readonly relationTypeDefs: readonly RelationTypeDef[];
  readonly decisions?: readonly DecisionEntry[];
}

/**
 * VAL-08：候选关系硬门——关系类型必须已注册、`ai_candidate: true`、双端概念名
 * 必须在当次上下文内、且未被 `decisions.yaml` 关系指纹永久驳回。任一违规 422。
 */
export function assertCandidateRelationInContext(input: CandidateRelationCheckInput): void {
  const def = input.relationTypeDefs.find((candidate) => candidate.key === input.relationType);
  if (!def) {
    throw new CheesesError(
      422,
      "VALIDATION_ERROR",
      `候选关系类型「${input.relationType}」未在 ontology.yaml#relation_types 注册，已拦截。`,
      {
        details: [
          { rule: "VAL-08", field: "relation_type", message: `未注册类型 "${input.relationType}"` },
        ],
      },
    );
  }
  if (!isAiCandidateRelationType(input.relationType, input.relationTypeDefs)) {
    throw new CheesesError(
      422,
      "VALIDATION_ERROR",
      `关系类型「${input.relationType}」已关闭 AI 候选（ai_candidate: false），已拦截。`,
      {
        details: [
          {
            rule: "VAL-08",
            field: "relation_type",
            message: `类型 "${input.relationType}" 不允许 AI 提候选`,
          },
        ],
      },
    );
  }
  const sourceNorm = normalizeTerm(input.sourceName);
  const targetNorm = normalizeTerm(input.targetName);
  if (
    !input.contextNormalizedNames.has(sourceNorm) ||
    !input.contextNormalizedNames.has(targetNorm)
  ) {
    const missing = !input.contextNormalizedNames.has(sourceNorm)
      ? input.sourceName
      : input.targetName;
    throw new CheesesError(
      422,
      "VALIDATION_ERROR",
      `候选关系端点「${missing}」不在当次上下文内（上下文外端点拦截）。`,
      {
        details: [
          { rule: "VAL-08", field: "target_name", message: `端点 "${missing}" 不属于本次上下文` },
        ],
      },
    );
  }
  if (
    input.decisions &&
    isRejectedRelation(input.decisions, input.sourceName, input.relationType, input.targetName)
  ) {
    throw new CheesesError(
      422,
      "VALIDATION_ERROR",
      "该候选关系已被永久驳回（decisions.yaml 指纹命中），不再复活。",
      {
        details: [{ rule: "VAL-08", field: "relation_type", message: "命中关系驳回指纹" }],
      },
    );
  }
}

/** LLM Schema 禁含的权限/授权字段（v1.3 VAL-08：`domain_ids / ai_accessible / access_policy`）。 */
export const LLM_SCHEMA_FORBIDDEN_FIELDS = [
  "domain_ids",
  "ai_accessible",
  "access_policy",
] as const;

/**
 * VAL-08：断言 LLM 输出 Schema（JSON Schema 形态）不含任何权限字段
 * （`domain_ids / ai_accessible / access_policy`，递归检查 properties）。违规 422。
 */
export function assertLlmSchemaForbiddenFields(schema: unknown): void {
  const violations: string[] = [];
  const walk = (node: unknown, path: string): void => {
    if (typeof node !== "object" || node === null) {
      return;
    }
    const record = node as Record<string, unknown>;
    const properties = record.properties;
    if (typeof properties === "object" && properties !== null) {
      for (const [key, value] of Object.entries(properties as Record<string, unknown>)) {
        const childPath = path.length > 0 ? `${path}.${key}` : key;
        if ((LLM_SCHEMA_FORBIDDEN_FIELDS as readonly string[]).includes(key)) {
          violations.push(childPath);
        } else {
          walk(value, childPath);
        }
      }
    }
    if (typeof record.items === "object") {
      walk(record.items, path);
    }
  };
  walk(schema, "");
  if (violations.length > 0) {
    throw new CheesesError(
      422,
      "VALIDATION_ERROR",
      `LLM Schema 携带了禁止的权限字段（${violations.join(", ")}），已拦截。`,
      {
        details: [
          {
            rule: "VAL-08",
            field: "llm_schema",
            message: `禁含字段：${violations.join(", ")}`,
          },
        ],
        remediation: "权限与知识域字段严禁进入 LLM Schema（ADR-052）。",
      },
    );
  }
}

export interface WikiDraftCasInput {
  /** M9 管线在草稿生成时计算并入库的 draft_sha256。 */
  readonly expectedDraftSha256: string;
  /** 提交落盘时对提交内容重新计算的 draft_sha256（含用户微调）。 */
  readonly actualDraftSha256: string;
  /** 草稿生成时的概念页磁盘指纹。 */
  readonly expectedBaseFileSha256: string;
  /** 提交落盘时概念页的最新磁盘指纹。 */
  readonly currentFileSha256: string;
}

/**
 * VAL-08：Wiki 草稿落盘双指纹 CAS 校验（ADR-052）——草稿内容指纹与基准页面指纹
 * 任一失配即并发/漂移冲突，返回 409（防覆盖）。
 */
export function verifyWikiDraftCas(input: WikiDraftCasInput): void {
  if (input.expectedDraftSha256 !== input.actualDraftSha256) {
    throw new CheesesError(
      409,
      "CONFLICT_DISK_MODIFIED",
      "草稿内容已过期，请刷新后重新起草或应用。",
      {
        details: [
          {
            rule: "VAL-08",
            field: "draft_sha256",
            expected_sha256: input.expectedDraftSha256,
            actual_sha256: input.actualDraftSha256,
          },
        ],
      },
    );
  }
  if (input.expectedBaseFileSha256 !== input.currentFileSha256) {
    throw new CheesesError(
      409,
      "CONFLICT_DISK_MODIFIED",
      "概念页在草稿生成后被其他窗口修改，请先查看最新版本再应用草稿。",
      {
        details: [
          {
            rule: "VAL-08",
            field: "base_file_sha256",
            expected_sha256: input.expectedBaseFileSha256,
            actual_sha256: input.currentFileSha256,
          },
        ],
        remediation: "请重新加载概念页并重新生成草稿。",
      },
    );
  }
}
