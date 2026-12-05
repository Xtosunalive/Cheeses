import { DEFAULT_DOMAIN_ID, type Domain, type SourceDocument } from "@cheeses/shared";
import { describe, expect, it } from "vitest";
import type { ResolvedDomainHit } from "../../../src/domains/ontology/domain-resolution.js";
import {
  listDocumentLinkedConcepts,
  matchesDomainDirPrefix,
  resolveDocumentDomains,
} from "../../../src/domains/ontology/index.js";

/**
 * 生长型逻辑知识域解析纯函数镜像单测（ADR-049 + v1.3 ADR-073，契约 06 §5.1 / 契约 07 §2.2）：
 * match_tags（归一化）∪ linked_doc_ids ∪ linked_dir_prefixes ∪ concept_ref 多对多联合
 * 命中、逐域来源明细（Tooltip detail）、默认域兜底口径（列表投影兜底、detail 零命中为空）。
 * v1.3 起本模块零授权裁决——授权面唯一归 core/policy。
 */

function makeDomain(overrides: Partial<Domain> & { id: string }): Domain {
  return {
    name: overrides.id,
    color: "sky",
    match_tags: [],
    linked_doc_ids: [],
    linked_dir_prefixes: [],
    ...overrides,
  };
}

const ENGINEERING = makeDomain({
  id: "d-eng",
  name: "工程笔记",
  match_tags: ["架构"],
});
const PERSONAL = makeDomain({
  id: "d-personal",
  name: "个人空间",
  match_tags: ["私密"],
});
const DOMAINS = [ENGINEERING, PERSONAL];

function makeDoc(overrides: Partial<SourceDocument> & { id: string }): SourceDocument {
  return {
    relative_path: "notes/a.md",
    title: overrides.id,
    content_hash: "hash",
    acknowledged_hash: "hash",
    status: "synced",
    source_root: "default",
    mount_status: "mounted",
    excluded_by_blacklist: false,
    ingested_at: "2026-01-01T00:00:00Z",
    acknowledged_at: "2026-01-01T00:00:00Z",
    ...overrides,
  };
}

function reasonsOf(result: ReturnType<typeof resolveDocumentDomains>, domainId: string) {
  const hit: ResolvedDomainHit | undefined = result.domain_hits.find(
    (entry) => entry.domain_id === domainId,
  );
  return hit?.reasons ?? [];
}

describe("resolveDocumentDomains（ADR-049 逻辑域解析纯函数，v1.3 纯语义化）", () => {
  it("match_tags 归一化命中（原文 tags 与概念 tags 并集比对，大小写归一），detail 为 #标签", () => {
    const doc = makeDoc({ id: "doc-1" });
    const byDocTags = resolveDocumentDomains({
      document: doc,
      docTags: ["架构"],
      conceptTags: [],
      domains: DOMAINS,
    });
    expect(byDocTags.resolved_domain_ids).toEqual(["d-eng"]);
    expect(reasonsOf(byDocTags, "d-eng")).toEqual([{ kind: "source_tag", detail: "#架构" }]);

    // 概念 tags 走同一归一化比对（"API 设计" 与 "api 设计" 等价）
    const asciiDomain = makeDomain({ id: "d-api", name: "接口域", match_tags: ["API 设计"] });
    const byConceptTags = resolveDocumentDomains({
      document: doc,
      docTags: [],
      conceptTags: ["api 设计"],
      domains: [asciiDomain],
    });
    expect(byConceptTags.resolved_domain_ids).toEqual(["d-api"]);
    expect(reasonsOf(byConceptTags, "d-api")[0]?.kind).toBe("source_tag");
  });

  it("linked_doc_ids 与 linked_dir_prefixes 均可独立命中（前缀边界不吞同级兄弟路径）", () => {
    const doc = makeDoc({ id: "doc-2", relative_path: "projects/web/app.md" });
    const byDocId = resolveDocumentDomains({
      document: doc,
      docTags: [],
      conceptTags: [],
      domains: [makeDomain({ id: "d-link", name: "直挂", linked_doc_ids: ["doc-2"] })],
    });
    expect(byDocId.resolved_domain_ids).toEqual(["d-link"]);
    expect(reasonsOf(byDocId, "d-link")).toEqual([
      { kind: "linked_doc", detail: "手工挂载本文档" },
    ]);

    const byPrefix = resolveDocumentDomains({
      document: doc,
      docTags: [],
      conceptTags: [],
      domains: [
        makeDomain({ id: "d-dir", name: "目录域", linked_dir_prefixes: ["projects/web/"] }),
      ],
    });
    expect(byPrefix.resolved_domain_ids).toEqual(["d-dir"]);
    expect(reasonsOf(byPrefix, "d-dir")).toEqual([{ kind: "linked_dir", detail: "projects/web/" }]);

    expect(matchesDomainDirPrefix("projects/web/app.md", "projects/web")).toBe(true);
    expect(matchesDomainDirPrefix("projects-web/app.md", "projects/web")).toBe(false);
    expect(matchesDomainDirPrefix("projects/webapp/x.md", "projects/web")).toBe(false);
  });

  it("concept_ref 通道：关联概念所属域透传并带可读明细（默认域真实命中也如实带出）", () => {
    const doc = makeDoc({ id: "doc-5" });
    const result = resolveDocumentDomains({
      document: doc,
      docTags: [],
      conceptTags: [],
      linkedConcepts: [
        { name: "JWT", domain_ids: ["d-eng"] },
        { name: "签名密钥", domain_ids: [DEFAULT_DOMAIN_ID] },
      ],
      domains: [...DOMAINS, makeDomain({ id: DEFAULT_DOMAIN_ID, name: "默认知识域" })],
    });
    expect(result.resolved_domain_ids).toEqual(["d-eng", DEFAULT_DOMAIN_ID]);
    expect(reasonsOf(result, "d-eng")).toEqual([{ kind: "concept_ref", detail: "概念《JWT》" }]);
    expect(reasonsOf(result, DEFAULT_DOMAIN_ID)).toEqual([
      { kind: "concept_ref", detail: "概念《签名密钥》" },
    ]);

    // 未知域 ID 的概念引用不产出命中（域必须真实存在于本体）
    const ghost = resolveDocumentDomains({
      document: doc,
      docTags: [],
      conceptTags: [],
      linkedConcepts: [{ name: "幽灵", domain_ids: ["d-ghost"] }],
      domains: DOMAINS,
    });
    expect(ghost.resolved_domain_ids).toEqual([DEFAULT_DOMAIN_ID]);
    expect(ghost.domain_hits).toEqual([]);
  });

  it("多来源逐域明细聚合：同域多通道命中合并多条 reason（保 ontology 声明顺序）", () => {
    const doc = makeDoc({ id: "doc-6", relative_path: "面试/算法/a.md" });
    const multi = makeDomain({
      id: "d-multi",
      name: "面试域",
      match_tags: ["架构"],
      linked_doc_ids: ["doc-6"],
      linked_dir_prefixes: ["面试"],
    });
    const result = resolveDocumentDomains({
      document: doc,
      docTags: ["架构"],
      conceptTags: [],
      domains: [multi],
    });
    expect(result.resolved_domain_ids).toEqual(["d-multi"]);
    // 固定来源短词优先级（契约 07 §1.2 前端口径）：linked_doc → linked_dir → source_tag → concept_ref
    expect(result.domain_hits[0]?.reasons.map((reason) => reason.kind)).toEqual([
      "linked_doc",
      "linked_dir",
      "source_tag",
    ]);
    // 同域既手工挂载又命中标签：reasons[0] 必须为 linked_doc（前端显「挂载」短词 + 移出钮）
    expect(result.domain_hits[0]?.reasons[0]?.kind).toBe("linked_doc");
  });

  it("reasons 优先级：linked_dir → source_tag → concept_ref 恒定排序", () => {
    const doc = makeDoc({ id: "doc-7", relative_path: "面试/b.md" });
    const domain = makeDomain({
      id: "d-order",
      name: "排序域",
      match_tags: ["架构"],
      linked_dir_prefixes: ["面试"],
    });
    const result = resolveDocumentDomains({
      document: doc,
      docTags: ["架构"],
      conceptTags: [],
      linkedConcepts: [{ name: "引用概念", domain_ids: ["d-order"] }],
      domains: [domain],
    });
    expect(result.domain_hits[0]?.reasons.map((reason) => reason.kind)).toEqual([
      "linked_dir",
      "source_tag",
      "concept_ref",
    ]);
  });

  it("无任何命中 → 列表投影默认域兜底；domain_hits 为空（详情显「未归类」）", () => {
    const result = resolveDocumentDomains({
      document: makeDoc({ id: "doc-3" }),
      docTags: ["旅行"],
      conceptTags: [],
      domains: DOMAINS,
    });
    expect(result.resolved_domain_ids).toEqual([DEFAULT_DOMAIN_ID]);
    expect(result.domain_hits).toEqual([]);
  });
});

describe("listDocumentLinkedConcepts（concept_ref 数据源，certified+active+valid 过滤）", () => {
  const evidence = [
    {
      document_id: "doc-1",
      relative_path: "notes/a.md",
      content_hash: "h",
      locator: "L1",
      excerpt: "",
    },
  ];
  const base = {
    aliases: [],
    summary: "",
    tags: [],
    properties: {},
    ontology_version: 1,
  };
  it("仅保留证据指向本文的 active + valid + certified 概念", () => {
    const refs = listDocumentLinkedConcepts(
      [
        {
          name: "好概念",
          domain_ids: ["d-eng"],
          evidence,
          lifecycle: "active",
          format_status: "valid",
          certification: "certified",
          ...base,
        },
        {
          name: "待确认概念",
          domain_ids: ["d-eng"],
          evidence,
          lifecycle: "active",
          format_status: "valid",
          certification: "pending",
          ...base,
        },
        {
          name: "格式异常概念",
          domain_ids: ["d-eng"],
          evidence,
          lifecycle: "active",
          format_status: "invalid",
          certification: "certified",
          ...base,
        },
        {
          name: "他文概念",
          domain_ids: ["d-eng"],
          evidence: [{ ...evidence[0]!, document_id: "doc-other" }],
          lifecycle: "active",
          format_status: "valid",
          certification: "certified",
          ...base,
        },
      ],
      "doc-1",
    );
    expect(refs).toEqual([{ name: "好概念", domain_ids: ["d-eng"] }]);
  });
});
