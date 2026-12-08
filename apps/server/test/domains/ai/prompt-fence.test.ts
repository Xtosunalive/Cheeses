import { describe, expect, it } from "vitest";
import {
  DISCOVERY_SYSTEM_PROMPT,
  LLM_SCHEMA_FIELD_KEYS,
  LlmClusterCandidateSchema,
  type LlmConceptCandidate,
  LlmConceptCandidateSchema,
  LlmDiscoveryOutputSchema,
  type LlmRelationCandidate,
  LlmRelationCandidateSchema,
} from "../../../src/domains/ai/prompt-fence.js";

/**
 * M18 / ADR-093 / AC-R18-02 Schema 键序与提示词单源守卫：
 * - 候选 Schema 末字段一律为**有界短字符串收尾**（summary / rationale，语义不变仅调序，
 *   长度上限 400）——截断时最先被切的是收尾短说明，主体结构尽量存活；
 * - 提示词字段清单由 `Object.keys(schema.shape)` 单源生成（LLM_SCHEMA_FIELD_KEYS 与
 *   DISCOVERY_SYSTEM_PROMPT 同源），杜绝手抄漂移；evidence 软上限 ≤3 写入提示词。
 */

describe("LLM 候选 Schema 键序守卫（ADR-093）", () => {
  it("concepts/relations/clusters 末字段为有界短字符串收尾（summary/rationale ≤400）", () => {
    const conceptKeys = Object.keys(LlmConceptCandidateSchema.shape);
    expect(conceptKeys.at(-1)).toBe("summary");
    const relationKeys = Object.keys(LlmRelationCandidateSchema.shape);
    expect(relationKeys.at(-1)).toBe("rationale");
    const clusterKeys = Object.keys(LlmClusterCandidateSchema.shape);
    expect(clusterKeys.at(-1)).toBe("rationale");

    // 语义不变仅调序：解析行为与字段集不变
    const concept = LlmConceptCandidateSchema.parse({
      name: "JWT",
      summary: "令牌机制。",
      key_points: ["要点一"],
      properties: {},
      evidence: [{ locator: "L1", excerpt: "原文行" }],
    }) as LlmConceptCandidate;
    expect(concept.summary).toBe("令牌机制。");
    const relation = LlmRelationCandidateSchema.parse({
      source_name: "JWT",
      target_name: "签名密钥",
      relation_type: "DEPENDS_ON",
      rationale: "依赖关系。",
      evidence: [{ locator: "L1", excerpt: "原文行" }],
    });
    expect(relation.rationale).toBe("依赖关系。");

    // 有界：收尾字段超上限即非法（防无界长文收尾）
    const longText = "长".repeat(401);
    expect(
      LlmConceptCandidateSchema.safeParse({
        name: "JWT",
        summary: longText,
        key_points: ["要点一"],
        evidence: [{ locator: "L1", excerpt: "原文行" }],
      }).success,
    ).toBe(false);
    expect(
      LlmRelationCandidateSchema.safeParse({
        source_name: "A",
        target_name: "B",
        relation_type: "DEPENDS_ON",
        rationale: longText,
        evidence: [{ locator: "L1", excerpt: "原文行" }],
      }).success,
    ).toBe(false);

    // 空白 summary 必须被拦截（防 trim 后落空简介）
    expect(
      LlmConceptCandidateSchema.safeParse({
        name: "JWT",
        summary: "   ",
        key_points: ["要点一"],
        evidence: [{ locator: "L1", excerpt: "原文行" }],
      }).success,
    ).toBe(false);

    // evidence 无硬上限（软上限 ≤3 落库截前 3，防止整批误杀）
    const manyEvidence = Array.from({ length: 5 }, (_, i) => ({
      locator: `L${i + 1}`,
      excerpt: "原文行",
    }));
    expect(
      LlmConceptCandidateSchema.safeParse({
        name: "JWT",
        summary: "简介",
        key_points: ["要点一"],
        evidence: manyEvidence,
      }).success,
    ).toBe(true);
  });

  it("LLM_SCHEMA_FIELD_KEYS 与候选 Schema shape 同源，DISCOVERY_SYSTEM_PROMPT 由其生成", () => {
    expect(LLM_SCHEMA_FIELD_KEYS.concepts).toEqual(Object.keys(LlmConceptCandidateSchema.shape));
    expect(LLM_SCHEMA_FIELD_KEYS.relations).toEqual(Object.keys(LlmRelationCandidateSchema.shape));
    expect(LLM_SCHEMA_FIELD_KEYS.clusters).toEqual(Object.keys(LlmClusterCandidateSchema.shape));
    for (const key of LLM_SCHEMA_FIELD_KEYS.concepts) {
      expect(DISCOVERY_SYSTEM_PROMPT).toContain(key);
    }
    for (const key of LLM_SCHEMA_FIELD_KEYS.relations) {
      expect(DISCOVERY_SYSTEM_PROMPT).toContain(key);
    }
    for (const key of LLM_SCHEMA_FIELD_KEYS.clusters) {
      expect(DISCOVERY_SYSTEM_PROMPT).toContain(key);
    }
    expect(DISCOVERY_SYSTEM_PROMPT).toContain("最强的 1-3 条证据");
    expect(DISCOVERY_SYSTEM_PROMPT).toContain("[[概念名]]");
    // 整体输出 Schema 三段均可为空数组（json_object 形态不变）
    expect(LlmDiscoveryOutputSchema.safeParse({}).success).toBe(true);
  });
});
