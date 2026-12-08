import crypto from "node:crypto";
import fs from "node:fs";
import {
  CheesesError,
  DEFAULT_AI_PREFERENCES,
  DEFAULT_DOMAIN_DESCRIPTION,
  DEFAULT_DOMAIN_ID,
  DEFAULT_DOMAIN_NAME,
  DEFAULT_RELATION_TYPE_DEFS,
  type DecisionsFile,
  DecisionsFileSchema,
  type OntologyFile,
  OntologyFileSchema,
  type RelationsFile,
  RelationsFileSchema,
  SPEC_VERSION,
  type SourcesFile,
  SourcesFileSchema,
} from "@cheeses/shared";
import type { z } from "zod";
import { assertPathInSandbox } from "../boot/sandbox.js";
import { parseStrictYaml } from "./loader-yaml.js";
import { validateMemberSourceDirs } from "./member-source-dirs.js";
import { validateAliasGlossaryDefs, validateConceptTypeDefs } from "./validator.js";

export function sha256Hex(content: string | Buffer): string {
  return `sha256:${crypto.createHash("sha256").update(content).digest("hex")}`;
}

export function createDefaultOntologyFile(): OntologyFile {
  return {
    spec_version: SPEC_VERSION,
    ontology_version: 1,
    domains: [
      {
        id: DEFAULT_DOMAIN_ID,
        name: DEFAULT_DOMAIN_NAME,
        description: DEFAULT_DOMAIN_DESCRIPTION,
        color: "sky",
        match_tags: [],
        linked_doc_ids: [],
        linked_dir_prefixes: [],
      },
    ],
    rules: [],
    // ADR-039 治理配置缺省空集（0.2 仅 ignore_paths 落行为；tags 归 M6、source_roots 归 1.1+）
    tags: [],
    source_roots: [],
    ignore_paths: [],
    relation_types: DEFAULT_RELATION_TYPE_DEFS.map((d) => ({ ...d })),
    // v3.0 M24（VAL-13）：可选概念类型注册表，新库默认空（未分类自由使用，零迁移）
    concept_types: [],
    // v3.1 M25（ADR-104 / VAL-17）：可选全局别名词典，新库默认空（旧库省略零迁移）
    alias_glossary: [],
    // 1.0 新增：AI 偏好可选块（省略时全部取默认值，契约 06 §2.1）
    ai_preferences: { ...DEFAULT_AI_PREFERENCES },
    // v1.3 新增（ADR-073）：独立访问策略块，新库默认全空 Fail-Closed
    access_policy: {
      ai_processing: { allowed_dir_prefixes: [], allowed_doc_ids: [] },
      mcp_exposure: { allowed_domain_ids: [] },
    },
  };
}

function createDefaultRelationsFile(): RelationsFile {
  return {
    spec_version: SPEC_VERSION,
    ontology_version: 1,
    relations: [],
  };
}

function createDefaultSourcesFile(): SourcesFile {
  return {
    spec_version: SPEC_VERSION,
    documents: [],
  };
}

export function createDefaultDecisionsFile(): DecisionsFile {
  return {
    spec_version: SPEC_VERSION,
    decisions: [],
  };
}

function loadOptionalTruthYaml<T>(
  libraryRealDir: string,
  relPath: string,
  schema: z.ZodType<T>,
  defaultFactory: () => T,
): { file: T; exists: boolean } {
  const absPath = assertPathInSandbox(libraryRealDir, relPath);
  if (!fs.existsSync(absPath)) {
    return { file: defaultFactory(), exists: false };
  }

  const rawText = fs.readFileSync(absPath, "utf8");
  const result = parseStrictYaml(rawText, schema, relPath, 0);
  if (!result.ok) {
    throw new CheesesError(
      422,
      result.code,
      `加载真身文件 ${relPath} 失败：${result.error.message}`,
      {
        details: [
          {
            file: result.error.file,
            line: result.error.line,
            column: result.error.column,
            field: result.error.field,
            message: result.error.message,
          },
        ],
        remediation: `请检查并修复 ${relPath} 中的格式错误后重试。`,
      },
    );
  }
  return { file: result.data, exists: true };
}

export function loadOntologyFile(libraryRealDir: string): { file: OntologyFile; exists: boolean } {
  const loaded = loadOptionalTruthYaml(
    libraryRealDir,
    "ontology/ontology.yaml",
    OntologyFileSchema,
    createDefaultOntologyFile,
  );
  // v3.0 M24（VAL-13）：concept_types 注册表加载期唯一性/非空硬校验（key 全表唯一）
  validateConceptTypeDefs(loaded.file.concept_types, "ontology/ontology.yaml");
  // v3.1 M25（VAL-17）：alias_glossary 全表加载期硬校验（canonical 唯一/别名撞名 422）
  validateAliasGlossaryDefs(loaded.file.alias_glossary, "ontology/ontology.yaml");
  if (loaded.file.member_source_dirs && loaded.file.member_source_dirs.length > 0) {
    return {
      exists: loaded.exists,
      file: {
        ...loaded.file,
        member_source_dirs: validateMemberSourceDirs(loaded.file.member_source_dirs),
      },
    };
  }
  return loaded;
}

export function loadRelationsFile(libraryRealDir: string): {
  file: RelationsFile;
  exists: boolean;
} {
  return loadOptionalTruthYaml(
    libraryRealDir,
    "ontology/relations.yaml",
    RelationsFileSchema,
    createDefaultRelationsFile,
  );
}

export function loadSourcesFile(libraryRealDir: string): { file: SourcesFile; exists: boolean } {
  return loadOptionalTruthYaml(
    libraryRealDir,
    "ontology/sources.yaml",
    SourcesFileSchema,
    createDefaultSourcesFile,
  );
}

export function loadDecisionsFile(libraryRealDir: string): {
  file: DecisionsFile;
  exists: boolean;
} {
  return loadOptionalTruthYaml(
    libraryRealDir,
    "ontology/decisions.yaml",
    DecisionsFileSchema,
    createDefaultDecisionsFile,
  );
}
