import { type AccessPolicy, DEFAULT_DOMAIN_ID } from "@cheeses/shared";
import { describe, expect, it } from "vitest";
import {
  POLICY_CAPABILITIES,
  POLICY_DECISIONS,
  POLICY_EGRESS_KINDS,
  type PolicyDecisionKind,
  type PolicyFacts,
  classifyEgress,
  evaluatePolicy,
  projectConceptMcpAccessible,
  projectDocumentAiBatchAllowed,
} from "../../src/core/policy.js";

/**
 * L2 策略单测（v1.3.md §3.1 矩阵，AC-R13-01/03）：3 通道 × local_loopback / cloud_api
 * 全矩阵 + 白名单 / 黑名单 / 单次确认 / Fail-Closed 全覆盖；防 SSRF（伪造私网 IP 不得
 * 当本机放行）；本机模型命中黑名单仍必 deny；跨未开放域概念 MCP 必 deny。
 * 纯函数零 I/O：全部事实由入参携带，绝不触碰真实笔记库。
 */

const DEFAULT_DOMAIN_ID_SEED = DEFAULT_DOMAIN_ID;
const OPEN_DOMAIN_A = "da111111-0000-4000-8000-00000000000a";
const OPEN_DOMAIN_B = "da222222-0000-4000-8000-00000000000b";
const CLOSED_DOMAIN_C = "da333333-0000-4000-8000-00000000000c";

function makePolicy(
  overrides?: Partial<{
    ai_processing: Partial<AccessPolicy["ai_processing"]>;
    mcp_exposure: Partial<AccessPolicy["mcp_exposure"]>;
  }>,
): AccessPolicy {
  return {
    ai_processing: {
      allowed_dir_prefixes: overrides?.ai_processing?.allowed_dir_prefixes ?? [],
      allowed_doc_ids: overrides?.ai_processing?.allowed_doc_ids ?? [],
    },
    mcp_exposure: {
      allowed_domain_ids: overrides?.mcp_exposure?.allowed_domain_ids ?? [],
    },
  };
}

function makeFacts(overrides?: {
  accessPolicy?: AccessPolicy;
  ignorePrefixes?: string[];
}): PolicyFacts {
  return {
    access_policy: overrides?.accessPolicy ?? makePolicy(),
    ignore_path_prefixes: overrides?.ignorePrefixes ?? [],
  };
}

const LOCAL_ACTOR = { kind: "local_owner" } as const;
const DOC = {
  kind: "document",
  document_id: "doc-1",
  relative_path: "面试/算法/题目.md",
} as const;
const DOC_ROOT = {
  kind: "document",
  document_id: "doc-root",
  relative_path: "根目录笔记.md",
} as const;
const BLACKLISTED_DOC = {
  kind: "document",
  document_id: "doc-secret",
  relative_path: "私密/工资单.md",
} as const;

describe("策略底座注册表（三通道 × 双出网 × 三裁决，ADR-073 接缝真身）", () => {
  it("capability / egress / decision 枚举集严格与契约一致", () => {
    expect([...POLICY_CAPABILITIES].sort()).toEqual(
      ["ai.batch_compile", "ai.interactive", "mcp.passages", "mcp.read"].sort(),
    );
    expect([...POLICY_EGRESS_KINDS].sort()).toEqual(["cloud_api", "local_loopback"].sort());
    expect([...POLICY_DECISIONS].sort()).toEqual(["allow", "confirm", "deny"].sort());
    const sampled: PolicyDecisionKind = evaluatePolicy(
      { kind: "local_owner" },
      "ai.interactive",
      DOC,
      "cloud_api",
      makeFacts(),
    ).decision;
    expect(POLICY_DECISIONS).toContain(sampled);
  });
});

describe("classifyEgress（防 SSRF 本机回环唯一分类真身）", () => {
  it("严格回环三主机（127.0.0.1 / localhost / ::1）判 local_loopback", () => {
    expect(classifyEgress("http://127.0.0.1:11434/v1")).toBe("local_loopback");
    expect(classifyEgress("http://localhost:1234")).toBe("local_loopback");
    expect(classifyEgress("https://localhost/v1")).toBe("local_loopback");
    expect(classifyEgress("http://[::1]:8080")).toBe("local_loopback");
    expect(classifyEgress("http://::1".replace("::1", "[::1]"))).toBe("local_loopback");
  });

  it("伪造私网 / 链路本地 / 未指定地址一律 cloud_api（绝不当本机放行）", () => {
    expect(classifyEgress("http://10.0.0.5:11434/v1")).toBe("cloud_api");
    expect(classifyEgress("http://172.16.0.1:8080")).toBe("cloud_api");
    expect(classifyEgress("http://192.168.1.10:11434")).toBe("cloud_api");
    expect(classifyEgress("http://169.254.1.1:11434")).toBe("cloud_api");
    expect(classifyEgress("http://0.0.0.0:11434")).toBe("cloud_api");
    // 大写/伪装形态同样不豁免
    expect(classifyEgress("http://LOCALHOST.example.com")).toBe("cloud_api");
    expect(classifyEgress("http://127.0.0.1.evil.com")).toBe("cloud_api");
    expect(classifyEgress("not-a-url")).toBe("cloud_api");
    expect(classifyEgress("ftp://127.0.0.1")).toBe("cloud_api");
  });
});

describe("ai.batch_compile（云端后台语义编译：仅白名单直通，范围外一律 deny）", () => {
  const facts = makeFacts({
    accessPolicy: makePolicy({
      ai_processing: { allowed_dir_prefixes: ["面试"], allowed_doc_ids: ["doc-root"] },
    }),
    ignorePrefixes: ["私密"],
  });

  it("cloud_api：白名单目录/显式文档 allow；范围外 deny（不弹确认）", () => {
    expect(evaluatePolicy(LOCAL_ACTOR, "ai.batch_compile", DOC, "cloud_api", facts).decision).toBe(
      "allow",
    );
    expect(
      evaluatePolicy(LOCAL_ACTOR, "ai.batch_compile", DOC_ROOT, "cloud_api", facts).decision,
    ).toBe("allow");
    const outOfScope = evaluatePolicy(
      LOCAL_ACTOR,
      "ai.batch_compile",
      {
        kind: "document",
        document_id: "doc-other",
        relative_path: "其他/笔记.md",
      },
      "cloud_api",
      facts,
    );
    expect(outOfScope.decision).toBe("deny");
    expect(outOfScope.reasons.length).toBeGreaterThan(0);
  });

  it("local_loopback：免云端目录白名单（黑名单外直通 allow）", () => {
    expect(
      evaluatePolicy(
        LOCAL_ACTOR,
        "ai.batch_compile",
        {
          kind: "document",
          document_id: "doc-other",
          relative_path: "其他/笔记.md",
        },
        "local_loopback",
        facts,
      ).decision,
    ).toBe("allow");
  });

  it("黑名单命中恒 deny（cloud 与 loopback 双通道一律硬拦截）", () => {
    expect(
      evaluatePolicy(LOCAL_ACTOR, "ai.batch_compile", BLACKLISTED_DOC, "cloud_api", facts),
    ).toMatchObject({ decision: "deny" });
    expect(
      evaluatePolicy(LOCAL_ACTOR, "ai.batch_compile", BLACKLISTED_DOC, "local_loopback", facts)
        .decision,
    ).toBe("deny");
  });
});

describe("ai.interactive（前台单篇：白名单 allow / 范围外 confirm / 黑名单 deny）", () => {
  const facts = makeFacts({
    accessPolicy: makePolicy({
      ai_processing: { allowed_dir_prefixes: ["面试"], allowed_doc_ids: [] },
    }),
    ignorePrefixes: ["私密"],
  });

  it("全矩阵：白名单×双通道=allow；范围外 cloud=confirm、loopback=allow；黑名单恒 deny", () => {
    expect(evaluatePolicy(LOCAL_ACTOR, "ai.interactive", DOC, "cloud_api", facts).decision).toBe(
      "allow",
    );
    expect(
      evaluatePolicy(LOCAL_ACTOR, "ai.interactive", DOC, "local_loopback", facts).decision,
    ).toBe("allow");
    const confirm = evaluatePolicy(LOCAL_ACTOR, "ai.interactive", DOC_ROOT, "cloud_api", facts);
    expect(confirm.decision).toBe("confirm");
    expect(confirm.remediation).toContain("仅本次分析");
    expect(
      evaluatePolicy(LOCAL_ACTOR, "ai.interactive", DOC_ROOT, "local_loopback", facts).decision,
    ).toBe("allow");
    expect(
      evaluatePolicy(LOCAL_ACTOR, "ai.interactive", BLACKLISTED_DOC, "cloud_api", facts).decision,
    ).toBe("deny");
    expect(
      evaluatePolicy(LOCAL_ACTOR, "ai.interactive", BLACKLISTED_DOC, "local_loopback", facts)
        .decision,
    ).toBe("deny");
  });

  it("概念客体：全部证据在目录或单文档白名单才 allow；混合范围外 confirm；证据命中黑名单 deny", () => {
    const inScope = {
      kind: "concept",
      concept_id: "c-1",
      domain_ids: [OPEN_DOMAIN_A],
      evidence_docs: [{ relative_path: "面试/a.md" }, { relative_path: "面试/b.md" }],
    } as const;
    expect(
      evaluatePolicy(LOCAL_ACTOR, "ai.interactive", inScope, "cloud_api", facts).decision,
    ).toBe("allow");
    const rootDocFacts = makeFacts({
      accessPolicy: makePolicy({
        ai_processing: { allowed_dir_prefixes: ["面试"], allowed_doc_ids: ["doc-root"] },
      }),
      ignorePrefixes: ["私密"],
    });
    const allowedByRootDocId = {
      kind: "concept",
      concept_id: "c-root",
      domain_ids: [OPEN_DOMAIN_A],
      evidence_docs: [{ document_id: "doc-root", relative_path: "根目录笔记.md" }],
    } as const;
    expect(
      evaluatePolicy(LOCAL_ACTOR, "ai.interactive", allowedByRootDocId, "cloud_api", rootDocFacts)
        .decision,
    ).toBe("allow");
    const mixedWithRootDocId = {
      kind: "concept",
      concept_id: "c-root-mixed",
      domain_ids: [OPEN_DOMAIN_A],
      evidence_docs: [
        { document_id: "doc-root", relative_path: "根目录笔记.md" },
        { document_id: "doc-other", relative_path: "其他/c.md" },
      ],
    } as const;
    expect(
      evaluatePolicy(LOCAL_ACTOR, "ai.interactive", mixedWithRootDocId, "cloud_api", rootDocFacts)
        .decision,
    ).toBe("confirm");
    const blacklistedDespiteDocId = {
      kind: "concept",
      concept_id: "c-black-id",
      domain_ids: [OPEN_DOMAIN_A],
      evidence_docs: [{ document_id: "doc-root", relative_path: "私密/工资单.md" }],
    } as const;
    expect(
      evaluatePolicy(
        LOCAL_ACTOR,
        "ai.interactive",
        blacklistedDespiteDocId,
        "cloud_api",
        rootDocFacts,
      ).decision,
    ).toBe("deny");
    const mixed = {
      kind: "concept",
      concept_id: "c-2",
      domain_ids: [OPEN_DOMAIN_A],
      evidence_docs: [{ relative_path: "面试/a.md" }, { relative_path: "其他/c.md" }],
    } as const;
    expect(evaluatePolicy(LOCAL_ACTOR, "ai.interactive", mixed, "cloud_api", facts).decision).toBe(
      "confirm",
    );
    const quarantined = {
      kind: "concept",
      concept_id: "c-3",
      domain_ids: [OPEN_DOMAIN_A],
      evidence_docs: [{ relative_path: "面试/a.md" }, { relative_path: "私密/工资单.md" }],
    } as const;
    expect(
      evaluatePolicy(LOCAL_ACTOR, "ai.interactive", quarantined, "cloud_api", facts).decision,
    ).toBe("deny");
  });

  it("AIConsumer 主体同样适用同一裁决（通道谓词收口，主体不分叉）", () => {
    const aiConsumer = { kind: "ai_consumer" } as const;
    expect(evaluatePolicy(aiConsumer, "ai.interactive", DOC, "cloud_api", facts).decision).toBe(
      "allow",
    );
    expect(
      evaluatePolicy(aiConsumer, "ai.interactive", DOC_ROOT, "cloud_api", facts).decision,
    ).toBe("confirm");
  });
});

describe("mcp.read（概念级：全所属域开放且非默认域才 allow，否则 deny）", () => {
  it("全部所属域均在开放清单且非默认域 → allow", () => {
    const facts = makeFacts({
      accessPolicy: makePolicy({
        mcp_exposure: { allowed_domain_ids: [OPEN_DOMAIN_A, OPEN_DOMAIN_B] },
      }),
    });
    expect(
      evaluatePolicy(
        { kind: "ai_consumer" },
        "mcp.read",
        {
          kind: "concept",
          concept_id: "c-open",
          domain_ids: [OPEN_DOMAIN_A],
          evidence_docs: [],
        },
        "local_loopback",
        facts,
      ).decision,
    ).toBe("allow");
    expect(
      evaluatePolicy(
        { kind: "ai_consumer" },
        "mcp.read",
        {
          kind: "concept",
          concept_id: "c-multi",
          domain_ids: [OPEN_DOMAIN_A, OPEN_DOMAIN_B],
          evidence_docs: [],
        },
        "cloud_api",
        facts,
      ).decision,
    ).toBe("allow");
  });

  it("跨未开放域概念（部分域开放）必 deny；默认域参与必 deny；零归属必 deny", () => {
    const facts = makeFacts({
      accessPolicy: makePolicy({ mcp_exposure: { allowed_domain_ids: [OPEN_DOMAIN_A] } }),
    });
    const crossDomain = {
      kind: "concept",
      concept_id: "c-cross",
      domain_ids: [OPEN_DOMAIN_A, CLOSED_DOMAIN_C],
      evidence_docs: [],
    } as const;
    expect(
      evaluatePolicy({ kind: "ai_consumer" }, "mcp.read", crossDomain, "local_loopback", facts)
        .decision,
    ).toBe("deny");
    const withDefault = {
      kind: "concept",
      concept_id: "c-default",
      domain_ids: [OPEN_DOMAIN_A, DEFAULT_DOMAIN_ID_SEED],
      evidence_docs: [],
    } as const;
    expect(
      evaluatePolicy({ kind: "ai_consumer" }, "mcp.read", withDefault, "local_loopback", facts)
        .decision,
    ).toBe("deny");
    const loneDefault = {
      kind: "concept",
      concept_id: "c-lone-default",
      domain_ids: [DEFAULT_DOMAIN_ID_SEED],
      evidence_docs: [],
    } as const;
    expect(
      evaluatePolicy({ kind: "ai_consumer" }, "mcp.read", loneDefault, "local_loopback", facts)
        .decision,
    ).toBe("deny");
    const noDomain = {
      kind: "concept",
      concept_id: "c-empty",
      domain_ids: [],
      evidence_docs: [],
    } as const;
    expect(
      evaluatePolicy({ kind: "ai_consumer" }, "mcp.read", noDomain, "local_loopback", facts)
        .decision,
    ).toBe("deny");
  });

  it("文档客体走 mcp.read 恒 deny（MCP 暴露是概念级语义）", () => {
    const facts = makeFacts({
      accessPolicy: makePolicy({ mcp_exposure: { allowed_domain_ids: [OPEN_DOMAIN_A] } }),
    });
    expect(
      evaluatePolicy({ kind: "ai_consumer" }, "mcp.read", DOC, "local_loopback", facts).decision,
    ).toBe("deny");
  });
});

describe("派生门禁列唯一投影（documents.ai_batch_allowed / concepts.mcp_accessible）", () => {
  it("ai_batch_allowed：白名单∩非黑名单=1，范围外/黑名单=0（零静默扩权）", () => {
    const accessPolicy = makePolicy({ ai_processing: { allowed_dir_prefixes: ["面试"] } });
    expect(
      projectDocumentAiBatchAllowed({
        documentId: "doc-1",
        relativePath: "面试/a.md",
        accessPolicy,
        ignorePathPrefixes: ["私密"],
      }),
    ).toBe(1);
    expect(
      projectDocumentAiBatchAllowed({
        documentId: "doc-2",
        relativePath: "其他/b.md",
        accessPolicy,
        ignorePathPrefixes: ["私密"],
      }),
    ).toBe(0);
    expect(
      projectDocumentAiBatchAllowed({
        documentId: "doc-3",
        relativePath: "私密/c.md",
        accessPolicy,
        ignorePathPrefixes: ["私密"],
      }),
    ).toBe(0);
    // 策略全空（Fail-Closed 基线）恒 0
    expect(
      projectDocumentAiBatchAllowed({
        documentId: "doc-1",
        relativePath: "面试/a.md",
        accessPolicy: makePolicy(),
        ignorePathPrefixes: [],
      }),
    ).toBe(0);
  });

  it("mcp_accessible：全所属域开放且非默认域=1，任一未开放/默认域=0", () => {
    const accessPolicy = makePolicy({ mcp_exposure: { allowed_domain_ids: [OPEN_DOMAIN_A] } });
    expect(
      projectConceptMcpAccessible({
        conceptId: "c-1",
        domainIds: [OPEN_DOMAIN_A],
        accessPolicy,
      }),
    ).toBe(1);
    expect(
      projectConceptMcpAccessible({
        conceptId: "c-2",
        domainIds: [OPEN_DOMAIN_A, CLOSED_DOMAIN_C],
        accessPolicy,
      }),
    ).toBe(0);
    expect(
      projectConceptMcpAccessible({
        conceptId: "c-3",
        domainIds: [DEFAULT_DOMAIN_ID_SEED],
        accessPolicy,
      }),
    ).toBe(0);
    expect(projectConceptMcpAccessible({ conceptId: "c-4", domainIds: [], accessPolicy })).toBe(0);
  });
});
