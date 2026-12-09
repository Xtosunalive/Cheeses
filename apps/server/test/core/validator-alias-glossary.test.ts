import fs from "node:fs";
import path from "node:path";
import {
  type AliasGlossaryEntry,
  AliasGlossaryEntrySchema,
  CheesesError,
  DEFAULT_DOMAIN_ID,
} from "@cheeses/shared";
import { describe, expect, it } from "vitest";
import { createTempVault } from "../../../../vitest.setup.js";
import { loadOntologyFile } from "../../src/core/loader-truth.js";
import { validateAliasGlossaryDefs } from "../../src/core/validator.js";

/**
 * v3.1 M25 VAL-17 别名词典校验镜像测试（ADR-104，契约 06 §二）：合法表放行、
 * canonical 空白/重复 422、别名空/条内重复 422、别名与规范词撞名 422、全表超限 422；
 * ontology.yaml 加载期硬校验与旧库省略块零迁移。
 */

function capture(fn: () => void): CheesesError {
  try {
    fn();
  } catch (err) {
    return err as CheesesError;
  }
  throw new Error("expected fn to throw CheesesError");
}

function expectVal17(err: CheesesError, field: string): void {
  expect(err).toBeInstanceOf(CheesesError);
  expect(err.status).toBe(422);
  expect(err.code).toBe("VALIDATION_ERROR");
  expect(err.details?.some((d) => d.rule === "VAL-17" && d.field === field)).toBe(true);
}

const LEGAL: AliasGlossaryEntry[] = [
  { canonical: "Kafka", aliases: ["卡夫卡", "kafka 集群"] },
  { canonical: "死信队列", aliases: ["DLQ", "dead letter queue"], description: "消息系统规范词" },
];

function ontologyYaml(aliasGlossaryBlock?: string): string {
  return [
    'spec_version: "1.0"',
    "ontology_version: 1",
    "domains:",
    `  - id: "${DEFAULT_DOMAIN_ID}"`,
    '    name: "默认知识域"',
    '    description: "默认个人知识空间"',
    '    color: "sky"',
    "    match_tags: []",
    "    linked_doc_ids: []",
    "    linked_dir_prefixes: []",
    "rules: []",
    "tags: []",
    "source_roots: []",
    "ignore_paths: []",
    "relation_types:",
    '  - key: "BROADER"',
    '    display_name: "属于"',
    ...(aliasGlossaryBlock ? [aliasGlossaryBlock] : []),
  ].join("\n");
}

describe("VAL-17 别名词典全表校验（validator-alias-glossary）", () => {
  it("合法表（多规范词 + 多别名 + 描述）放行，且经 validator 桶导出可用", () => {
    expect(() => validateAliasGlossaryDefs(LEGAL)).not.toThrow();
    expect(() => validateAliasGlossaryDefs(LEGAL, "ontology/ontology.yaml")).not.toThrow();
  });

  it("canonical 空白 422（VAL-17 / alias_glossary.canonical）", () => {
    const err = capture(() => validateAliasGlossaryDefs([{ canonical: "   ", aliases: ["别名"] }]));
    expectVal17(err, "alias_glossary.canonical");
  });

  it("canonical 全表重复 422（VAL-17 / alias_glossary.canonical）", () => {
    const err = capture(() =>
      validateAliasGlossaryDefs([
        { canonical: "Kafka", aliases: ["卡夫卡"] },
        { canonical: " Kafka ", aliases: ["K8S 消息"] },
      ]),
    );
    expectVal17(err, "alias_glossary.canonical");
    expect(err.message).toContain("Kafka");
  });

  it("aliases 为空 / 含空白项 422（VAL-17 / alias_glossary.aliases）", () => {
    const empty = capture(() => validateAliasGlossaryDefs([{ canonical: "Kafka", aliases: [] }]));
    expectVal17(empty, "alias_glossary.aliases");

    const blank = capture(() =>
      validateAliasGlossaryDefs([{ canonical: "Kafka", aliases: ["卡夫卡", "   "] }]),
    );
    expectVal17(blank, "alias_glossary.aliases");
  });

  it("别名条内重复 422（VAL-17 / alias_glossary.aliases）", () => {
    const err = capture(() =>
      validateAliasGlossaryDefs([{ canonical: "Kafka", aliases: ["卡夫卡", " 卡夫卡 "] }]),
    );
    expectVal17(err, "alias_glossary.aliases");
    expect(err.message).toContain("条内重复");
  });

  it("别名与任何规范词撞名（含后置规范词）422（VAL-17 / alias_glossary.aliases）", () => {
    // 撞同表前置规范词
    const sameEntry = capture(() =>
      validateAliasGlossaryDefs([{ canonical: "Kafka", aliases: ["Kafka"] }]),
    );
    expectVal17(sameEntry, "alias_glossary.aliases");

    // 撞同表后置规范词（第一遍先收集全表 canonical，第二遍才校验别名）
    const laterCanonical = capture(() =>
      validateAliasGlossaryDefs([
        { canonical: "Kafka", aliases: ["死信队列"] },
        { canonical: "死信队列", aliases: ["消息堆积"] },
      ]),
    );
    expectVal17(laterCanonical, "alias_glossary.aliases");
    expect(laterCanonical.message).toContain("死信队列");

    // 终验裁决 #64 硬伤 4：normalizeTerm 同形判重——别名与异条 canonical 仅大小写差异亦拒
    const caseVariantCanonical = capture(() =>
      validateAliasGlossaryDefs([
        { canonical: "Kafka", aliases: ["卡夫卡"] },
        { canonical: "KAFKA 2", aliases: ["kafka"] },
      ]),
    );
    expectVal17(caseVariantCanonical, "alias_glossary.aliases");
  });

  it("normalizeTerm 同形判重：大小写/空白变体 canonical 与跨条同形别名一律 422（VAL-17）", () => {
    // canonical 仅大小写/空白差异 → 同形判重
    const variantCanonical = capture(() =>
      validateAliasGlossaryDefs([
        { canonical: "Kafka", aliases: ["卡夫卡"] },
        { canonical: "kafka", aliases: ["消息队列"] },
      ]),
    );
    expectVal17(variantCanonical, "alias_glossary.canonical");
    // 返工轮 2 报错人话化：点名既有词条（原文「同名（仅大小写/空白差异也算同一个词）」）
    expect(variantCanonical.message).toContain("同名");
    expect(variantCanonical.message).toContain("Kafka");

    // 跨条别名同形（召回链路单键静默覆盖）→ 全表双重去重拦截
    const crossEntryAlias = capture(() =>
      validateAliasGlossaryDefs([
        { canonical: "Kafka", aliases: ["卡夫卡"] },
        { canonical: "消息队列", aliases: ["卡夫卡"] },
      ]),
    );
    expectVal17(crossEntryAlias, "alias_glossary.aliases");
    // 返工轮 2 报错人话化：点名占用词条「Kafka」并指明解法
    expect(crossEntryAlias.message).toContain("已被词条「Kafka」占用");

    // 跨条别名仅大小写差异 → 同形拦截
    const crossEntryCaseVariant = capture(() =>
      validateAliasGlossaryDefs([
        { canonical: "Kafka", aliases: ["DLQ"] },
        { canonical: "死信队列", aliases: ["dlq"] },
      ]),
    );
    expectVal17(crossEntryCaseVariant, "alias_glossary.aliases");
  });

  it("全表超过 500 条 422（VAL-17 / alias_glossary）", () => {
    const oversized: AliasGlossaryEntry[] = Array.from({ length: 501 }, (_, i) => ({
      canonical: `规范词-${i}`,
      aliases: [`别名-${i}`],
    }));
    const err = capture(() => validateAliasGlossaryDefs(oversized));
    expectVal17(err, "alias_glossary");
    // 恰好 500 条放行
    expect(() => validateAliasGlossaryDefs(oversized.slice(0, 500))).not.toThrow();
  });

  it("AliasGlossaryEntrySchema 为 strictObject：未知键拒绝、合法条目放行", () => {
    expect(() => AliasGlossaryEntrySchema.parse(LEGAL[0])).not.toThrow();
    const parsed = AliasGlossaryEntrySchema.safeParse({ ...LEGAL[0], ghost_key: true });
    expect(parsed.success).toBe(false);
  });
});

describe("VAL-17 加载期硬校验（loader-truth / ontology.yaml）", () => {
  it("含 alias_glossary 的 ontology.yaml 经 loader 加载通过且条目生效", () => {
    const vault = createTempVault("cheeses-val17-loader-ok-");
    fs.mkdirSync(path.join(vault.realDir, "ontology"), { recursive: true });
    fs.writeFileSync(
      path.join(vault.realDir, "ontology/ontology.yaml"),
      ontologyYaml('alias_glossary:\n  - canonical: "Kafka"\n    aliases:\n      - "卡夫卡"'),
      "utf8",
    );
    const loaded = loadOntologyFile(vault.realDir);
    expect(loaded.exists).toBe(true);
    expect(loaded.file.alias_glossary).toEqual([{ canonical: "Kafka", aliases: ["卡夫卡"] }]);
    vault.cleanup();
  });

  it("旧库省略 alias_glossary 块解析为 []（零迁移零报错）", () => {
    const vault = createTempVault("cheeses-val17-loader-legacy-");
    fs.mkdirSync(path.join(vault.realDir, "ontology"), { recursive: true });
    fs.writeFileSync(path.join(vault.realDir, "ontology/ontology.yaml"), ontologyYaml(), "utf8");
    const loaded = loadOntologyFile(vault.realDir);
    expect(loaded.exists).toBe(true);
    expect(loaded.file.alias_glossary).toEqual([]);
    vault.cleanup();
  });

  it("真身内的非法表（canonical 重复）加载即 422 拒载", () => {
    const vault = createTempVault("cheeses-val17-loader-bad-");
    fs.mkdirSync(path.join(vault.realDir, "ontology"), { recursive: true });
    fs.writeFileSync(
      path.join(vault.realDir, "ontology/ontology.yaml"),
      ontologyYaml(
        'alias_glossary:\n  - canonical: "Kafka"\n    aliases:\n      - "卡夫卡"\n  - canonical: "Kafka"\n    aliases:\n      - "K8S 消息"',
      ),
      "utf8",
    );
    expect(() => loadOntologyFile(vault.realDir)).toThrowError(CheesesError);
    try {
      loadOntologyFile(vault.realDir);
    } catch (err) {
      expectVal17(err as CheesesError, "alias_glossary.canonical");
    }
    vault.cleanup();
  });
});
