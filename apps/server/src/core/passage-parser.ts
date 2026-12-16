import crypto from "node:crypto";
import { type PassageAnchors, type PassageKind, normalizeTerm } from "@cheeses/shared";
import remarkParse from "remark-parse";
import { unified } from "unified";
import YAML from "yaml";
import { exactPassageTokens } from "./passage-tokens.js";

/**
 * v3.6 M35 原段解析器（契约 06 §三.8）：
 * - 基于既有 `unified` + `remark-parse` 解析 Markdown 块级节点为原段；
 * - 提取 `^block-id`、Obsidian Callout（`> [!type]` 归 `callout`，普通 `>` 归 `blockquote`）、
 *   `heading_path`、`anchors_json`（`tags / codes / versions / wikilinks / project_scope`）
 *   与显式 `event_date`（严禁用 `mtime` 冒充）；
 * - 全部锚点经 `normalizeTerm` 归一化，排除常见格式停用词与 IPv4/点分日期/裸小数误提。
 */

export interface ParsedPassage {
  readonly passage_id: string;
  readonly document_id: string;
  readonly doc_content_hash: string;
  readonly heading_path: readonly string[];
  readonly passage_kind: PassageKind;
  readonly block_id: string | null;
  readonly start_line: number;
  readonly end_line: number;
  readonly char_count: number;
  readonly passage_hash: string;
  readonly anchors: PassageAnchors;
  readonly event_date: string | null;
  readonly ordinal: number;
  readonly raw_text: string;
}

interface MdastNode {
  type: string;
  depth?: number;
  value?: string;
  children?: MdastNode[];
  position?: {
    start: { line: number; column: number; offset?: number };
    end: { line: number; column: number; offset?: number };
  };
}

const parser = unified().use(remarkParse);

const CODE_STOPWORDS = new Set([
  "utf8",
  "utf16",
  "utf32",
  "mp4",
  "mp3",
  "a3",
  "a4",
  "a5",
  "q1",
  "q2",
  "q3",
  "q4",
  "es5",
  "es6",
  "http2",
  "http3",
  "tls1",
  "ipv4",
  "ipv6",
  "base64",
  "sha1",
  "sha256",
  "md5",
  "h264",
  "h265",
  "x86",
  "arm64",
  "win32",
  "win64",
]);

const CALLOUT_RE = /^\s*\[![A-Za-z0-9_-]+\]/;
const BLOCK_ID_SUFFIX_RE = /\s+\^([A-Za-z0-9-]+)\s*$/;
const ISO_DATE_RE = /\b(20\d{2}|19\d{2})-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])\b/;
const TAG_RE = /(?:^|[\s(,（，、；：])#([A-Za-z0-9_\-\u4e00-\u9fff/]+)/gu;
const WIKILINK_RE = /\[\[([^\]|]+?)(?:\|[^\]]+?)?\]\]/g;
function sha256Hex(input: string): string {
  return crypto.createHash("sha256").update(input, "utf8").digest("hex");
}

function splitFrontmatterWithLineOffset(markdown: string): {
  data: Record<string, unknown>;
  body: string;
  bodyStartLineOffset: number;
} {
  const normalized = markdown.replace(/\r\n/g, "\n");
  const match = /^---\n([\s\S]*?)\n---\n?/.exec(normalized);
  if (!match) {
    return { data: {}, body: normalized, bodyStartLineOffset: 0 };
  }
  let data: Record<string, unknown> = {};
  try {
    const parsed = YAML.parse(match[1] ?? "");
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      data = parsed as Record<string, unknown>;
    }
  } catch {
    data = {};
  }
  const prefix = match[0];
  const lineOffset = prefix.split("\n").length - 1;
  return {
    data,
    body: normalized.slice(prefix.length),
    bodyStartLineOffset: lineOffset,
  };
}

function extractNodePlainText(node: MdastNode): string {
  if (typeof node.value === "string") {
    return node.value;
  }
  if (!Array.isArray(node.children)) {
    return "";
  }
  return node.children.map(extractNodePlainText).join(node.type === "paragraph" ? "" : " ");
}

function parseExplicitDateFromUnknown(val: unknown): string | null {
  if (val instanceof Date && !Number.isNaN(val.getTime())) {
    return val.toISOString().slice(0, 10);
  }
  if (typeof val === "string") {
    const match = ISO_DATE_RE.exec(val);
    return match ? match[0] : null;
  }
  return null;
}

/**
 * 提取文档级事件日期来源（#128 复用同一规则：frontmatter.date > 路径日期 > 段内日期 > null，严禁 mtime）。
 */
export function inspectDocumentDateSources(
  markdown: string,
  relativePath: string,
): {
  readonly fmDate: string | null;
  readonly pathDate: string | null;
  readonly extractBodyDate: (text: string) => string | null;
} {
  const { data } = splitFrontmatterWithLineOffset(markdown);
  const fmDate = parseExplicitDateFromUnknown(data.date);
  const pathDateMatch = ISO_DATE_RE.exec(relativePath);
  const pathDate = pathDateMatch ? pathDateMatch[0] : null;
  return {
    fmDate,
    pathDate,
    extractBodyDate: (text: string) => {
      const m = ISO_DATE_RE.exec(text);
      return m ? m[0] : null;
    },
  };
}

function extractAnchors(rawText: string, projectScope: string | null): PassageAnchors {
  const normText = rawText.normalize("NFKC");
  const tags = new Set<string>();
  const codes = new Set<string>();
  const versions = new Set<string>();
  const wikilinks = new Set<string>();

  for (const match of normText.matchAll(TAG_RE)) {
    const tag = normalizeTerm(match[1] ?? "");
    if (tag && !/^[0-9a-f]{3,8}$/i.test(tag)) {
      tags.add(tag);
    }
  }

  for (const match of normText.matchAll(WIKILINK_RE)) {
    const target = normalizeTerm(match[1] ?? "");
    if (target) {
      wikilinks.add(target);
    }
  }

  for (const token of exactPassageTokens(normalizeTerm(normText))) {
    if (token.includes(".")) {
      // 裸两段小数可精确查，但不用于跨篇聚合；点分日期同样排除。
      if (/^\d+\.\d+$|^(19|20)\d{2}\.\d{1,2}\.\d{1,2}$/.test(token)) continue;
      versions.add(token);
    } else if (!/^v\d/.test(token) && !CODE_STOPWORDS.has(token.replace("-", ""))) {
      codes.add(token);
    }
  }

  return {
    tags: [...tags],
    codes: [...codes],
    versions: [...versions],
    wikilinks: [...wikilinks],
    project_scope: projectScope,
  };
}

function classifyBlockKind(node: MdastNode, rawBlockText: string): PassageKind {
  switch (node.type) {
    case "list":
      return "list";
    case "code":
      return "code";
    case "blockquote": {
      const stripped = rawBlockText.replace(/^\s*>\s?/gm, "");
      return CALLOUT_RE.test(stripped) ? "callout" : "blockquote";
    }
    default:
      return "prose";
  }
}

export function parseDocumentPassages(input: {
  readonly documentId: string;
  readonly relativePath: string;
  readonly contentHash: string;
  readonly markdown: string;
}): ParsedPassage[] {
  const { data, body, bodyStartLineOffset } = splitFrontmatterWithLineOffset(input.markdown);
  const fmProject =
    typeof data.project === "string" && data.project.trim().length > 0
      ? normalizeTerm(data.project)
      : null;
  const fmDate = parseExplicitDateFromUnknown(data.date);
  const pathDateMatch = ISO_DATE_RE.exec(input.relativePath);
  const pathDate = pathDateMatch ? pathDateMatch[0] : null;

  const lines = body.replace(/\r\n/g, "\n").split("\n");
  const tree = parser.parse(body) as MdastNode;
  const children = Array.isArray(tree.children) ? tree.children : [];

  const headingStack: Array<{ depth: number; text: string }> = [];
  const occurrenceCounts = new Map<string, number>();
  const results: ParsedPassage[] = [];

  for (const node of children) {
    if (node.type === "heading") {
      const depth = node.depth ?? 1;
      const headingText = extractNodePlainText(node).trim();
      while (headingStack.length > 0 && headingStack[headingStack.length - 1]!.depth >= depth) {
        headingStack.pop();
      }
      if (headingText.length > 0) {
        headingStack.push({ depth, text: headingText });
      }
      continue;
    }

    if (
      node.type !== "paragraph" &&
      node.type !== "list" &&
      node.type !== "code" &&
      node.type !== "blockquote"
    ) {
      continue;
    }

    const posStart = node.position?.start.line;
    const posEnd = node.position?.end.line;
    if (!posStart || !posEnd) continue;

    const rawSlice = lines
      .slice(posStart - 1, posEnd)
      .join("\n")
      .trim();
    if (rawSlice.length === 0) continue;

    const blockMatch = BLOCK_ID_SUFFIX_RE.exec(rawSlice);
    const blockId = blockMatch?.[1] ?? null;
    const cleanText = blockId ? rawSlice.replace(BLOCK_ID_SUFFIX_RE, "").trim() : rawSlice;
    if (cleanText.length === 0) continue;

    const headingPath = headingStack.map((h) => h.text);
    const passageKind = classifyBlockKind(node, rawSlice);
    const normForHash = normalizeTerm(cleanText);
    const prefixKey = `${headingPath.join("/")}\0${normForHash.slice(0, 64)}`;
    const occIndex = occurrenceCounts.get(prefixKey) ?? 0;
    occurrenceCounts.set(prefixKey, occIndex + 1);

    const passageId = blockId
      ? `${input.documentId}:${blockId}`
      : `p_${sha256Hex(`${input.documentId}\0${headingPath.join("/")}\0${normForHash.slice(0, 64)}\0${occIndex}`).slice(0, 16)}`;

    const passageDateMatch = ISO_DATE_RE.exec(cleanText);
    const eventDate = fmDate ?? pathDate ?? (passageDateMatch ? passageDateMatch[0] : null);
    const anchors = extractAnchors(cleanText, fmProject);

    results.push({
      passage_id: passageId,
      document_id: input.documentId,
      doc_content_hash: input.contentHash,
      heading_path: headingPath,
      passage_kind: passageKind,
      block_id: blockId,
      start_line: posStart + bodyStartLineOffset,
      end_line: posEnd + bodyStartLineOffset,
      char_count: cleanText.length,
      passage_hash: sha256Hex(normForHash),
      anchors,
      event_date: eventDate,
      ordinal: results.length,
      raw_text: cleanText,
    });
  }

  return results;
}
