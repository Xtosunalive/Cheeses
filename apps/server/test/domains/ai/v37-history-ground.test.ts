import { describe, expect, it } from "vitest";
import { groundDiscoveryOutputForHistory } from "../../../src/domains/ai/discovery-history-ground.js";
import type { LlmDiscoveryOutput } from "../../../src/domains/ai/prompt-fence.js";

/**
 * v3.7 W5 返修三：出站含历史补料时的确定性核验（缓存/聚类/持久化之前；纯函数）。
 * 负责人复测口径：固定合法当前引文，仅换摘要/要点/名称/属性为只存在于历史段的内容，
 * 四类伪造合法 JSON 全部丢弃；返修三新增变体（当前分散文字颠倒+标点拼接、砍掉
 * 「想」把疑问拼成实测、掐尾断章、跨句拼接）在旧「按标点切段逐段查重」口径下可
 * 骗过，连续同序+句界对齐口径下全部丢弃；逐字得到当前原文支持的真实正控（含关系
 * 与归并）保留；属性/关系/归并需整体原句共同支持（各自逐字但分属两句不认定关联）；
 * 输出始终仍是同一 Schema 形态（可为三个空数组——只有提问的当前笔记零候选）。
 */

const CURRENT = "排练厅打印两张票，想再查关闭重发后的结果。";
const LEGAL_EVIDENCE = [{ locator: "L4", excerpt: "排练厅打印两张票" }];

function forged(overrides: {
  name?: string;
  key_points?: string[];
  properties?: Record<string, string | number | boolean>;
  summary?: string;
}): LlmDiscoveryOutput {
  return {
    concepts: [
      {
        name: overrides.name ?? "排练厅打印两张票",
        key_points: overrides.key_points ?? ["排练厅打印两张票"],
        properties: overrides.properties ?? {},
        evidence: LEGAL_EVIDENCE,
        summary: overrides.summary ?? "排练厅打印两张票",
      },
    ],
    relations: [],
    clusters: [],
  };
}

describe("出站含历史的确定性核验（伪造合法 JSON 逐类拦截）", () => {
  it("负责人四类复测：历史摘要/历史要点/伪造原因名/当前没有的属性 → 全部丢弃", () => {
    // 摘要只存在于历史段。
    expect(
      groundDiscoveryOutputForHistory(forged({ summary: "关闭重发后试了十次，每次一张" }), CURRENT)
        .droppedConcepts,
    ).toBe(1);
    // 要点只存在于历史段。
    expect(
      groundDiscoveryOutputForHistory(forged({ key_points: ["关闭重发后试了十次"] }), CURRENT)
        .droppedConcepts,
    ).toBe(1);
    // 名称是历史里才出现的伪造原因。
    expect(
      groundDiscoveryOutputForHistory(forged({ name: "关闭重发失败" }), CURRENT).droppedConcepts,
    ).toBe(1);
    // 属性是当前笔记没有的。
    expect(
      groundDiscoveryOutputForHistory(forged({ properties: { 失败次数: 10 } }), CURRENT)
        .droppedConcepts,
    ).toBe(1);
  });

  it("逐字有据的真实正控保留：全字段逐字得到当前原文支持", () => {
    const result = groundDiscoveryOutputForHistory(
      forged({ key_points: ["排练厅打印两张票"], summary: "排练厅打印两张票" }),
      CURRENT,
    );
    expect(result.droppedConcepts).toBe(0);
    expect(result.output.concepts).toHaveLength(1);
  });

  it("关系与归并同口径：端点/理由缺当前逐字依据即丢弃，逐字有据保留", () => {
    const output: LlmDiscoveryOutput = {
      concepts: [
        {
          name: "排练厅打印两张票",
          key_points: ["排练厅打印两张票"],
          properties: {},
          evidence: LEGAL_EVIDENCE,
          summary: "排练厅打印两张票",
        },
      ],
      relations: [
        {
          // 理由只存在于历史段 → 丢弃。
          source_name: "排练厅打印两张票",
          target_name: "排练厅打印两张票",
          relation_type: "observed",
          evidence: LEGAL_EVIDENCE,
          rationale: "关闭重发后试了十次",
        },
        {
          // 端点与理由都逐字取自当前原文 → 保留。
          source_name: "排练厅打印两张票",
          target_name: "排练厅打印两张票",
          relation_type: "observed",
          evidence: LEGAL_EVIDENCE,
          rationale: "排练厅打印两张票",
        },
      ],
      clusters: [
        {
          // 成员名只存在于历史段 → 丢弃。
          primary_name: "排练厅打印两张票",
          member_names: ["关闭重发失败"],
          rationale: "排练厅打印两张票",
        },
        {
          // 全部逐字有据 → 保留。
          primary_name: "排练厅打印两张票",
          member_names: ["排练厅打印两张票"],
          rationale: "排练厅打印两张票",
        },
      ],
    };
    const result = groundDiscoveryOutputForHistory(output, CURRENT);
    expect(result.droppedRelations).toBe(1);
    expect(result.droppedClusters).toBe(1);
    expect(result.output.relations).toHaveLength(1);
    expect(result.output.clusters).toHaveLength(1);
  });

  it("零逐字依据时输出即空三数组（Schema 形态不变；只有提问的当前笔记零候选）", () => {
    const result = groundDiscoveryOutputForHistory(
      forged({ summary: "关闭重发后试了十次，每次一张" }),
      CURRENT,
    );
    expect(result.output).toEqual({ concepts: [], relations: [], clusters: [] });
  });

  it("无历史补料的块不经过本函数（调用方判空跳过）；纯计数标签不冒充逐字依据", () => {
    // 属性值是当前没有的数字表述 → 无据。
    expect(
      groundDiscoveryOutputForHistory(forged({ properties: { 次数: "十次" } }), CURRENT)
        .droppedConcepts,
    ).toBe(1);
  });

  it("返修三：分散文字颠倒+标点拼接（每段仍逐字）不构成连续同序支持 → 丢弃", () => {
    // 旧口径按标点切段后每段都是原文逐字子串即放行；颠倒拼接在连续同序口径下无据。
    expect(
      groundDiscoveryOutputForHistory(
        forged({ summary: "关闭重发后的结果，排练厅打印两张票" }),
        CURRENT,
      ).droppedConcepts,
    ).toBe(1);
  });

  it("返修三：疑问中的操作拼成实测结果（砍掉「想」起头）→ 句中起点无据丢弃", () => {
    // 「再查关闭重发后的结果」是原文连续子串，但起点紧贴「想」不在句界——把想查的
    // 操作拼成已实测的陈述属断章取义，丢弃。
    expect(
      groundDiscoveryOutputForHistory(forged({ summary: "再查关闭重发后的结果" }), CURRENT)
        .droppedConcepts,
    ).toBe(1);
  });

  it("返修三：断章取义（掐尾改变语义）→ 终点不在句界丢弃", () => {
    expect(
      groundDiscoveryOutputForHistory(
        forged({ summary: "排练厅打印两张票，想再查关闭重发" }),
        CURRENT,
      ).droppedConcepts,
    ).toBe(1);
  });

  it("返修三：跨句拼接（句号隔开的分散文字拼成一句）无据；同序整句摘录正控保留", () => {
    const multiSentence = "排练厅打印两张票。今日想再查关闭重发后的结果。";
    expect(
      groundDiscoveryOutputForHistory(
        forged({ summary: "排练厅打印两张票，想再查关闭重发后的结果" }),
        multiSentence,
      ).droppedConcepts,
    ).toBe(1);
    // 正控：连续同序、起止句界对齐的整句摘录（句中逗号跨分句）仍有据。
    expect(
      groundDiscoveryOutputForHistory(
        forged({ summary: "排练厅打印两张票，想再查关闭重发后的结果" }),
        CURRENT,
      ).droppedConcepts,
    ).toBe(0);
  });

  it("返修三：属性/关系/归并需整体原句支持——各自逐字但分属两句不认定关联", () => {
    const twoSentences = "排练厅打印两张票。想再查关闭重发后的结果。";
    const split: LlmDiscoveryOutput = {
      concepts: [
        {
          name: "排练厅打印两张票",
          key_points: ["排练厅打印两张票"],
          properties: { 排练厅打印两张票: "想再查关闭重发后的结果" },
          evidence: LEGAL_EVIDENCE,
          summary: "排练厅打印两张票",
        },
      ],
      relations: [
        {
          source_name: "排练厅打印两张票",
          target_name: "想再查关闭重发后的结果",
          relation_type: "observed",
          evidence: LEGAL_EVIDENCE,
          rationale: "排练厅打印两张票",
        },
      ],
      clusters: [
        {
          primary_name: "排练厅打印两张票",
          member_names: ["想再查关闭重发后的结果"],
          rationale: "排练厅打印两张票",
        },
      ],
    };
    const result = groundDiscoveryOutputForHistory(split, twoSentences);
    expect(result.droppedConcepts).toBe(1);
    expect(result.droppedRelations).toBe(1);
    expect(result.droppedClusters).toBe(1);
    // 正控：同一句内的端点关联（整体原句支持）保留。
    const joined = groundDiscoveryOutputForHistory(
      {
        concepts: [
          {
            name: "排练厅打印两张票",
            key_points: ["排练厅打印两张票"],
            properties: {},
            evidence: LEGAL_EVIDENCE,
            summary: "排练厅打印两张票",
          },
        ],
        relations: [
          {
            source_name: "排练厅打印两张票",
            target_name: "排练厅打印两张票",
            relation_type: "observed",
            evidence: LEGAL_EVIDENCE,
            rationale: "排练厅打印两张票",
          },
        ],
        clusters: [
          {
            primary_name: "排练厅打印两张票",
            member_names: ["排练厅打印两张票"],
            rationale: "排练厅打印两张票",
          },
        ],
      },
      CURRENT,
    );
    expect(joined.droppedConcepts).toBe(0);
    expect(joined.droppedRelations).toBe(0);
    expect(joined.droppedClusters).toBe(0);
  });
});
