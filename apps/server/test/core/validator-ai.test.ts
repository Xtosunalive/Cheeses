import { CheesesError, type DecisionEntry } from "@cheeses/shared";
import { describe, expect, it } from "vitest";
import { sha256Hex } from "../../src/core/loader-truth.js";
import { buildRelationRejectionDecision } from "../../src/core/normalize.js";
import {
  LLM_SCHEMA_FORBIDDEN_FIELDS,
  assertCandidateRelationInContext,
  assertLlmSchemaForbiddenFields,
  verifyEvidenceByteLevel,
  verifyWikiDraftCas,
} from "../../src/core/validator-ai.js";

/**
 * VAL-08 AI 产出确定性硬门框架（契约 06 §三 / ADR-052，M9 接线）：
 * 字节级原文核验、上下文端点核验、ai_candidate 过滤、decisions 驳回过滤、
 * LLM Schema 权限字段禁入、Wiki CAS 双指纹。
 */

const RELATION_TYPE_DEFS = [
  { key: "BROADER", display_name: "属于", acyclic: true, ai_candidate: true },
  { key: "DEPENDS_ON", display_name: "依赖", acyclic: false, ai_candidate: true },
  { key: "LEGACY_LINK", display_name: "旧链", acyclic: false, ai_candidate: false },
];

const CONTEXT_NAMES = new Set(["apache kafka", "死信队列", "消费组"].map((n) => n));

function expectCheesesError(fn: () => void, status: number, rule?: string): CheesesError {
  let thrown: unknown = null;
  try {
    fn();
  } catch (err) {
    thrown = err;
  }
  expect(thrown).toBeInstanceOf(CheesesError);
  const error = thrown as CheesesError;
  expect(error.status).toBe(status);
  if (rule) {
    expect(error.details?.some((detail) => detail.rule === rule)).toBe(true);
  }
  return error;
}

describe("core/validator-ai (VAL-08 framework, contract 06 §三)", () => {
  it("verifyEvidenceByteLevel: accepts verbatim excerpt at the exact line and rejects hallucinated line numbers/excerpts", () => {
    const content = ["第一行：介绍 Kafka。", "", "第三行：消费组按分区并行消费。"].join("\n");

    verifyEvidenceByteLevel({
      content,
      locator: "L3",
      excerpt: "消费组按分区并行消费",
      documentLabel: "notes/kafka.md",
    });

    // 幻觉行号（超出文档行数）
    expectCheesesError(
      () => verifyEvidenceByteLevel({ content, locator: "L9", excerpt: "消费组" }),
      422,
      "VAL-08",
    );
    // 幻觉摘录（行内逐字不存在）
    expectCheesesError(
      () => verifyEvidenceByteLevel({ content, locator: "L3", excerpt: "消费组按 GPU 并行" }),
      422,
      "VAL-08",
    );
    // 非法 locator 格式
    expectCheesesError(
      () => verifyEvidenceByteLevel({ content, locator: "line 3", excerpt: "消费组" }),
      422,
      "VAL-08",
    );
    // 空摘录
    expectCheesesError(
      () => verifyEvidenceByteLevel({ content, locator: "L1", excerpt: "  " }),
      422,
      "VAL-08",
    );
  });

  it("candidate relation gate: unregistered type / ai_candidate=false / out-of-context endpoints / rejected fingerprint all 422", () => {
    const base = {
      sourceName: "Apache Kafka",
      targetName: "死信队列",
      contextNormalizedNames: CONTEXT_NAMES,
      relationTypeDefs: RELATION_TYPE_DEFS,
    };

    assertCandidateRelationInContext({ ...base, relationType: "DEPENDS_ON" });

    // 未注册类型
    expectCheesesError(
      () => assertCandidateRelationInContext({ ...base, relationType: "NOT_REGISTERED" }),
      422,
      "VAL-08",
    );
    // ai_candidate: false
    expectCheesesError(
      () => assertCandidateRelationInContext({ ...base, relationType: "LEGACY_LINK" }),
      422,
      "VAL-08",
    );
    // 上下文外端点（幻觉概念名）
    expectCheesesError(
      () =>
        assertCandidateRelationInContext({
          ...base,
          relationType: "DEPENDS_ON",
          targetName: "虚构概念",
        }),
      422,
      "VAL-08",
    );
    // 跨行归一化命中（大小写/空白/全角）
    assertCandidateRelationInContext({
      ...base,
      sourceName: "  ＡＰＡＣＨＥ   KAFKA ",
      relationType: "DEPENDS_ON",
    });
  });

  it("filters relations permanently rejected by decisions.yaml relation fingerprints", () => {
    const decisions: DecisionEntry[] = [
      buildRelationRejectionDecision(
        "Apache Kafka",
        "DEPENDS_ON",
        "死信队列",
        "2026-12-01T00:00:00.000Z",
      ),
    ];
    const base = {
      sourceName: "Apache Kafka",
      targetName: "死信队列",
      contextNormalizedNames: CONTEXT_NAMES,
      relationTypeDefs: RELATION_TYPE_DEFS,
      decisions,
    };
    expectCheesesError(
      () => assertCandidateRelationInContext({ ...base, relationType: "DEPENDS_ON" }),
      422,
      "VAL-08",
    );

    // 不同类型或不同端点组合不受影响
    assertCandidateRelationInContext({ ...base, relationType: "BROADER" });
    assertCandidateRelationInContext({
      ...base,
      relationType: "DEPENDS_ON",
      targetName: "消费组",
    });
  });

  it("LLM schemas containing domain_ids / ai_accessible (at any depth) are rejected", () => {
    const okSchema = {
      type: "object",
      properties: {
        concepts: {
          type: "array",
          items: {
            type: "object",
            properties: { name: { type: "string" }, summary: { type: "string" } },
          },
        },
      },
    };
    assertLlmSchemaForbiddenFields(okSchema);

    for (const field of LLM_SCHEMA_FORBIDDEN_FIELDS) {
      expectCheesesError(
        () =>
          assertLlmSchemaForbiddenFields({
            type: "object",
            properties: {
              name: { type: "string" },
              [field]: { type: "array" },
            },
          }),
        422,
        "VAL-08",
      );
    }
    // 嵌套层级同样拦截
    expectCheesesError(
      () =>
        assertLlmSchemaForbiddenFields({
          type: "object",
          properties: {
            outer: {
              type: "object",
              properties: { ai_accessible: { type: "boolean" } },
            },
          },
        }),
      422,
      "VAL-08",
    );
  });

  it("Wiki CAS double fingerprint: draft/content mismatch and stale base file both conflict with 409", () => {
    const draftSha = sha256Hex("草稿正文");
    const baseSha = sha256Hex("概念页磁盘字节");
    verifyWikiDraftCas({
      expectedDraftSha256: draftSha,
      actualDraftSha256: draftSha,
      expectedBaseFileSha256: baseSha,
      currentFileSha256: baseSha,
    });

    // 草稿内容被微调后指纹失配（提交侧未更新指纹）
    expectCheesesError(
      () =>
        verifyWikiDraftCas({
          expectedDraftSha256: draftSha,
          actualDraftSha256: sha256Hex("微调后的草稿正文"),
          expectedBaseFileSha256: baseSha,
          currentFileSha256: baseSha,
        }),
      409,
      "VAL-08",
    );
    // 概念页在草稿生成后被其他窗口修改（base_file_sha256 漂移）
    expectCheesesError(
      () =>
        verifyWikiDraftCas({
          expectedDraftSha256: draftSha,
          actualDraftSha256: draftSha,
          expectedBaseFileSha256: baseSha,
          currentFileSha256: sha256Hex("别人改过的磁盘字节"),
        }),
      409,
      "VAL-08",
    );
  });
});
