import remarkGfm from "remark-gfm";
import remarkParse from "remark-parse";
import { unified } from "unified";
import type {
  ParsedCalloutHeader,
  RichBlockNode,
  RichCalloutTone,
  RichInlineNode,
  RichTableAlign,
  RichTableRow,
} from "./rich-markdown-types";

export type { ParsedCalloutHeader, RichBlockNode };

interface MdNode {
  readonly type: string;
  readonly position?: {
    readonly start: { readonly line: number; readonly column: number };
    readonly end: { readonly line: number; readonly column: number };
  };
  readonly value?: string;
  readonly depth?: number;
  readonly ordered?: boolean | null;
  readonly start?: number | null;
  readonly checked?: boolean | null;
  readonly lang?: string | null;
  readonly align?: readonly (string | null | undefined)[] | null;
  readonly url?: string;
  readonly title?: string | null;
  readonly alt?: string | null;
  readonly children?: readonly MdNode[];
}

const CALLOUT_RE = /^\[!([a-zA-Z0-9_-]+)\][+-]?(?:\s+(.*))?$/;
const ALLOWED_SCHEMES = new Set(["http:", "https:", "mailto:"]);
const SUCCESS_TYPES = new Set(["tip", "hint", "important", "success", "check", "done"]);
const WARN_TYPES = new Set(["warning", "caution", "attention", "question", "help", "faq"]);
const ERR_TYPES = new Set(["danger", "error", "failure", "fail", "missing", "bug"]);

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

const rStart = (n: MdNode, fb: number): number => n.position?.start.line ?? fb;
const rEnd = (n: MdNode, fb: number): number => n.position?.end.line ?? fb;
const colOff = (n: MdNode): number => (n.position?.start.column ?? 1) - 1;

function splitText(val: string, baseLine: number, col0: number, lo: number): RichInlineNode[] {
  const parts = val.split("\n");
  const out: RichInlineNode[] = [];
  for (let i = 0; i < parts.length; i++) {
    const lineNo = baseLine + i + lo;
    if (i > 0) out.push({ kind: "break", lineNo });
    const part = parts[i] ?? "";
    if (part.length > 0 || parts.length === 1) {
      out.push({ kind: "text", value: part, lineNo, columnOffset: i === 0 ? col0 : 0 });
    }
  }
  return out;
}

function toInlines(
  nodes: readonly MdNode[] | undefined,
  lo: number,
  fbLine: number,
): RichInlineNode[] {
  if (!nodes?.length) return [];
  const out: RichInlineNode[] = [];
  for (const n of nodes) {
    const rl = rStart(n, fbLine);
    const lineNo = rl + lo;
    switch (n.type) {
      case "text":
      case "html":
        out.push(...splitText(n.value ?? "", rl, colOff(n), lo));
        break;
      case "break":
        out.push({ kind: "break", lineNo });
        break;
      case "strong":
      case "emphasis":
      case "delete":
        out.push({ kind: n.type, children: toInlines(n.children, lo, rl), lineNo });
        break;
      case "inlineCode":
        out.push({ kind: "inlineCode", value: n.value ?? "", lineNo });
        break;
      case "link": {
        const url = n.url ?? "";
        out.push({
          kind: "link",
          url,
          safeUrl: sanitizeMarkdownUrl(url),
          title: n.title ?? null,
          children: toInlines(n.children, lo, rl),
          lineNo,
        });
        break;
      }
      case "image": {
        const url = n.url ?? "";
        out.push({
          kind: "image",
          url,
          safeUrl: sanitizeMarkdownUrl(url),
          alt: n.alt ?? "",
          title: n.title ?? null,
          lineNo,
        });
        break;
      }
      default:
        if (n.children) out.push(...toInlines(n.children, lo, rl));
        else if (typeof n.value === "string") out.push(...splitText(n.value, rl, colOff(n), lo));
        break;
    }
  }
  return out;
}

function tryCallout(
  n: MdNode,
  lo: number,
  startLine: number,
  endLine: number,
): RichBlockNode | null {
  const bKids = n.children ?? [];
  const p0 = bKids[0];
  if (p0?.type !== "paragraph") return null;
  const p0Kids = p0.children ?? [];
  const t0 = p0Kids[0];
  if (t0?.type !== "text") return null;

  const txt = t0.value ?? "";
  const nl = txt.indexOf("\n");
  const header = parseCalloutHeader(nl === -1 ? txt : txt.slice(0, nl));
  if (!header) return null;

  const rl0 = rStart(t0, rStart(p0, 1));
  const body: RichBlockNode[] = [];
  const bodyRaw = nl === -1 ? rl0 : rl0 + 1;
  const bodyInlines: RichInlineNode[] = [
    ...(nl !== -1 && txt.length > nl + 1 ? splitText(txt.slice(nl + 1), bodyRaw, 0, lo) : []),
    ...toInlines(p0Kids.slice(1), lo, bodyRaw),
  ];
  if (bodyInlines.length > 0) {
    body.push({
      kind: "paragraph",
      startLine: bodyInlines[0]?.lineNo ?? bodyRaw + lo,
      endLine: rEnd(p0, rl0) + lo,
      children: bodyInlines,
    });
  }
  body.push(...toBlocks(bKids.slice(1), lo));
  return { kind: "callout", ...header, titleLineNo: rl0 + lo, startLine, endLine, children: body };
}

function toTable(n: MdNode, lo: number, startLine: number, endLine: number): RichBlockNode {
  const align: RichTableAlign[] = (n.align ?? []).map((a) =>
    a === "left" || a === "center" || a === "right" ? a : null,
  );
  const rows: RichTableRow[] = (n.children ?? []).map((row) => {
    const rl = rStart(row, startLine - lo);
    return {
      lineNo: rl + lo,
      cells: (row.children ?? []).map((c) => ({ children: toInlines(c.children, lo, rl) })),
    };
  });
  return {
    kind: "table",
    startLine,
    endLine,
    align,
    header: rows[0] ?? { lineNo: startLine, cells: [] },
    rows: rows.slice(1),
  };
}

function toBlock(n: MdNode, lo: number): RichBlockNode | null {
  const rs = rStart(n, 1);
  const startLine = rs + lo;
  const endLine = rEnd(n, rs) + lo;

  switch (n.type) {
    case "heading": {
      const d = n.depth ?? 1;
      const depth = (d >= 1 && d <= 6 ? d : 1) as 1 | 2 | 3 | 4 | 5 | 6;
      return {
        kind: "heading",
        depth,
        startLine,
        endLine,
        children: toInlines(n.children, lo, rs),
      };
    }
    case "paragraph":
      return { kind: "paragraph", startLine, endLine, children: toInlines(n.children, lo, rs) };
    case "blockquote":
      return (
        tryCallout(n, lo, startLine, endLine) ?? {
          kind: "blockquote",
          startLine,
          endLine,
          children: toBlocks(n.children, lo),
        }
      );
    case "table":
      return toTable(n, lo, startLine, endLine);
    case "list":
      return {
        kind: "list",
        ordered: Boolean(n.ordered),
        start: n.start ?? 1,
        startLine,
        endLine,
        items: (n.children ?? []).map((item) => {
          const is = rStart(item, rs);
          return {
            startLine: is + lo,
            endLine: rEnd(item, is) + lo,
            checked: item.checked ?? null,
            children: toBlocks(item.children, lo),
          };
        }),
      };
    case "code": {
      const raw = (n.value ?? "").split("\n");
      const cStart = endLine - startLine >= raw.length ? startLine + 1 : startLine;
      return {
        kind: "code",
        lang: n.lang ?? null,
        startLine,
        endLine,
        lines: raw.map((text, idx) => ({ lineNo: cStart + idx, text })),
      };
    }
    case "thematicBreak":
      return { kind: "thematicBreak", startLine, endLine };
    case "html":
      return {
        kind: "paragraph",
        startLine,
        endLine,
        children: splitText(n.value ?? "", rs, colOff(n), lo),
      };
    default:
      return null;
  }
}

function toBlocks(nodes: readonly MdNode[] | undefined, lo: number): RichBlockNode[] {
  return (nodes ?? []).flatMap((n) => {
    const b = toBlock(n, lo);
    return b ? [b] : [];
  });
}

const parser = unified().use(remarkParse).use(remarkGfm);

export function parseRichMarkdownBlocks(markdown: string, lineOffset = 0): RichBlockNode[] {
  const tree = parser.parse(markdown.replace(/\r\n?/g, "\n")) as unknown as MdNode;
  return toBlocks(tree.children, lineOffset);
}
