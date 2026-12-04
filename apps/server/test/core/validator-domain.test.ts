import {
  CheesesError,
  type Concept,
  DEFAULT_DOMAIN_ID,
  type Domain,
  type Relation,
  acyclicRelationTypeKeys,
} from "@cheeses/shared";
import { describe, expect, it } from "vitest";
import {
  assertDefaultDomainNotDeleted,
  normalizeRelationTypeDefs,
  reassignOrphanConceptDomains,
  validateDomainNameUniqueness,
  validateDomainWrite,
  validateLinkedDirPrefixes,
  validateMatchTags,
} from "../../src/core/validator-domain.js";
import { validateAcyclicRelation } from "../../src/core/validator-relations.js";

/**
 * VAL-07 生长型逻辑知识域校验 + VAL-02 泛化（契约 06 §三，ADR-049）：
 * 默认域不可删（409）、域名唯一、match_tags 去重非空、linked_dir_prefixes 禁穿越/
 * 绝对路径/系统硬排除目录、孤儿概念回挂默认域、relation_types 必留 BROADER 且
 * acyclic 强制 true；VAL-02 对全部 acyclic:true 类型判环（旧库缺省兼容）。
 */

function makeDomain(id: string, name: string, overrides?: Partial<Domain>): Domain {
  return {
    id,
    name,
    color: "sky",
    ai_accessible: false,
    match_tags: [],
    linked_doc_ids: [],
    linked_dir_prefixes: [],
    ...overrides,
  };
}

function makeConcept(id: string, domainIds: string[]): Concept {
  return {
    id,
    domain_ids: domainIds,
    name: `概念 ${id}`,
    aliases: [],
    summary: `${id} 简介`,
    key_points: ["要点"],
    properties: {},
    tags: [],
    evidence: [],
    certification: "certified",
    format_status: "valid",
    note_path: `concepts/${id}.md`,
    lifecycle: "active",
    ontology_version: 1,
  };
}

function makeRelation(
  id: string,
  sourceId: string,
  targetId: string,
  relationType: string,
): Relation {
  return {
    id,
    source_id: sourceId,
    target_id: targetId,
    relation_type: relationType,
    rationale: "测试关系",
    evidence: [],
    assertion_origin: "explicit_human",
    certification: "certified",
    lifecycle: "active",
  };
}

describe("core/validator-domain (VAL-07, contract 06 §三)", () => {
  it("blocks deleting the default domain with 409 DEFAULT_DOMAIN_LOCKED", () => {
    expect(() => assertDefaultDomainNotDeleted(DEFAULT_DOMAIN_ID)).toThrowError(CheesesError);
    try {
      assertDefaultDomainNotDeleted(DEFAULT_DOMAIN_ID);
    } catch (err) {
      expect((err as CheesesError).status).toBe(409);
      expect((err as CheesesError).code).toBe("DEFAULT_DOMAIN_LOCKED");
    }
    expect(() => assertDefaultDomainNotDeleted("d-custom-1")).not.toThrow();
  });

  it("enforces domain name uniqueness (normalized) and composite write gate", () => {
    const domains = [makeDomain(DEFAULT_DOMAIN_ID, "默认知识域"), makeDomain("d-2", "工程笔记")];

    validateDomainNameUniqueness("读书笔记", domains);
    expect(() => validateDomainNameUniqueness("工程笔记", domains)).toThrowError(CheesesError);
    // 归一化唯一性：首尾空白折叠后同名仍拦截
    expect(() => validateDomainNameUniqueness("   工程笔记  ", domains)).toThrowError(CheesesError);
    expect(() => validateDomainNameUniqueness("工程 笔记", domains)).not.toThrow();
    expect(() => validateDomainNameUniqueness("工程笔记", domains, "d-2")).not.toThrow();

    expect(() =>
      validateDomainWrite(
        { id: "d-new", name: "读书笔记", match_tags: ["架构"], linked_dir_prefixes: ["notes"] },
        domains,
      ),
    ).not.toThrow();
    expect(() =>
      validateDomainWrite(
        { id: "d-new", name: "工程笔记", match_tags: [], linked_dir_prefixes: [] },
        domains,
      ),
    ).toThrowError(CheesesError);
  });

  it("validates match_tags: non-empty and deduplicated", () => {
    expect(() => validateMatchTags(["架构", "读书笔记"])).not.toThrow();
    expect(() => validateMatchTags(["架构", "  架构 "])).toThrowError(CheesesError);
    expect(() => validateMatchTags(["架构", ""])).toThrowError(CheesesError);
    expect(() => validateMatchTags(["架构", "ARCHITECTURE"])).not.toThrow(); // 不同标签不误伤
  });

  it("validates linked_dir_prefixes: blocks traversal, absolute paths, hidden and system-excluded dirs", () => {
    expect(() => validateLinkedDirPrefixes(["notes/arch", "读书/笔记"])).not.toThrow();
    expect(() => validateLinkedDirPrefixes(["../escape"])).toThrowError(CheesesError);
    expect(() => validateLinkedDirPrefixes(["notes/../../escape"])).toThrowError(CheesesError);
    expect(() => validateLinkedDirPrefixes(["/absolute/path"])).toThrowError(CheesesError);
    expect(() => validateLinkedDirPrefixes(["C:\\notes"])).toThrowError(CheesesError);
    expect(() => validateLinkedDirPrefixes(["concepts"])).toThrowError(CheesesError);
    expect(() => validateLinkedDirPrefixes(["notes/.obsidian"])).toThrowError(CheesesError);
    expect(() => validateLinkedDirPrefixes([".cheeses"])).toThrowError(CheesesError);
    expect(() => validateLinkedDirPrefixes([""])).toThrowError(CheesesError);
  });

  it("reassigns orphan concepts to the default domain when a custom domain is deleted", () => {
    const concepts = [
      makeConcept("c1", ["d-2"]),
      makeConcept("c2", ["d-2", DEFAULT_DOMAIN_ID]),
      makeConcept("c3", ["d-3"]),
    ];
    const updates = reassignOrphanConceptDomains(concepts, "d-2");
    expect(updates).toEqual([
      { id: "c1", domain_ids: [DEFAULT_DOMAIN_ID] },
      { id: "c2", domain_ids: [DEFAULT_DOMAIN_ID] },
    ]);
  });

  it("requires BROADER in relation_types, forces its acyclic=true, and rejects duplicate/custom keys", () => {
    const base = { key: "DEPENDS_ON", display_name: "依赖", acyclic: false, ai_candidate: true };
    const normalized = normalizeRelationTypeDefs([
      { key: "BROADER", display_name: "属于", acyclic: false, ai_candidate: true },
      base,
    ]);
    // BROADER 强制 acyclic=true（即使 YAML 显式写 false）
    expect(normalized[0]?.acyclic).toBe(true);
    expect(normalized[1]?.acyclic).toBe(false);

    expect(() => normalizeRelationTypeDefs([base])).toThrowError(CheesesError); // 缺 BROADER
    expect(() =>
      normalizeRelationTypeDefs([
        { key: "BROADER", display_name: "属于", acyclic: true, ai_candidate: true },
        { ...base },
        { ...base },
      ]),
    ).toThrowError(CheesesError); // key 重复
  });

  it("VAL-02 generalized: custom acyclic:true types are cycle-checked while acyclic:false types are not (legacy defaults compatible)", () => {
    const existing: Relation[] = [
      makeRelation("r1", "A", "B", "CAUSES"),
      makeRelation("r2", "B", "C", "CAUSES"),
    ];
    const customDefs = [
      { key: "BROADER", display_name: "属于", acyclic: true, ai_candidate: true },
      { key: "CAUSES", display_name: "导致", acyclic: true, ai_candidate: true },
      { key: "PAIRS_WITH", display_name: "配合", acyclic: false, ai_candidate: true },
    ];
    const controlled = acyclicRelationTypeKeys(customDefs);
    expect(controlled.has("BROADER")).toBe(true);
    expect(controlled.has("CAUSES")).toBe(true);
    expect(controlled.has("PAIRS_WITH")).toBe(false);

    // CAUSES 子图成环：C -> A 拦截
    expect(() =>
      validateAcyclicRelation(
        existing,
        { source_id: "C", target_id: "A", relation_type: "CAUSES" },
        controlled,
      ),
    ).toThrowError(CheesesError);
    // CAUSES 自指拦截
    expect(() =>
      validateAcyclicRelation(
        [],
        { source_id: "X", target_id: "X", relation_type: "CAUSES" },
        controlled,
      ),
    ).toThrowError(CheesesError);
    // 同样的边在 acyclic:false 类型上放行
    expect(() =>
      validateAcyclicRelation(
        existing.map((r) => ({ ...r, relation_type: "PAIRS_WITH" })),
        { source_id: "C", target_id: "A", relation_type: "PAIRS_WITH" },
        controlled,
      ),
    ).not.toThrow();

    // 旧库兼容：acyclic 缺省 false、BROADER 缺省强制 true、ai_candidate 缺省 true
    const legacyDefs = [
      { key: "BROADER", display_name: "属于" },
      { key: "PAIRS_WITH", display_name: "配合" },
    ];
    const legacyControlled = acyclicRelationTypeKeys(legacyDefs);
    expect(legacyControlled.has("BROADER")).toBe(true);
    expect(legacyControlled.has("PAIRS_WITH")).toBe(false);
  });
});
