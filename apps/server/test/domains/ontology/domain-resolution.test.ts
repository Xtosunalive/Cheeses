import { DEFAULT_DOMAIN_ID, type Domain, type SourceDocument } from "@cheeses/shared";
import { describe, expect, it } from "vitest";
import {
  matchesDomainDirPrefix,
  resolveConceptAiAccessible,
  resolveDocumentDomains,
} from "../../../src/domains/ontology/index.js";

/**
 * 生长型逻辑知识域解析纯函数镜像单测（ADR-049，契约 06 §三 VAL-07 / §5.1 计算态）：
 * match_tags（归一化）∪ linked_doc_ids ∪ linked_dir_prefixes 多对多联合命中、
 * 默认域兜底、多域全授权 Fail-Closed 与概念侧全授权出域门禁。
 */

function makeDomain(overrides: Partial<Domain> & { id: string }): Domain {
  return {
    name: overrides.id,
    color: "sky",
    ai_accessible: false,
    match_tags: [],
    linked_doc_ids: [],
    linked_dir_prefixes: [],
    ...overrides,
  };
}

const AUTHORIZED = makeDomain({
  id: "d-auth",
  name: "工程笔记",
  ai_accessible: true,
  match_tags: ["架构"],
});
const PRIVATE = makeDomain({
  id: "d-private",
  name: "个人空间",
  ai_accessible: false,
  match_tags: ["私密"],
});
const DOMAINS = [AUTHORIZED, PRIVATE];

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

describe("resolveDocumentDomains（ADR-049 逻辑域解析纯函数）", () => {
  it("match_tags 归一化命中（原文 tags 与概念 tags 并集比对，大小写归一）", () => {
    const doc = makeDoc({ id: "doc-1" });
    const byDocTags = resolveDocumentDomains({
      document: doc,
      docTags: ["架构"],
      conceptTags: [],
      domains: DOMAINS,
    });
    expect(byDocTags.resolved_domain_ids).toEqual(["d-auth"]);
    expect(byDocTags.ai_accessible_all).toBe(1);

    // 概念 tags 走同一归一化比对（"API 设计" 与 "api 设计" 等价）
    const asciiDomain = makeDomain({
      id: "d-api",
      name: "接口域",
      ai_accessible: true,
      match_tags: ["API 设计"],
    });
    const byConceptTags = resolveDocumentDomains({
      document: doc,
      docTags: [],
      conceptTags: ["api 设计"],
      domains: [asciiDomain],
    });
    expect(byConceptTags.resolved_domain_ids).toEqual(["d-api"]);
    expect(byConceptTags.ai_accessible_all).toBe(1);
  });

  it("linked_doc_ids 与 linked_dir_prefixes 均可独立命中（前缀边界不吞同级兄弟路径）", () => {
    const doc = makeDoc({ id: "doc-2", relative_path: "projects/web/app.md" });
    const byDocId = resolveDocumentDomains({
      document: doc,
      docTags: [],
      conceptTags: [],
      domains: [
        makeDomain({ id: "d-link", name: "直挂", linked_doc_ids: ["doc-2"], ai_accessible: true }),
      ],
    });
    expect(byDocId.resolved_domain_ids).toEqual(["d-link"]);

    const byPrefix = resolveDocumentDomains({
      document: doc,
      docTags: [],
      conceptTags: [],
      domains: [
        makeDomain({
          id: "d-dir",
          name: "目录域",
          linked_dir_prefixes: ["projects/web/"],
          ai_accessible: true,
        }),
      ],
    });
    expect(byPrefix.resolved_domain_ids).toEqual(["d-dir"]);

    expect(matchesDomainDirPrefix("projects/web/app.md", "projects/web")).toBe(true);
    expect(matchesDomainDirPrefix("projects-web/app.md", "projects/web")).toBe(false);
    expect(matchesDomainDirPrefix("projects/webapp/x.md", "projects/web")).toBe(false);
  });

  it("无任何命中 → 默认域兜底且 ai_accessible_all=0（默认零出域）", () => {
    const result = resolveDocumentDomains({
      document: makeDoc({ id: "doc-3" }),
      docTags: ["旅行"],
      conceptTags: [],
      domains: DOMAINS,
    });
    expect(result.resolved_domain_ids).toEqual([DEFAULT_DOMAIN_ID]);
    expect(result.ai_accessible_all).toBe(0);
  });

  it("多域 Fail-Closed：双标文档（授权+私有）ai_accessible_all=0；仅授权域=1", () => {
    const doc = makeDoc({ id: "doc-4" });
    const bothTags = resolveDocumentDomains({
      document: doc,
      docTags: ["架构", "私密"],
      conceptTags: [],
      domains: DOMAINS,
    });
    expect(bothTags.resolved_domain_ids).toEqual(["d-auth", "d-private"]);
    expect(bothTags.ai_accessible_all).toBe(0);

    const onlyAuthorized = resolveDocumentDomains({
      document: doc,
      docTags: ["架构"],
      conceptTags: [],
      domains: DOMAINS,
    });
    expect(onlyAuthorized.ai_accessible_all).toBe(1);
  });
});

describe("resolveConceptAiAccessible（概念侧全授权出域门禁）", () => {
  it("全部所属域 ai_accessible=true 才为 1；任一私有域或未知域 Fail-Closed 为 0", () => {
    const accessible = resolveConceptAiAccessible({ domain_ids: ["d-auth"] }, DOMAINS);
    expect(accessible).toBe(1);

    const mixed = resolveConceptAiAccessible({ domain_ids: ["d-auth", "d-private"] }, DOMAINS);
    expect(mixed).toBe(0);

    const withDefault = resolveConceptAiAccessible({ domain_ids: ["d-auth", DEFAULT_DOMAIN_ID] }, [
      ...DOMAINS,
      makeDomain({ id: DEFAULT_DOMAIN_ID, name: "默认知识域", ai_accessible: false }),
    ]);
    expect(withDefault).toBe(0);

    const unknownDomain = resolveConceptAiAccessible({ domain_ids: ["d-ghost"] }, DOMAINS);
    expect(unknownDomain).toBe(0);

    const noDomain = resolveConceptAiAccessible({ domain_ids: [] }, DOMAINS);
    expect(noDomain).toBe(0);
  });
});
