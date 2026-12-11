import fs from "node:fs";
import path from "node:path";
import {
  CheesesError,
  type Concept,
  DEFAULT_DOMAIN_ID,
  type Relation,
  acyclicRelationTypeKeys,
} from "@cheeses/shared";
import { describe, expect, it } from "vitest";
import { createTempVault } from "../../../../vitest.setup.js";
import {
  assertPathInSandbox,
  assertSourceFilePath,
  isExcludedSourceRelPath,
} from "../../src/boot/sandbox.js";
import { parseConceptFile } from "../../src/core/loader-concepts.js";
import {
  validateAcyclicRelation,
  validateRelationEndpoints,
} from "../../src/core/validator-relations.js";
import {
  findDuplicateConceptMatches,
  validateConceptKnowledgeGranularity,
  validateConceptNameNotEmpty,
  validateProperties,
  validateRelationRationale,
} from "../../src/core/validator.js";

/** 仅 BROADER 受控的最小关系类型集（模拟旧库缺省 defs，acyclic 缺省行为）。 */
const BROADER_ACYCLIC = acyclicRelationTypeKeys([]);

function makeCertifiedConcept(id: string, name: string, domainIds = [DEFAULT_DOMAIN_ID]): Concept {
  return {
    id,
    domain_ids: domainIds,
    name,
    aliases: [],
    summary: `${name} 的简介`,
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

describe("core/loader & validator & boot/sandbox", () => {
  it("marks duplicate YAML keys as format_status=invalid with exact file, line number, and field name", () => {
    const brokenMd = [
      "---", // line 1
      'spec_version: "1.0"', // line 2
      'id: "c-1"', // line 3
      "domain_ids:", // line 4
      `  - "${DEFAULT_DOMAIN_ID}"`, // line 5
      'name: "Kafka"', // line 6
      'name: "Duplicate Kafka"', // line 7 -> DUPLICATE_KEY
      'summary: "消息系统"', // line 8
      'certification: "certified"', // line 9
      "ontology_version: 1", // line 10
      "---",
      "",
      "# Kafka",
      "",
      "## 要点",
      "- 顺序写盘",
    ].join("\n");

    const loaded = parseConceptFile(brokenMd, "concepts/Kafka.md");
    expect(loaded.concept.format_status).toBe("invalid");
    expect(loaded.format_error).toBeDefined();
    expect(loaded.format_error?.file).toBe("concepts/Kafka.md");
    expect(loaded.format_error?.line).toBe(7);
    expect(loaded.format_error?.field).toBe("name");
  });

  it("marks malformed YAML syntax, unsupported spec_version, and hijacked reserved property keys as invalid with line numbers", () => {
    // 1. Broken YAML syntax
    const syntaxBroken = `---\nspec_version: "1.0"\nname: [unclosed\n---\n# Bad\n`;
    const r1 = parseConceptFile(syntaxBroken, "concepts/bad-syntax.md");
    expect(r1.concept.format_status).toBe("invalid");
    expect(r1.format_error?.file).toBe("concepts/bad-syntax.md");
    expect(r1.format_error?.line).toBeGreaterThanOrEqual(3);

    // 2. Unsupported spec_version
    const badVersion = [
      "---",
      'spec_version: "2.0"',
      'id: "c-2"',
      "domain_ids:",
      `  - "${DEFAULT_DOMAIN_ID}"`,
      'name: "Old"',
      'summary: "简介"',
      'certification: "certified"',
      "ontology_version: 1",
      "---",
      "# Old",
    ].join("\n");
    const r2 = parseConceptFile(badVersion, "concepts/bad-ver.md");
    expect(r2.concept.format_status).toBe("invalid");
    expect(r2.format_error?.line).toBe(2);
    expect(r2.format_error?.field).toBe("spec_version");

    // 3. Hijacked reserved key in properties
    const hijackedProp = [
      "---", // 1
      'spec_version: "1.0"', // 2
      'id: "c-3"', // 3
      "domain_ids:", // 4
      `  - "${DEFAULT_DOMAIN_ID}"`, // 5
      'name: "Hijack"', // 6
      'summary: "简介"', // 7
      'certification: "certified"', // 8
      "ontology_version: 1", // 9
      "properties:", // 10
      '  summary: "试图劫持保留键"', // 11
      "---",
      "# Hijack",
    ].join("\n");
    const r3 = parseConceptFile(hijackedProp, "concepts/hijack.md");
    expect(r3.concept.format_status).toBe("invalid");
    expect(r3.format_error?.line).toBe(11);
    expect(r3.format_error?.field).toBe("properties.summary");
  });

  it("VAL-02: rejects BROADER self-loop and cycles (A->B->A and A->B->C->A) with 422", () => {
    // Self-loop
    expect(() =>
      validateAcyclicRelation(
        [],
        {
          source_id: "A",
          target_id: "A",
          relation_type: "BROADER",
        },
        BROADER_ACYCLIC,
      ),
    ).toThrowError(CheesesError);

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

    // Direct 2-cycle B -> A
    try {
      validateAcyclicRelation(
        existing,
        {
          source_id: "B",
          target_id: "A",
          relation_type: "BROADER",
        },
        BROADER_ACYCLIC,
      );
      expect.unreachable("Should reject 2-cycle");
    } catch (err) {
      expect(err).toBeInstanceOf(CheesesError);
      expect((err as CheesesError).status).toBe(422);
    }

    // 3-cycle C -> A
    try {
      validateAcyclicRelation(
        existing,
        {
          source_id: "C",
          target_id: "A",
          relation_type: "BROADER",
        },
        BROADER_ACYCLIC,
      );
      expect.unreachable("Should reject 3-cycle");
    } catch (err) {
      expect(err).toBeInstanceOf(CheesesError);
      expect((err as CheesesError).status).toBe(422);
    }

    // Acyclic D -> A is allowed
    expect(() =>
      validateAcyclicRelation(
        existing,
        {
          source_id: "D",
          target_id: "A",
          relation_type: "BROADER",
        },
        BROADER_ACYCLIC,
      ),
    ).not.toThrow();

    // Non-BROADER reverse edge (e.g. CONTRASTS_WITH) is allowed
    expect(() =>
      validateAcyclicRelation(
        existing,
        {
          source_id: "B",
          target_id: "A",
          relation_type: "CONTRASTS_WITH",
        },
        BROADER_ACYCLIC,
      ),
    ).not.toThrow();
  });

  it("VAL-01 / VAL-03 / VAL-04 / VAL-05: rejects empty name, empty summary/key_points, pending endpoints, and reserved keys with 422 while returning soft warning for duplicate names (M6)", () => {
    const c1 = makeCertifiedConcept("c1", "Apache Kafka");
    const c2 = makeCertifiedConcept("c2", "死信队列");
    const map = new Map<string, Concept>([
      [c1.id, c1],
      [c2.id, c2],
    ]);

    // VAL-01: empty name still 422; duplicate name returns soft warning instead of 422 (ADR-038)
    expect(() => validateConceptNameNotEmpty("   ")).toThrowError(CheesesError);
    const dupWarn = findDuplicateConceptMatches({
      name: "  apache kafka ",
      domainIds: [DEFAULT_DOMAIN_ID],
      existingConcepts: map.values(),
    });
    expect(dupWarn?.existing_concepts).toHaveLength(1);
    expect(dupWarn?.existing_concepts[0]?.id).toBe("c1");
    expect(dupWarn?.existing_concepts[0]?.match_type).toBe("name");

    // VAL-03: missing summary / over 140 chars / empty key_points / empty rationale
    expect(() =>
      validateConceptKnowledgeGranularity({ summary: "   ", key_points: ["ok"] }),
    ).toThrowError(CheesesError);
    expect(() =>
      validateConceptKnowledgeGranularity({
        summary: "字".repeat(141),
        key_points: ["ok"],
      }),
    ).toThrowError(CheesesError);
    expect(() =>
      validateConceptKnowledgeGranularity({ summary: "正常简介", key_points: [] }),
    ).not.toThrow();
    expect(() =>
      validateConceptKnowledgeGranularity({ summary: "正常简介", key_points: ["   "] }),
    ).toThrowError(CheesesError);
    expect(() => validateRelationRationale("   ")).toThrowError(CheesesError);

    // VAL-04: missing or pending endpoint
    expect(() => validateRelationEndpoints("c1", "pending-id", "DEPENDS_ON", map)).toThrowError(
      CheesesError,
    );
    expect(() => validateRelationEndpoints("c1", "c1", "DEPENDS_ON", map)).toThrowError(
      CheesesError,
    );

    // VAL-05: reserved key hijacking
    expect(() => validateProperties({ id: "hacked" })).toThrowError(CheesesError);
    expect(() => validateProperties({ 通信协议: "TCP", 保留期: "7 天" })).not.toThrow();
  });

  it("boot/sandbox excludes product & hidden directories and blocks path traversal / symlink escapes with 403", () => {
    expect(isExcludedSourceRelPath("concepts/Kafka.md")).toBe(true);
    expect(isExcludedSourceRelPath("ontology/ontology.yaml")).toBe(true);
    expect(isExcludedSourceRelPath(".git/HEAD")).toBe(true);
    expect(isExcludedSourceRelPath(".obsidian/workspace.json")).toBe(true);
    expect(isExcludedSourceRelPath(".cheeses/cache.db")).toBe(true);
    expect(isExcludedSourceRelPath("notes/.hidden/secret.md")).toBe(true);
    expect(isExcludedSourceRelPath("notes/kafka.md")).toBe(false);

    const vault = createTempVault();
    const outside = createTempVault("cheeses-outside-");
    const outsideFile = path.join(outside.realDir, "secret.md");
    fs.writeFileSync(outsideFile, "# Secret", "utf8");

    // Traversal attack
    expect(() => assertPathInSandbox(vault.realDir, "../escape.md")).toThrowError(CheesesError);
    try {
      assertPathInSandbox(vault.realDir, "../escape.md");
    } catch (err) {
      expect((err as CheesesError).status).toBe(403);
    }

    // Symlink escape inside vault pointing outside
    const symlinkPath = path.join(vault.realDir, "evil-link.md");
    let symlinkCreated = false;
    try {
      fs.symlinkSync(outsideFile, symlinkPath);
      symlinkCreated = true;
    } catch (err) {
      // Windows 无管理员/开发者模式时文件 symlink 返 EPERM
      if (process.platform !== "win32" || (err as NodeJS.ErrnoException).code !== "EPERM") {
        throw err;
      }
    }
    if (symlinkCreated) {
      try {
        assertSourceFilePath(vault.realDir, "evil-link.md");
        expect.unreachable("Should block symlink escaping vault");
      } catch (err) {
        expect(err).toBeInstanceOf(CheesesError);
        expect((err as CheesesError).status).toBe(403);
      }
    }

    // Attempting to register file in concepts/
    try {
      assertSourceFilePath(vault.realDir, "concepts/Kafka.md");
      expect.unreachable("Should block concepts/ as source doc");
    } catch (err) {
      expect(err).toBeInstanceOf(CheesesError);
      expect((err as CheesesError).status).toBe(403);
    }
  });

  it("blocks Windows adversarial paths (drive-relative, UNC, device, ADS, reserved names, case-insensitive excluded dirs)", () => {
    const vault = createTempVault("cheeses-win-sandbox-");
    const adversarial = [
      "D:foo.md",
      "C:\\Windows\\System32\\drivers\\etc\\hosts",
      "\\\\server\\share\\secret.md",
      "//server/share/secret.md",
      "\\\\?\\C:\\secret.md",
      "notes/x.md:.md",
      "notes/a.md:Zone.Identifier",
      "CON.md",
      "notes/nul.md",
      "notes/COM1.md",
      "notes/LPT9.md",
      ".CHEESES/local-security.json",
      "CONCEPTS/Kafka.md",
      "ONTOLOGY/ontology.yaml",
    ];
    for (const candidate of adversarial) {
      expect(() => assertSourceFilePath(vault.realDir, candidate)).toThrowError(CheesesError);
    }

    // Backslash relative path normalizes cleanly to POSIX "/" inside vault
    fs.mkdirSync(path.join(vault.realDir, "notes/中文 目录"), { recursive: true });
    fs.writeFileSync(path.join(vault.realDir, "notes/中文 目录/test.md"), "# CRLF\r\n", "utf8");
    const ok = assertSourceFilePath(vault.realDir, "notes\\中文 目录\\test.md");
    expect(ok.relPath).toBe("notes/中文 目录/test.md");
  });
});
