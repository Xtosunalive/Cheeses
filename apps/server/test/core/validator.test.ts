import fs from "node:fs";
import path from "node:path";
import {
  API_PATHS,
  ApiErrorEnvelopeSchema,
  CheesesError,
  type Concept,
  DEFAULT_DOMAIN_ID,
  type Relation,
  type RelationTypeDef,
  acyclicRelationTypeKeys,
  apiPathHelpers,
  isShortEnglishTerm,
  normalizeTerm,
} from "@cheeses/shared";
import { describe, expect, it } from "vitest";
import { createTempVault } from "../../../../vitest.setup.js";
import { createApp } from "../../src/app.js";
import { parseConceptFile } from "../../src/core/loader-concepts.js";
import {
  validateAcyclicRelation,
  validateDedupeBatchNotAmbiguous,
  validateRelationEndpoints,
  validateRelationTypeForSuggestion,
  wouldCreateAcyclicCycle,
} from "../../src/core/validator-relations.js";
import {
  findDuplicateConceptMatches,
  isBlacklistedRelPath,
  matchesIgnorePath,
  normalizeIgnorePathPrefix,
  validateConceptKnowledgeGranularity,
  validateConceptNameNotEmpty,
  validateIgnorePathEntry,
  validateProperties,
  validateRelationRationale,
} from "../../src/core/validator.js";

function makeCertifiedConcept(id: string, name: string, domainIds = [DEFAULT_DOMAIN_ID]): Concept {
  return {
    id,
    domain_ids: domainIds,
    name,
    aliases: [],
    summary: `${name} 的一句话简介`,
    key_points: ["核心要点 1"],
    properties: {},
    tags: [],
    evidence: [],
    certification: "certified",
    format_status: "valid",
    note_path: `concepts/${name}.md`,
    lifecycle: "active",
    ontology_version: 1,
  };
}

async function jsonRequest(
  app: ReturnType<typeof createApp>["app"],
  method: string,
  urlPath: string,
  body?: unknown,
): Promise<{ status: number; json: unknown }> {
  const init: RequestInit = { method };
  if (body !== undefined) {
    init.headers = { "content-type": "application/json" };
    init.body = JSON.stringify(body);
  }
  const res = await app.request(urlPath, init);
  return { status: res.status, json: await res.json() };
}

describe("SPEC validator.test.ts (VAL-01 ~ VAL-05)", () => {
  it("VAL-03: returns 422 when pending confirm or certified save lacks summary, exceeds 140 chars, or has empty/over-5 key_points", async () => {
    // Unit-level validator assertions
    expect(() =>
      validateConceptKnowledgeGranularity({ summary: "合法简介", key_points: [] }),
    ).not.toThrow();
    for (const invalidCase of [
      { summary: "", key_points: ["要点 1"] },
      { summary: "   ", key_points: ["要点 1"] },
      { summary: "字".repeat(141), key_points: ["要点 1"] },
      { summary: "合法简介", key_points: ["   "] },
      { summary: "合法简介", key_points: ["1", "2", "3", "4", "5", "6"] },
    ]) {
      try {
        validateConceptKnowledgeGranularity(invalidCase);
        expect.unreachable("Expected 422 CheesesError");
      } catch (err) {
        expect(err).toBeInstanceOf(CheesesError);
        expect((err as CheesesError).status).toBe(422);
      }
    }

    // End-to-end HTTP route enforcement for both pending confirm and certified PATCH
    const vault = createTempVault();
    const noteAbs = path.join(vault.realDir, "notes/val.md");
    fs.mkdirSync(path.dirname(noteAbs), { recursive: true });
    fs.writeFileSync(noteAbs, "# 校验测试\n文中提及 [[边界待确认概念]]。\n", "utf8");

    const { app, services } = createApp({ libraryRealDir: vault.realDir });
    await services.system.initializeOnBoot();
    await jsonRequest(app, "POST", API_PATHS.LIBRARY_SCAN);

    const pendingKey = normalizeTerm("边界待确认概念");

    // Pending confirm missing summary -> 422
    const confirmNoSummary = await jsonRequest(app, "POST", API_PATHS.CONCEPTS_CONFIRM, {
      pending_key: pendingKey,
      name: "边界待确认概念",
      summary: "",
      key_points: ["要点 1"],
    });
    expect(confirmNoSummary.status).toBe(422);
    ApiErrorEnvelopeSchema.parse(confirmNoSummary.json);

    // Pending confirm blank key_points item -> 422
    const confirmBlankPoint = await jsonRequest(app, "POST", API_PATHS.CONCEPTS_CONFIRM, {
      pending_key: pendingKey,
      name: "边界待确认概念",
      summary: "合法一句话简介",
      key_points: ["   "],
    });
    expect(confirmBlankPoint.status).toBe(422);
    ApiErrorEnvelopeSchema.parse(confirmBlankPoint.json);

    // Confirm cleanly with empty key_points (0-5 optional), then test certified PATCH
    const confirmed = await jsonRequest(app, "POST", API_PATHS.CONCEPTS_CONFIRM, {
      pending_key: pendingKey,
      name: "边界待确认概念",
      summary: "合法一句话简介",
      key_points: [],
    });
    expect(confirmed.status).toBe(200);
    const { concept, file_sha256 } = confirmed.json as {
      concept: { id: string };
      file_sha256: string;
    };

    const patchNoSummary = await jsonRequest(app, "PATCH", apiPathHelpers.conceptById(concept.id), {
      name: "边界待确认概念",
      summary: "   ",
      key_points: ["要点 1"],
      expected_file_sha256: file_sha256,
    });
    expect(patchNoSummary.status).toBe(422);
    ApiErrorEnvelopeSchema.parse(patchNoSummary.json);

    const patchOverPoints = await jsonRequest(
      app,
      "PATCH",
      apiPathHelpers.conceptById(concept.id),
      {
        name: "边界待确认概念",
        summary: "合法一句话简介",
        key_points: ["1", "2", "3", "4", "5", "6"],
        expected_file_sha256: file_sha256,
      },
    );
    expect(patchOverPoints.status).toBe(422);
    ApiErrorEnvelopeSchema.parse(patchOverPoints.json);
  });

  it("VAL-01 & VAL-05: rejects empty name with 422, returns soft duplicate warning for homonyms (M6), and rejects duplicate YAML keys / invalid spec_version / hijacked reserved keys", () => {
    const existing = new Map<string, Concept>([["c1", makeCertifiedConcept("c1", "Apache Kafka")]]);

    // VAL-01: empty name -> 422
    expect(() => validateConceptNameNotEmpty("   ")).toThrowError(CheesesError);
    // VAL-01 (M6 ADR-038): case/whitespace-insensitive duplicate name -> soft warning (no throw)
    const warn = findDuplicateConceptMatches({
      name: "  apache kafka ",
      domainIds: [DEFAULT_DOMAIN_ID],
      existingConcepts: existing.values(),
    });
    expect(warn?.existing_concepts[0]).toMatchObject({
      id: "c1",
      name: "Apache Kafka",
      match_type: "name",
    });

    // VAL-05: reserved keys hijacked in properties -> 422
    for (const reservedKey of [
      "id",
      "spec_version",
      "name",
      "summary",
      "certification",
      "evidence",
    ]) {
      try {
        validateProperties({ [reservedKey]: "hijack" });
        expect.unreachable(`Expected reserved key ${reservedKey} to throw 422`);
      } catch (err) {
        expect(err).toBeInstanceOf(CheesesError);
        expect((err as CheesesError).status).toBe(422);
      }
    }

    // Duplicate property key inside concept frontmatter YAML -> invalid with exact file/line/field
    const duplicatePropMd = [
      "---", // 1
      'spec_version: "1.0"', // 2
      'id: "c-dup-prop"', // 3
      "domain_ids:", // 4
      `  - "${DEFAULT_DOMAIN_ID}"`, // 5
      'name: "重复属性测试"', // 6
      'summary: "简介"', // 7
      'certification: "certified"', // 8
      "ontology_version: 1", // 9
      "properties:", // 10
      '  协议: "TCP"', // 11
      '  协议: "HTTP"', // 12 -> duplicate property key
      "---",
      "# 重复属性测试",
    ].join("\n");
    const dupParsed = parseConceptFile(duplicatePropMd, "concepts/dup-prop.md");
    expect(dupParsed.concept.format_status).toBe("invalid");
    expect(dupParsed.format_error?.file).toBe("concepts/dup-prop.md");
    expect(dupParsed.format_error?.line).toBe(12);
    expect(dupParsed.format_error?.field).toBe("协议");

    // Unsupported spec_version -> invalid with exact line 2 and field spec_version
    const badSpecMd = [
      "---",
      'spec_version: "2.0"',
      'id: "c-bad-spec"',
      "domain_ids:",
      `  - "${DEFAULT_DOMAIN_ID}"`,
      'name: "非法版本"',
      'summary: "简介"',
      'certification: "certified"',
      "ontology_version: 1",
      "---",
      "# 非法版本",
    ].join("\n");
    const badSpecParsed = parseConceptFile(badSpecMd, "concepts/bad-spec.md");
    expect(badSpecParsed.concept.format_status).toBe("invalid");
    expect(badSpecParsed.format_error?.line).toBe(2);
    expect(badSpecParsed.format_error?.field).toBe("spec_version");
  });

  it("VAL-02 & VAL-04: rejects BROADER self-loop, 2-cycle, 3-cycle, empty rationale, and pending/missing relation endpoints with 422", () => {
    const concepts = new Map<string, Concept>([
      ["A", makeCertifiedConcept("A", "概念A")],
      ["B", makeCertifiedConcept("B", "概念B")],
      ["C", makeCertifiedConcept("C", "概念C")],
    ]);

    const existing: Relation[] = [
      {
        id: "r1",
        source_id: "A",
        target_id: "B",
        relation_type: "BROADER",
        rationale: "A 属于 B",
        evidence: [],
        assertion_origin: "explicit_human",
        certification: "certified",
        lifecycle: "active",
      },
      {
        id: "r2",
        source_id: "B",
        target_id: "C",
        relation_type: "BROADER",
        rationale: "B 属于 C",
        evidence: [],
        assertion_origin: "explicit_human",
        certification: "certified",
        lifecycle: "active",
      },
    ];

    // Self-loop, 2-cycle, 3-cycle all throw 422
    for (const cyclicEdge of [
      { source_id: "A", target_id: "A", relation_type: "BROADER" as const },
      { source_id: "B", target_id: "A", relation_type: "BROADER" as const },
      { source_id: "C", target_id: "A", relation_type: "BROADER" as const },
    ]) {
      try {
        validateAcyclicRelation(existing, cyclicEdge, acyclicRelationTypeKeys([]));
        expect.unreachable("Expected BROADER cycle 422");
      } catch (err) {
        expect(err).toBeInstanceOf(CheesesError);
        expect((err as CheesesError).status).toBe(422);
      }
    }

    // Missing rationale -> 422
    try {
      validateRelationRationale("   ");
      expect.unreachable("Expected rationale 422");
    } catch (err) {
      expect(err).toBeInstanceOf(CheesesError);
      expect((err as CheesesError).status).toBe(422);
    }

    // Pending / missing endpoint or self-reference -> 422
    for (const [src, tgt] of [
      ["A", "pending:未确认词"],
      ["A", "A"],
      ["nonexistent", "B"],
    ]) {
      try {
        validateRelationEndpoints(src!, tgt!, "DEPENDS_ON", concepts, existing);
        expect.unreachable("Expected invalid endpoint 422");
      } catch (err) {
        expect(err).toBeInstanceOf(CheesesError);
        expect((err as CheesesError).status).toBe(422);
      }
    }
  });

  it("VAL-06: rejects .. traversal, system hard-excluded dirs, and hidden segments in ignore_paths; accepts normal & nested prefixes", () => {
    // `..` 穿越（含首段、中段、posix 反斜杠变体）-> 422
    for (const traversal of [
      "../escape",
      "notes/../secrets",
      "..\\win-traversal",
      "a/b/../../../c",
    ]) {
      try {
        validateIgnorePathEntry({ source_root: "default", path_prefix: traversal });
        expect.unreachable(`Expected .. traversal 422 for "${traversal}"`);
      } catch (err) {
        expect(err).toBeInstanceOf(CheesesError);
        expect((err as CheesesError).status).toBe(422);
        expect((err as CheesesError).code).toBe("VALIDATION_ERROR");
      }
    }

    // 覆盖系统硬排除目录（concepts / ontology / .git / .obsidian / .cheeses）-> 422
    for (const systemDir of [
      "ontology",
      "ontology/sub",
      "concepts",
      ".git",
      ".obsidian",
      ".cheeses",
    ]) {
      try {
        validateIgnorePathEntry({ source_root: "default", path_prefix: systemDir });
        expect.unreachable(`Expected system dir 422 for "${systemDir}"`);
      } catch (err) {
        expect(err).toBeInstanceOf(CheesesError);
        expect((err as CheesesError).status).toBe(422);
      }
    }

    // 任意 `.` 开头段（含中段隐藏目录）-> 422
    try {
      validateIgnorePathEntry({ source_root: "default", path_prefix: "notes/.hidden" });
      expect.unreachable("Expected hidden segment 422");
    } catch (err) {
      expect(err).toBeInstanceOf(CheesesError);
      expect((err as CheesesError).status).toBe(422);
    }

    // 规范化后为空 -> 422
    try {
      validateIgnorePathEntry({ source_root: "default", path_prefix: "  /  " });
      expect.unreachable("Expected empty prefix 422");
    } catch (err) {
      expect(err).toBeInstanceOf(CheesesError);
      expect((err as CheesesError).status).toBe(422);
    }

    // 引用未知文档源（default 之外且未在 sourceRoots 定义）-> 422
    try {
      validateIgnorePathEntry({ source_root: "ext-notes", path_prefix: "drafts" }, [
        { id: "other-root" },
      ]);
      expect.unreachable("Expected unknown source_root 422");
    } catch (err) {
      expect(err).toBeInstanceOf(CheesesError);
      expect((err as CheesesError).status).toBe(422);
    }

    // 正常前缀：单段 archive（含尾斜杠自动规范）与嵌套 a/b/ 均通过；已定义外部源通过
    expect(() =>
      validateIgnorePathEntry({ source_root: "default", path_prefix: "archive/" }),
    ).not.toThrow();
    expect(() =>
      validateIgnorePathEntry({ source_root: "default", path_prefix: "a/b/" }),
    ).not.toThrow();
    expect(() =>
      validateIgnorePathEntry({ source_root: "ext-notes", path_prefix: "drafts" }, [
        { id: "ext-notes" },
      ]),
    ).not.toThrow();

    // 纯函数直验：posix 规范化与精确边界前缀匹配
    expect(normalizeIgnorePathPrefix(" archive/ ")).toBe("archive");
    expect(normalizeIgnorePathPrefix("./notes/tmp/")).toBe("notes/tmp");
    expect(normalizeIgnorePathPrefix("a\\b\\c")).toBe("a/b/c");
    expect(normalizeIgnorePathPrefix("/lead/")).toBe("lead");
    try {
      normalizeIgnorePathPrefix("notes/../top");
      expect.unreachable("Expected .. traversal 422 in normalize");
    } catch (err) {
      expect((err as CheesesError).status).toBe(422);
    }

    expect(matchesIgnorePath("archive", "archive")).toBe(true);
    expect(matchesIgnorePath("archive/old.md", "archive")).toBe(true);
    expect(matchesIgnorePath("archive/deep/x.md", "archive")).toBe(true);
    expect(matchesIgnorePath("archives/a.md", "archive")).toBe(false);
    expect(matchesIgnorePath("archive/old-copy.md", "archive/old")).toBe(false);
    expect(matchesIgnorePath("notes/a.md", "archive")).toBe(false);
    expect(matchesIgnorePath("a.md", "")).toBe(false);

    // isBlacklistedRelPath：default 源条目命中；非 default 源条目对主库文档不生效
    expect(
      isBlacklistedRelPath("archive/old.md", [
        { source_root: "default", path_prefix: "archive" },
        { source_root: "ext-notes", path_prefix: "notes" },
      ]),
    ).toBe(true);
    expect(
      isBlacklistedRelPath("notes/live.md", [
        { source_root: "default", path_prefix: "archive" },
        { source_root: "ext-notes", path_prefix: "notes" },
      ]),
    ).toBe(false);
    expect(isBlacklistedRelPath("archive/old.md", [])).toBe(false);
  });
});

// --- v3.0 M23（VAL-14 / VAL-15 / 纯只读判环辅助）---

describe("SPEC validator.test.ts (v3.0 VAL-14 / VAL-15)", () => {
  const acyclicKeys = new Set(["BROADER"]);

  it("VAL-14: validateDedupeBatchNotAmbiguous passes clean batch and throws 422 with VAL-14 rule on any ambiguous item", () => {
    // 全非歧义：直行放行
    expect(() =>
      validateDedupeBatchNotAmbiguous([
        { fingerprint: "dedupe:a|b", ambiguous: false, ambiguity_reasons: [] },
        { fingerprint: "dedupe:c|d", ambiguous: false, ambiguity_reasons: [] },
      ]),
    ).not.toThrow();

    // 含歧义项（短英文词 / 跨域）：整批拦截 422 且逐项列出 rule=VAL-14
    try {
      validateDedupeBatchNotAmbiguous([
        { fingerprint: "dedupe:a|b", ambiguous: false, ambiguity_reasons: [] },
        {
          fingerprint: "dedupe:sql|structured-query",
          ambiguous: true,
          ambiguity_reasons: ["short_english_term"],
        },
        {
          fingerprint: "dedupe:e|f",
          ambiguous: true,
          ambiguity_reasons: ["cross_domain"],
        },
      ]);
      expect.unreachable("Expected 422 CheesesError for ambiguous batch");
    } catch (err) {
      expect(err).toBeInstanceOf(CheesesError);
      const cheeseErr = err as CheesesError;
      expect(cheeseErr.status).toBe(422);
      expect(cheeseErr.toEnvelope().error.details?.every((d) => d.rule === "VAL-14")).toBe(true);
      expect(cheeseErr.toEnvelope().error.details?.length).toBe(2);
    }
  });

  it("VAL-15: validateRelationTypeForSuggestion rejects unregistered and ai_candidate:false types with 422", () => {
    const defs: RelationTypeDef[] = [
      { key: "BROADER", display_name: "上位", acyclic: true, ai_candidate: true },
      { key: "RELATED_TO", display_name: "相关", acyclic: false, ai_candidate: false },
    ];
    // 已注册且 ai_candidate=true：放行
    expect(() => validateRelationTypeForSuggestion("BROADER", defs)).not.toThrow();
    // ai_candidate=false：422
    try {
      validateRelationTypeForSuggestion("RELATED_TO", defs);
      expect.unreachable("Expected 422 for ai_candidate=false type");
    } catch (err) {
      expect(err).toBeInstanceOf(CheesesError);
      expect((err as CheesesError).status).toBe(422);
      expect((err as CheesesError).toEnvelope().error.details?.[0]?.rule).toBe("VAL-15");
    }
    // 未注册：422
    try {
      validateRelationTypeForSuggestion("NOT_REGISTERED", defs);
      expect.unreachable("Expected 422 for unregistered type");
    } catch (err) {
      expect(err).toBeInstanceOf(CheesesError);
      expect((err as CheesesError).status).toBe(422);
      expect((err as CheesesError).toEnvelope().error.details?.[0]?.rule).toBe("VAL-15");
    }
  });

  it("wouldCreateAcyclicCycle stays pure: detects self/cycle only for acyclic types and ignores uncontrolled types", () => {
    const existing: Relation[] = [
      {
        id: "r1",
        source_id: "a",
        target_id: "b",
        relation_type: "BROADER",
        rationale: "seed",
        evidence: [],
        assertion_origin: "explicit_human",
        certification: "certified",
        lifecycle: "active",
        ontology_version: 1,
      },
      {
        id: "r2",
        source_id: "b",
        target_id: "c",
        relation_type: "BROADER",
        rationale: "seed",
        evidence: [],
        assertion_origin: "explicit_human",
        certification: "certified",
        lifecycle: "active",
        ontology_version: 1,
      },
    ];
    // 自指：受控类型成环
    expect(
      wouldCreateAcyclicCycle(
        existing,
        { source_id: "x", target_id: "x", relation_type: "BROADER" },
        acyclicKeys,
      ),
    ).toBe(true);
    // b->a 闭环：成环
    expect(
      wouldCreateAcyclicCycle(
        existing,
        { source_id: "c", target_id: "a", relation_type: "BROADER" },
        acyclicKeys,
      ),
    ).toBe(true);
    // a->c 顺向：不成环
    expect(
      wouldCreateAcyclicCycle(
        existing,
        { source_id: "a", target_id: "c", relation_type: "BROADER" },
        acyclicKeys,
      ),
    ).toBe(false);
    // 非受控类型：一律不判环（含自指）
    expect(
      wouldCreateAcyclicCycle(
        existing,
        { source_id: "x", target_id: "x", relation_type: "RELATED_TO" },
        acyclicKeys,
      ),
    ).toBe(false);
  });

  it("isShortEnglishTerm flags len<=3 ascii words with a letter only", () => {
    expect(isShortEnglishTerm("AI")).toBe(true);
    expect(isShortEnglishTerm(" sql ")).toBe(true);
    expect(isShortEnglishTerm("K8s")).toBe(true);
    expect(isShortEnglishTerm("R2D")).toBe(true);
    expect(isShortEnglishTerm("ABCD")).toBe(false);
    expect(isShortEnglishTerm("数据库")).toBe(false);
    expect(isShortEnglishTerm("123")).toBe(false);
    expect(isShortEnglishTerm("")).toBe(false);
  });
});
