import fs from "node:fs";
import path from "node:path";
import {
  API_PATHS,
  ApiErrorEnvelopeSchema,
  CheesesError,
  type Concept,
  DEFAULT_DOMAIN_ID,
  type Relation,
  apiPathHelpers,
  normalizeTerm,
} from "@cheeses/shared";
import { describe, expect, it } from "vitest";
import { createTempVault } from "../../../../vitest.setup.js";
import { createApp } from "../../src/app.js";
import { parseConceptFile } from "../../src/core/loader-concepts.js";
import {
  validateBroaderAcyclic,
  validateRelationEndpoints,
} from "../../src/core/validator-relations.js";
import {
  validateConceptKnowledgeGranularity,
  validateProperties,
  validateRelationRationale,
  validateUniqueConceptNameInDomain,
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
    for (const invalidCase of [
      { summary: "", key_points: ["要点 1"] },
      { summary: "   ", key_points: ["要点 1"] },
      { summary: "字".repeat(141), key_points: ["要点 1"] },
      { summary: "合法简介", key_points: [] },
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

    // Pending confirm empty key_points -> 422
    const confirmNoPoints = await jsonRequest(app, "POST", API_PATHS.CONCEPTS_CONFIRM, {
      pending_key: pendingKey,
      name: "边界待确认概念",
      summary: "合法一句话简介",
      key_points: [],
    });
    expect(confirmNoPoints.status).toBe(422);
    ApiErrorEnvelopeSchema.parse(confirmNoPoints.json);

    // Confirm cleanly first, then test certified PATCH with missing summary / empty key_points
    const confirmed = await jsonRequest(app, "POST", API_PATHS.CONCEPTS_CONFIRM, {
      pending_key: pendingKey,
      name: "边界待确认概念",
      summary: "合法一句话简介",
      key_points: ["要点 1"],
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

    const patchEmptyPoints = await jsonRequest(
      app,
      "PATCH",
      apiPathHelpers.conceptById(concept.id),
      {
        name: "边界待确认概念",
        summary: "合法一句话简介",
        key_points: [],
        expected_file_sha256: file_sha256,
      },
    );
    expect(patchEmptyPoints.status).toBe(422);
    ApiErrorEnvelopeSchema.parse(patchEmptyPoints.json);
  });

  it("VAL-01 & VAL-05: rejects duplicate domain names, duplicate YAML property keys (with exact line), invalid spec_version, and hijacked reserved keys with 422/invalid", () => {
    const existing = new Map<string, Concept>([["c1", makeCertifiedConcept("c1", "Apache Kafka")]]);

    // VAL-01: case/whitespace-insensitive duplicate name in same domain -> 422
    try {
      validateUniqueConceptNameInDomain("  apache kafka ", [DEFAULT_DOMAIN_ID], existing.values());
      expect.unreachable("Expected duplicate concept name 422");
    } catch (err) {
      expect(err).toBeInstanceOf(CheesesError);
      expect((err as CheesesError).status).toBe(422);
    }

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
        validateBroaderAcyclic(existing, cyclicEdge);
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
});
