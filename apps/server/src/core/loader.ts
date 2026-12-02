import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import {
  CheesesError,
  type Concept,
  type ConceptFrontmatter,
  ConceptFrontmatterSchema,
  DEFAULT_DOMAIN_DESCRIPTION,
  DEFAULT_DOMAIN_ID,
  DEFAULT_DOMAIN_NAME,
  DEFAULT_RELATION_TYPE_DEFS,
  type DecisionsFile,
  DecisionsFileSchema,
  type FormatError,
  type OntologyFile,
  OntologyFileSchema,
  RESERVED_CONCEPT_KEY_SET,
  type RelationsFile,
  RelationsFileSchema,
  SPEC_VERSION,
  type SourcesFile,
  SourcesFileSchema,
} from "@cheeses/shared";
import {
  type Document,
  LineCounter,
  isAlias,
  isMap,
  isNode,
  isPair,
  isScalar,
  parseDocument,
  stringify as stringifyYaml,
  visit,
} from "yaml";
import type { z } from "zod";
import { assertPathInSandbox } from "../boot/sandbox.js";
import { extractKeyPointsAndFreeBody, splitMarkdownFrontmatter } from "./block-patcher.js";

export interface LoadedConceptRecord {
  readonly concept: Concept;
  readonly file_sha256: string;
  readonly free_body_markdown: string;
  readonly format_error?: FormatError;
  readonly has_key_points_heading: boolean;
}

export type StrictYamlParseResult<T> =
  | { readonly ok: true; readonly data: T; readonly doc: Document }
  | {
      readonly ok: false;
      readonly error: FormatError;
      readonly code: "VALIDATION_ERROR" | "UNSUPPORTED_SPEC_VERSION";
      readonly doc?: Document;
    };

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
        ai_accessible: false,
      },
    ],
    rules: [],
    relation_types: DEFAULT_RELATION_TYPE_DEFS.map((d) => ({ ...d })),
  };
}

export function createDefaultRelationsFile(ontologyVersion = 1): RelationsFile {
  return {
    spec_version: SPEC_VERSION,
    ontology_version: ontologyVersion,
    relations: [],
  };
}

export function createDefaultSourcesFile(): SourcesFile {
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

function findKeyLineInMap(
  doc: Document,
  pathSegments: readonly (string | number)[],
  lineCounter: LineCounter,
  lineOffset: number,
): { line?: number; column?: number } {
  if (pathSegments.length === 0) {
    return { line: 1 + lineOffset, column: 1 };
  }

  // First try looking up the parent map to get the exact pair key range (useful for unrecognized keys or scalar keys)
  const parentPath = pathSegments.slice(0, -1);
  const lastSegment = pathSegments[pathSegments.length - 1];
  const parentNode = parentPath.length === 0 ? doc.contents : doc.getIn(parentPath, true);
  if (isMap(parentNode) && typeof lastSegment === "string") {
    for (const item of parentNode.items) {
      if (isPair(item) && isScalar(item.key) && String(item.key.value) === lastSegment) {
        const range = item.key.range;
        if (range) {
          const pos = lineCounter.linePos(range[0]);
          return { line: pos.line + lineOffset, column: pos.col };
        }
      }
    }
  }

  const node = doc.getIn(pathSegments, true);
  if (isNode(node) && node.range) {
    const pos = lineCounter.linePos(node.range[0]);
    return { line: pos.line + lineOffset, column: pos.col };
  }

  return {};
}

function extractDuplicateKeyField(message: string): string | undefined {
  const match = /Map keys must be unique(?:.*?:\s*([^\s,]+))?/i.exec(message);
  if (match?.[1]) {
    return match[1];
  }
  return undefined;
}

/**
 * Strictly parses a YAML string using eemeli/yaml (`uniqueKeys: true`), rejects anchors/aliases,
 * checks `spec_version === "1.0"`, and validates against the given Zod `.strict()` schema.
 * Always reports exact file path, 1-based line number, field name, and human-readable reason.
 */
export function parseStrictYaml<T>(
  rawText: string,
  schema: z.ZodType<T, z.ZodTypeDef, unknown>,
  relFilePath: string,
  lineOffset = 0,
): StrictYamlParseResult<T> {
  const lineCounter = new LineCounter();
  const doc = parseDocument(rawText, {
    uniqueKeys: true,
    merge: false,
    lineCounter,
  });

  if (doc.errors.length > 0) {
    const firstErr = doc.errors[0]!;
    const rawLine = firstErr.linePos?.[0]?.line;
    const rawCol = firstErr.linePos?.[0]?.col;
    const line = rawLine !== undefined ? rawLine + lineOffset : undefined;
    let field: string | undefined;

    if (firstErr.code === "DUPLICATE_KEY") {
      // Extract the duplicate key text directly from the source line when possible
      if (rawLine !== undefined) {
        const srcLine = rawText.split(/\r?\n/)[rawLine - 1] ?? "";
        const keyMatch = /^\s*(?:-\s*)?["']?([^"':#\s][^:'"#]*?)["']?\s*:/.exec(srcLine);
        if (keyMatch?.[1]) {
          field = keyMatch[1].trim();
        }
      }
      field = field ?? extractDuplicateKeyField(firstErr.message);
    }

    return {
      ok: false,
      code: "VALIDATION_ERROR",
      doc,
      error: {
        file: relFilePath,
        ...(line !== undefined ? { line } : {}),
        ...(rawCol !== undefined ? { column: rawCol } : {}),
        ...(field ? { field } : {}),
        message:
          firstErr.code === "DUPLICATE_KEY"
            ? `YAML 存在重复键${field ? ` "${field}"` : ""}：${firstErr.message}`
            : `YAML 语法错误：${firstErr.message}`,
      },
    };
  }

  // Reject YAML anchors and aliases (spec §05: 拒绝 YAML 锚点/别名)
  let anchorOrAliasError: FormatError | null = null;
  visit(doc, {
    Alias(_key, node) {
      const pos = node.range ? lineCounter.linePos(node.range[0]) : undefined;
      anchorOrAliasError = {
        file: relFilePath,
        ...(pos ? { line: pos.line + lineOffset, column: pos.col } : {}),
        message: `禁止使用 YAML 别名（*${node.source}）`,
      };
      return visit.BREAK;
    },
    Node(_key, node) {
      if (!isAlias(node) && "anchor" in node && node.anchor) {
        const pos = node.range ? lineCounter.linePos(node.range[0]) : undefined;
        anchorOrAliasError = {
          file: relFilePath,
          ...(pos ? { line: pos.line + lineOffset, column: pos.col } : {}),
          message: `禁止使用 YAML 锚点（&${String(node.anchor)}）`,
        };
        return visit.BREAK;
      }
      return undefined;
    },
  });

  if (anchorOrAliasError) {
    return {
      ok: false,
      code: "VALIDATION_ERROR",
      doc,
      error: anchorOrAliasError,
    };
  }

  const jsValue: unknown = doc.toJS({ maxAliasCount: 0 });

  if (typeof jsValue !== "object" || jsValue === null || Array.isArray(jsValue)) {
    return {
      ok: false,
      code: "VALIDATION_ERROR",
      doc,
      error: {
        file: relFilePath,
        line: 1 + lineOffset,
        message: "YAML 根节点必须为键值对象（mapping）",
      },
    };
  }

  // Explicit spec_version check before full schema check
  const record = jsValue as Record<string, unknown>;
  if (record.spec_version !== SPEC_VERSION) {
    const loc = findKeyLineInMap(doc, ["spec_version"], lineCounter, lineOffset);
    return {
      ok: false,
      code: "UNSUPPORTED_SPEC_VERSION",
      doc,
      error: {
        file: relFilePath,
        ...(loc.line !== undefined ? { line: loc.line } : { line: 1 + lineOffset }),
        ...(loc.column !== undefined ? { column: loc.column } : {}),
        field: "spec_version",
        message:
          record.spec_version === undefined
            ? `缺少必填字段 spec_version（必须为 "${SPEC_VERSION}"）`
            : `不支持的 spec_version "${String(record.spec_version)}"（仅支持 "${SPEC_VERSION}"）`,
      },
    };
  }

  const parsed = schema.safeParse(jsValue);
  if (!parsed.success) {
    const firstIssue = parsed.error.issues[0]!;
    let lookupPath: (string | number)[] = [...firstIssue.path];
    let field = firstIssue.path.map(String).join(".");

    if (firstIssue.code === "unrecognized_keys" && firstIssue.keys.length > 0) {
      const badKey = firstIssue.keys[0]!;
      lookupPath = [...firstIssue.path, badKey];
      field = field ? `${field}.${badKey}` : badKey;
    }

    const loc = findKeyLineInMap(doc, lookupPath, lineCounter, lineOffset);
    return {
      ok: false,
      code: "VALIDATION_ERROR",
      doc,
      error: {
        file: relFilePath,
        ...(loc.line !== undefined ? { line: loc.line } : {}),
        ...(loc.column !== undefined ? { column: loc.column } : {}),
        ...(field ? { field } : {}),
        message:
          firstIssue.code === "unrecognized_keys"
            ? `存在未定义的非法键 "${firstIssue.keys.join(", ")}"`
            : firstIssue.message,
      },
    };
  }

  return { ok: true, data: parsed.data, doc };
}

function loadOptionalTruthYaml<T>(
  libraryRealDir: string,
  relPath: string,
  schema: z.ZodType<T, z.ZodTypeDef, unknown>,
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
  return loadOptionalTruthYaml(
    libraryRealDir,
    "ontology/ontology.yaml",
    OntologyFileSchema,
    createDefaultOntologyFile,
  );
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

function bestEffortExtractString(raw: string, key: string): string | undefined {
  const re = new RegExp(`^${key}\\s*:\\s*["']?([^"'\\r\\n#]+?)["']?\\s*$`, "m");
  const match = re.exec(raw);
  return match?.[1]?.trim();
}

function buildInvalidConceptRecord(
  relPath: string,
  fileSha256: string,
  rawFrontmatter: string,
  freeBody: string,
  keyPoints: string[],
  hasKeyPointsHeading: boolean,
  formatError: FormatError,
): LoadedConceptRecord {
  const fallbackName =
    bestEffortExtractString(rawFrontmatter, "name") ??
    path.basename(relPath, path.extname(relPath));
  const fallbackId = bestEffortExtractString(rawFrontmatter, "id") ?? `invalid:${relPath}`;

  return {
    concept: {
      id: fallbackId,
      domain_ids: [DEFAULT_DOMAIN_ID],
      name: fallbackName,
      aliases: [],
      summary: "",
      key_points: keyPoints,
      properties: {},
      tags: [],
      evidence: [],
      certification: "certified",
      format_status: "invalid",
      note_path: relPath,
      lifecycle: "active",
      ontology_version: 0,
    },
    file_sha256: fileSha256,
    free_body_markdown: freeBody,
    format_error: formatError,
    has_key_points_heading: hasKeyPointsHeading,
  };
}

/**
 * Parses a single `concepts/<slug>.md` file.
 * Never throws or silently drops malformed files: syntax errors, duplicate keys,
 * unsupported spec_version, or hijacked reserved property keys are captured with
 * exact file, line, field, and message and flagged `format_status: "invalid"`.
 */
export function parseConceptFile(rawText: string, relPath: string): LoadedConceptRecord {
  const fileSha256 = sha256Hex(rawText);
  const split = splitMarkdownFrontmatter(rawText);
  const extracted = extractKeyPointsAndFreeBody(split.bodyRaw);

  if (!split.hasFrontmatter) {
    return buildInvalidConceptRecord(
      relPath,
      fileSha256,
      "",
      extracted.freeBody,
      extracted.keyPoints,
      extracted.hasKeyPointsHeading,
      {
        file: relPath,
        line: 1,
        message: "概念页缺少合法的 YAML frontmatter（必须以 --- 开头并闭合）",
      },
    );
  }

  const lineOffset = split.frontmatterStartLine - 1;
  const parsed = parseStrictYaml(
    split.frontmatterRaw,
    ConceptFrontmatterSchema,
    relPath,
    lineOffset,
  );
  if (!parsed.ok) {
    return buildInvalidConceptRecord(
      relPath,
      fileSha256,
      split.frontmatterRaw,
      extracted.freeBody,
      extracted.keyPoints,
      extracted.hasKeyPointsHeading,
      parsed.error,
    );
  }

  // VAL-05: Ensure free properties do not hijack any system reserved keys
  const lineCounter = new LineCounter();
  const astDoc = parseDocument(split.frontmatterRaw, { uniqueKeys: true, lineCounter });
  for (const propKey of Object.keys(parsed.data.properties)) {
    const normalizedPropKey = propKey.trim().toLowerCase();
    if (RESERVED_CONCEPT_KEY_SET.has(normalizedPropKey)) {
      const loc = findKeyLineInMap(astDoc, ["properties", propKey], lineCounter, lineOffset);
      return buildInvalidConceptRecord(
        relPath,
        fileSha256,
        split.frontmatterRaw,
        extracted.freeBody,
        extracted.keyPoints,
        extracted.hasKeyPointsHeading,
        {
          file: relPath,
          ...(loc.line !== undefined ? { line: loc.line } : {}),
          ...(loc.column !== undefined ? { column: loc.column } : {}),
          field: `properties.${propKey}`,
          message: `自由属性禁止劫持系统保留键 "${propKey}"`,
        },
      );
    }
  }

  const fm = parsed.data;
  const concept: Concept = {
    id: fm.id,
    domain_ids: fm.domain_ids,
    name: fm.name,
    aliases: fm.aliases,
    summary: fm.summary,
    key_points: extracted.keyPoints,
    properties: fm.properties,
    tags: fm.tags,
    evidence: fm.evidence,
    certification: fm.certification,
    format_status: "valid",
    note_path: relPath,
    lifecycle: fm.lifecycle ?? "active",
    ontology_version: fm.ontology_version,
  };

  return {
    concept,
    file_sha256: fileSha256,
    free_body_markdown: extracted.freeBody,
    has_key_points_heading: extracted.hasKeyPointsHeading,
  };
}

/**
 * Loads all Markdown concept pages under `concepts/`.
 * Returns an empty array if `concepts/` does not exist yet.
 */
export function loadAllConcepts(libraryRealDir: string): LoadedConceptRecord[] {
  const conceptsDir = assertPathInSandbox(libraryRealDir, "concepts");
  if (!fs.existsSync(conceptsDir)) {
    return [];
  }

  const stat = fs.statSync(conceptsDir);
  if (!stat.isDirectory()) {
    throw new CheesesError(500, "CONFIG_ERROR", "concepts 路径不是目录，无法加载概念页。");
  }

  const entries = fs
    .readdirSync(conceptsDir, { withFileTypes: true })
    .filter((entry) => entry.isFile() && entry.name.toLowerCase().endsWith(".md"))
    .sort((a, b) => a.name.localeCompare(b.name));

  const results: LoadedConceptRecord[] = [];
  for (const entry of entries) {
    const relPath = `concepts/${entry.name}`;
    const absPath = assertPathInSandbox(libraryRealDir, relPath);
    const raw = fs.readFileSync(absPath, "utf8");
    results.push(parseConceptFile(raw, relPath));
  }
  return results;
}

/**
 * Serializes a YAML truth file consistently.
 */
export function serializeYamlFile(data: unknown): string {
  return stringifyYaml(data, { lineWidth: 0 });
}

/**
 * Serializes a concept page from structured frontmatter and body markdown.
 */
export function serializeConceptMarkdown(
  frontmatter: ConceptFrontmatter,
  bodyMarkdown: string,
): string {
  // Construct ordered frontmatter object matching docs/03 §5.3 template
  const ordered: Record<string, unknown> = {
    spec_version: frontmatter.spec_version,
    id: frontmatter.id,
    domain_ids: frontmatter.domain_ids,
    name: frontmatter.name,
    aliases: frontmatter.aliases,
    summary: frontmatter.summary,
    tags: frontmatter.tags,
    certification: frontmatter.certification,
    ontology_version: frontmatter.ontology_version,
    properties: frontmatter.properties,
    evidence: frontmatter.evidence,
  };
  if (frontmatter.lifecycle && frontmatter.lifecycle !== "active") {
    ordered.lifecycle = frontmatter.lifecycle;
  }

  const yamlText = stringifyYaml(ordered, { lineWidth: 0 }).trimEnd();
  const normalizedBody =
    bodyMarkdown.startsWith("\n") || bodyMarkdown.startsWith("\r\n")
      ? bodyMarkdown
      : `\n${bodyMarkdown}`;
  return `---\n${yamlText}\n---${normalizedBody}`;
}
