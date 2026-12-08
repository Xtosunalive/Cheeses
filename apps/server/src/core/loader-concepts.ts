import fs from "node:fs";
import path from "node:path";
import {
  CheesesError,
  type Concept,
  ConceptFrontmatterSchema,
  DEFAULT_DOMAIN_ID,
  type FormatError,
  RESERVED_CONCEPT_KEY_SET,
} from "@cheeses/shared";
import type { ConceptFrontmatter } from "@cheeses/shared";
import { LineCounter, parseDocument } from "yaml";
import { assertPathInSandbox } from "../boot/sandbox.js";
import { extractKeyPointsAndFreeBody, splitMarkdownFrontmatter } from "./block-patcher.js";
import { sha256Hex } from "./loader-truth.js";
import { findKeyLineInMap, parseStrictYaml, serializeYamlFile } from "./loader-yaml.js";

export interface LoadedConceptRecord {
  readonly concept: Concept;
  readonly file_sha256: string;
  readonly free_body_markdown: string;
  readonly format_error?: FormatError;
  readonly has_key_points_heading: boolean;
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
    // v3.0 M24（VAL-13）：可选概念类型；省略/空 = 未分类（schema 已把空白串归一为 undefined）
    ...(fm.type ? { type: fm.type } : {}),
    ...(fm.created_by_user_id ? { created_by_user_id: fm.created_by_user_id } : {}),
    ...(fm.updated_by_user_id ? { updated_by_user_id: fm.updated_by_user_id } : {}),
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
  // v3.0 M24（VAL-13）：可选概念类型（省略时不写键，保持旧文件字节兼容）
  if (frontmatter.type) {
    ordered.type = frontmatter.type;
  }
  if (frontmatter.created_by_user_id) {
    ordered.created_by_user_id = frontmatter.created_by_user_id;
  }
  if (frontmatter.updated_by_user_id) {
    ordered.updated_by_user_id = frontmatter.updated_by_user_id;
  }

  const yamlText = serializeYamlFile(ordered).trimEnd();
  const normalizedBody =
    bodyMarkdown.startsWith("\n") || bodyMarkdown.startsWith("\r\n")
      ? bodyMarkdown
      : `\n${bodyMarkdown}`;
  return `---\n${yamlText}\n---${normalizedBody}`;
}
