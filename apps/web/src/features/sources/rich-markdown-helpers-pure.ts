import type { ParsedCalloutHeader, RichCalloutTone, RichInlineNode } from "./rich-markdown-types";

const CALLOUT_RE = /^\[!([a-zA-Z0-9_-]+)\][+-]?(?:\s+(.*))?$/;
const ALLOWED_SCHEMES = new Set(["http:", "https:", "mailto:"]);
const SUCCESS_TYPES = new Set(["tip", "hint", "important", "success", "check", "done"]);
const WARN_TYPES = new Set(["warning", "caution", "attention", "question", "help", "faq"]);
const ERR_TYPES = new Set(["danger", "error", "failure", "fail", "missing", "bug"]);

export interface ParagraphLineSegment {
  lineNo: number;
  readonly nodes: RichInlineNode[];
}

export function sanitizeMarkdownUrl(rawUrl: string): string | null {
  for (let i = 0; i < rawUrl.length; i++) {
    const c = rawUrl.charCodeAt(i);
    if (c <= 0x1f || c === 0x7f) return null;
  }
  const trimmed = rawUrl.trim();
  if (!trimmed) return null;
  const norm = trimmed.replace(/\s+/g, "").toLowerCase();
  const colon = norm.indexOf(":");
  if (colon === -1) return trimmed;
  const delims = [norm.indexOf("/"), norm.indexOf("?"), norm.indexOf("#")].filter((i) => i >= 0);
  if (colon > (delims.length ? Math.min(...delims) : Number.POSITIVE_INFINITY)) return trimmed;
  return ALLOWED_SCHEMES.has(norm.slice(0, colon + 1)) ? trimmed : null;
}

export function parseCalloutHeader(firstLineText: string): ParsedCalloutHeader | null {
  const m = CALLOUT_RE.exec(firstLineText);
  if (!m) return null;
  const calloutType = (m[1] ?? "").toLowerCase();
  const tone: RichCalloutTone = ERR_TYPES.has(calloutType)
    ? "error"
    : WARN_TYPES.has(calloutType)
      ? "warning"
      : SUCCESS_TYPES.has(calloutType)
        ? "success"
        : "info";
  const cap = calloutType.charAt(0).toUpperCase() + calloutType.slice(1);
  const custom = (m[2] ?? "").trim();
  return { calloutType, tone, title: custom ? `${cap} · ${custom}` : cap };
}

function pushNodeToSegment(seg: ParagraphLineSegment, node: RichInlineNode): void {
  if (seg.nodes.length === 0) {
    seg.lineNo = node.lineNo;
  }
  seg.nodes.push(node);
}

/**
 * 按软/硬换行切分段落行内节点，并递归穿透 `strong`/`emphasis`/`delete`/`link` 容器，
 * 确保跨行粗体或链接的每一行都拥有独立的精确 `data-line-no` 锚点（W2 复核 C 项）。
 */
export function splitParagraphByBreaks(
  children: readonly RichInlineNode[],
  startLine: number,
): ParagraphLineSegment[] {
  const segments: ParagraphLineSegment[] = [{ lineNo: startLine, nodes: [] }];
  const pushContainer = (
    node: Extract<RichInlineNode, { kind: "strong" | "emphasis" | "delete" | "link" }>,
  ) => {
    const inner = splitParagraphByBreaks(node.children, node.lineNo);
    if (inner.length <= 1) {
      const cur = segments[segments.length - 1];
      if (cur) pushNodeToSegment(cur, node);
      return;
    }
    inner.forEach((part, idx) => {
      if (idx > 0) {
        segments.push({ lineNo: part.lineNo, nodes: [] });
      }
      if (part.nodes.length > 0) {
        const target = segments[segments.length - 1];
        if (target)
          pushNodeToSegment(target, { ...node, children: part.nodes, lineNo: part.lineNo });
      }
    });
  };

  for (const node of children) {
    if (node.kind === "break") {
      segments.push({ lineNo: node.lineNo, nodes: [] });
      continue;
    }
    if (
      node.kind === "strong" ||
      node.kind === "emphasis" ||
      node.kind === "delete" ||
      node.kind === "link"
    ) {
      pushContainer(node);
      continue;
    }
    const current = segments[segments.length - 1];
    if (current) pushNodeToSegment(current, node);
  }
  return segments;
}
