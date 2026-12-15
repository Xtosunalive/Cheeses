import {
  type DocumentLinkKind,
  type DocumentLinkSubpathKind,
  normalizeTerm,
} from "@cheeses/shared";
import remarkParse from "remark-parse";
import { unified } from "unified";

/**
 * 文档自然链接与子定位提取纯逻辑（M36 / VAL-18）：
 * - 复用 `unified + remark-parse` AST，自动跳过代码块与行内代码；
 * - 统一提取 Obsidian 双链（含别名、章节 `#heading`、块 `#^block-id`）与本地相对 Markdown 链接；
 * - 同时提取本文标题行号与 `^block-id` 行号，供目标子定位共用同一坐标系。
 */

export interface ExtractedDocumentLink {
  readonly link_kind: DocumentLinkKind;
  readonly line: number;
  readonly column: number;
  readonly offset: number;
  readonly raw_target: string;
  readonly target_path: string;
  readonly subpath_kind: DocumentLinkSubpathKind | null;
  readonly subpath: string | null;
  readonly display_text: string | null;
  readonly excerpt: string;
}

export interface DocumentSubpathIndex {
  readonly headings: ReadonlyMap<string, number>;
  readonly blocks: ReadonlyMap<string, number>;
}

export interface ExtractedDocumentLinksResult {
  readonly links: ExtractedDocumentLink[];
  readonly subpaths: DocumentSubpathIndex;
}

interface MdastPoint {
  readonly line: number;
  readonly column: number;
  readonly offset?: number;
}

interface MdastNode {
  readonly type: string;
  readonly value?: string;
  readonly url?: string;
  readonly children?: readonly MdastNode[];
  readonly position?: { readonly start: MdastPoint; readonly end: MdastPoint };
}

const parser = unified().use(remarkParse);
const WIKILINK_RE = /(!?)\[\[([^[\]\r\n|]+?)(?:\|([^[\]\r\n]+?))?\]\]/g;
const BLOCK_ID_SUFFIX_RE = /\s+\^([A-Za-z0-9-]+)\s*$/;
const EXTERNAL_URL_RE = /^[A-Za-z][A-Za-z0-9+.-]*:/;
const MAX_EXCERPT_CHARS = 300;

function stripFrontmatterPrefix(markdown: string): {
  readonly body: string;
  readonly lineOffset: number;
  readonly charOffset: number;
} {
  const match = /^---\r?\n[\s\S]*?\r?\n---(?:\r?\n|$)/.exec(markdown);
  if (!match) return { body: markdown, lineOffset: 0, charOffset: 0 };
  const prefix = match[0];
  const newlineCount = (prefix.match(/\n/g) ?? []).length;
  return {
    body: markdown.slice(prefix.length),
    lineOffset: newlineCount,
    charOffset: prefix.length,
  };
}

function buildLineStarts(text: string): number[] {
  const starts = [0];
  for (let i = 0; i < text.length; i++) {
    if (text[i] === "\n") starts.push(i + 1);
  }
  return starts;
}

function offsetToLineCol(
  lineStarts: readonly number[],
  offset: number,
): { readonly line: number; readonly column: number } {
  let lo = 0;
  let hi = lineStarts.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (lineStarts[mid]! <= offset) lo = mid + 1;
    else hi = mid - 1;
  }
  const idx = Math.max(0, hi);
  return { line: idx + 1, column: offset - (lineStarts[idx] ?? 0) + 1 };
}

function formatExcerpt(lineText: string): string {
  const trimmed = lineText.trim();
  const chars = Array.from(trimmed);
  return chars.length <= MAX_EXCERPT_CHARS
    ? trimmed
    : `${chars.slice(0, MAX_EXCERPT_CHARS - 1).join("")}…`;
}

function extractPlainText(node: MdastNode): string {
  if (typeof node.value === "string") return node.value;
  if (!Array.isArray(node.children)) return "";
  return node.children.map(extractPlainText).join("");
}

function parseTargetAndSubpath(raw: string): {
  readonly targetPath: string;
  readonly subpathKind: DocumentLinkSubpathKind | null;
  readonly subpath: string | null;
} {
  const trimmed = raw.trim();
  const hashIdx = trimmed.indexOf("#");
  if (hashIdx === -1) {
    return { targetPath: trimmed, subpathKind: null, subpath: null };
  }
  const targetPath = trimmed.slice(0, hashIdx).trim();
  const rawSub = trimmed.slice(hashIdx + 1).trim();
  if (!rawSub) {
    return { targetPath, subpathKind: null, subpath: null };
  }
  if (rawSub.startsWith("^")) {
    const blockId = rawSub.slice(1).trim();
    return {
      targetPath,
      subpathKind: blockId ? "block" : null,
      subpath: blockId || null,
    };
  }
  return { targetPath, subpathKind: "heading", subpath: rawSub };
}

function safeDecodeTarget(raw: string): string {
  try {
    return decodeURIComponent(raw);
  } catch {
    return raw;
  }
}

export function extractDocumentLinks(markdown: string): ExtractedDocumentLinksResult {
  if (!markdown) {
    return { links: [], subpaths: { headings: new Map(), blocks: new Map() } };
  }
  const rawLines = markdown.split(/\r?\n/);
  const lineStarts = buildLineStarts(markdown);
  const { body, lineOffset, charOffset } = stripFrontmatterPrefix(markdown);
  const root = parser.parse(body) as unknown as MdastNode;

  const links: ExtractedDocumentLink[] = [];
  const headings = new Map<string, number>();
  const blocks = new Map<string, number>();

  const recordBlockIdForNode = (node: MdastNode) => {
    const startLine = node.position?.start.line;
    const endLine = node.position?.end.line;
    if (!startLine || !endLine) return;
    const absEndLine = endLine + lineOffset;
    const endLineText = rawLines[absEndLine - 1] ?? "";
    const blockMatch = BLOCK_ID_SUFFIX_RE.exec(endLineText);
    if (blockMatch?.[1]) {
      const id = blockMatch[1];
      if (!blocks.has(id)) {
        blocks.set(id, absEndLine);
      }
    }
  };

  const walk = (node: MdastNode) => {
    if (node.type === "code" || node.type === "inlineCode") return;

    if (node.type === "heading" && node.position?.start.line) {
      const headingLine = node.position.start.line + lineOffset;
      const headingText = extractPlainText(node).replace(BLOCK_ID_SUFFIX_RE, "").trim();
      const normHeading = normalizeTerm(headingText);
      if (normHeading && !headings.has(normHeading)) {
        headings.set(normHeading, headingLine);
      }
      recordBlockIdForNode(node);
    } else if (
      node.type === "paragraph" ||
      node.type === "listItem" ||
      node.type === "blockquote"
    ) {
      recordBlockIdForNode(node);
    }

    if (node.type === "link" && typeof node.url === "string") {
      const url = node.url.trim();
      if (url && !url.startsWith("#") && !EXTERNAL_URL_RE.test(url)) {
        const decoded = safeDecodeTarget(url);
        const { targetPath, subpathKind, subpath } = parseTargetAndSubpath(decoded);
        if (targetPath && !EXTERNAL_URL_RE.test(targetPath)) {
          const absOffset = (node.position?.start.offset ?? 0) + charOffset;
          const loc = offsetToLineCol(lineStarts, absOffset);
          const display = extractPlainText(node).trim() || null;
          links.push({
            link_kind: "markdown",
            line: loc.line,
            column: loc.column,
            offset: absOffset,
            raw_target: decoded,
            target_path: targetPath,
            subpath_kind: subpathKind,
            subpath,
            display_text: display,
            excerpt: formatExcerpt(rawLines[loc.line - 1] ?? ""),
          });
        }
      }
      return;
    }

    if (node.type === "text" && typeof node.value === "string" && node.value.includes("[[")) {
      const nodeStartOffset = node.position?.start.offset;
      WIKILINK_RE.lastIndex = 0;
      for (let match = WIKILINK_RE.exec(node.value); match; match = WIKILINK_RE.exec(node.value)) {
        const isEmbed = match[1] === "!";
        if (isEmbed) continue;
        const rawInner = (match[2] ?? "").trim();
        const alias = match[3]?.trim() || null;
        if (!rawInner || rawInner.startsWith("#") || EXTERNAL_URL_RE.test(rawInner)) continue;
        const { targetPath, subpathKind, subpath } = parseTargetAndSubpath(rawInner);
        if (!targetPath) continue;
        const absOffset =
          typeof nodeStartOffset === "number"
            ? charOffset + nodeStartOffset + match.index
            : charOffset + match.index;
        const loc = offsetToLineCol(lineStarts, absOffset);
        links.push({
          link_kind: "wikilink",
          line: loc.line,
          column: loc.column,
          offset: absOffset,
          raw_target: rawInner,
          target_path: targetPath,
          subpath_kind: subpathKind,
          subpath,
          display_text: alias,
          excerpt: formatExcerpt(rawLines[loc.line - 1] ?? ""),
        });
      }
      return;
    }

    if (Array.isArray(node.children)) {
      for (const child of node.children) walk(child);
    }
  };

  walk(root);
  links.sort((a, b) => a.offset - b.offset || a.line - b.line || a.column - b.column);
  return { links, subpaths: { headings, blocks } };
}
