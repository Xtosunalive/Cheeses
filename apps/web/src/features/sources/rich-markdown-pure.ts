import remarkGfm from "remark-gfm";
import remarkParse from "remark-parse";
import { unified } from "unified";
import { parseCalloutHeader, sanitizeMarkdownUrl } from "./rich-markdown-helpers-pure";
import type {
  RichBlockNode,
  RichInlineNode,
  RichTableAlign,
  RichTableRow,
} from "./rich-markdown-types";

export { parseCalloutHeader, sanitizeMarkdownUrl };
export type { RichBlockNode };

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
  readonly identifier?: string;
  readonly label?: string | null;
  readonly children?: readonly MdNode[];
}

interface RefDef {
  readonly url: string;
  readonly title: string | null;
}

const rStart = (n: MdNode, fb: number): number => n.position?.start.line ?? fb;
const rEnd = (n: MdNode, fb: number): number => n.position?.end.line ?? fb;
const colOff = (n: MdNode): number => (n.position?.start.column ?? 1) - 1;
const normRef = (id: string | undefined): string => (id ?? "").trim().toLowerCase();

function collectDefs(node: MdNode, defs: Map<string, RefDef>): void {
  if (node.type === "definition" && node.identifier) {
    const key = normRef(node.identifier);
    if (key && !defs.has(key)) defs.set(key, { url: node.url ?? "", title: node.title ?? null });
  }
  for (const child of node.children ?? []) collectDefs(child, defs);
}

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
  defs: ReadonlyMap<string, RefDef>,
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
        out.push({ kind: "break", lineNo: rEnd(n, rl) + lo });
        break;
      case "strong":
      case "emphasis":
      case "delete":
        out.push({ kind: n.type, children: toInlines(n.children, lo, rl, defs), lineNo });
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
          children: toInlines(n.children, lo, rl, defs),
          lineNo,
        });
        break;
      }
      case "linkReference": {
        const def = defs.get(normRef(n.identifier));
        const kids = toInlines(n.children, lo, rl, defs);
        if (def) {
          out.push({
            kind: "link",
            url: def.url,
            safeUrl: sanitizeMarkdownUrl(def.url),
            title: def.title,
            children: kids,
            lineNo,
          });
        } else if (kids.length > 0) {
          out.push(...kids);
        } else {
          out.push(...splitText(`[${n.label || n.identifier || ""}]`, rl, colOff(n), lo));
        }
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
      case "imageReference": {
        const def = defs.get(normRef(n.identifier));
        const alt = n.alt ?? "";
        if (def) {
          out.push({
            kind: "image",
            url: def.url,
            safeUrl: sanitizeMarkdownUrl(def.url),
            alt,
            title: def.title,
            lineNo,
          });
        } else {
          const fallback = alt || n.label || n.identifier || "image";
          out.push(...splitText(`![${fallback}]`, rl, colOff(n), lo));
        }
        break;
      }
      case "footnoteReference":
        out.push({
          kind: "footnoteReference",
          identifier: n.identifier ?? "",
          label: n.label ?? n.identifier ?? "",
          lineNo,
        });
        break;
      default:
        if (n.children?.length) out.push(...toInlines(n.children, lo, rl, defs));
        else if (typeof n.value === "string") out.push(...splitText(n.value, rl, colOff(n), lo));
        else out.push(...splitText(`[${n.alt || n.label || n.identifier || n.type}]`, rl, 0, lo));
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
  defs: ReadonlyMap<string, RefDef>,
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
    ...toInlines(p0Kids.slice(1), lo, bodyRaw, defs),
  ];
  if (bodyInlines.length > 0) {
    body.push({
      kind: "paragraph",
      startLine: bodyInlines[0]?.lineNo ?? bodyRaw + lo,
      endLine: rEnd(p0, rl0) + lo,
      children: bodyInlines,
    });
  }
  body.push(...toBlocks(bKids.slice(1), lo, defs));
  return { kind: "callout", ...header, titleLineNo: rl0 + lo, startLine, endLine, children: body };
}

function toTable(
  n: MdNode,
  lo: number,
  startLine: number,
  endLine: number,
  defs: ReadonlyMap<string, RefDef>,
): RichBlockNode {
  const align: RichTableAlign[] = (n.align ?? []).map((a) =>
    a === "left" || a === "center" || a === "right" ? a : null,
  );
  const rows: RichTableRow[] = (n.children ?? []).map((row) => {
    const rl = rStart(row, startLine - lo);
    return {
      lineNo: rl + lo,
      cells: (row.children ?? []).map((c) => ({ children: toInlines(c.children, lo, rl, defs) })),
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

function toBlock(n: MdNode, lo: number, defs: ReadonlyMap<string, RefDef>): RichBlockNode[] {
  const rs = rStart(n, 1);
  const startLine = rs + lo;
  const endLine = rEnd(n, rs) + lo;
  switch (n.type) {
    case "definition":
      return [];
    case "heading": {
      const d = n.depth ?? 1;
      const depth = (d >= 1 && d <= 6 ? d : 1) as 1 | 2 | 3 | 4 | 5 | 6;
      return [
        {
          kind: "heading",
          depth,
          startLine,
          endLine,
          children: toInlines(n.children, lo, rs, defs),
        },
      ];
    }
    case "paragraph":
      return [
        { kind: "paragraph", startLine, endLine, children: toInlines(n.children, lo, rs, defs) },
      ];
    case "blockquote":
      return [
        tryCallout(n, lo, startLine, endLine, defs) ?? {
          kind: "blockquote",
          startLine,
          endLine,
          children: toBlocks(n.children, lo, defs),
        },
      ];
    case "table":
      return [toTable(n, lo, startLine, endLine, defs)];
    case "list":
      return [
        {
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
              children: toBlocks(item.children, lo, defs),
            };
          }),
        },
      ];
    case "code": {
      const raw = (n.value ?? "").split("\n");
      const cStart = endLine - startLine >= raw.length ? startLine + 1 : startLine;
      return [
        {
          kind: "code",
          lang: n.lang ?? null,
          startLine,
          endLine,
          lines: raw.map((text, idx) => ({ lineNo: cStart + idx, text })),
        },
      ];
    }
    case "thematicBreak":
      return [{ kind: "thematicBreak", startLine, endLine }];
    case "footnoteDefinition":
      return [
        {
          kind: "footnoteDefinition",
          identifier: n.identifier ?? "",
          label: n.label ?? n.identifier ?? "",
          startLine,
          endLine,
          children: toBlocks(n.children, lo, defs),
        },
      ];
    case "html":
      return [
        {
          kind: "paragraph",
          startLine,
          endLine,
          children: splitText(n.value ?? "", rs, colOff(n), lo),
        },
      ];
    default:
      if (n.children?.length) return toBlocks(n.children, lo, defs);
      if (typeof n.value === "string" && n.value.length > 0) {
        return [{ kind: "paragraph", startLine, endLine, children: splitText(n.value, rs, 0, lo) }];
      }
      return [
        { kind: "paragraph", startLine, endLine, children: splitText(`[${n.type}]`, rs, 0, lo) },
      ];
  }
}

function toBlocks(
  nodes: readonly MdNode[] | undefined,
  lo: number,
  defs: ReadonlyMap<string, RefDef>,
): RichBlockNode[] {
  return (nodes ?? []).flatMap((n) => toBlock(n, lo, defs));
}

const parser = unified().use(remarkParse).use(remarkGfm);

export function parseRichMarkdownBlocks(markdown: string, lineOffset = 0): RichBlockNode[] {
  const tree = parser.parse(markdown.replace(/\r\n?/g, "\n")) as unknown as MdNode;
  const defs = new Map<string, RefDef>();
  collectDefs(tree, defs);
  return toBlocks(tree.children, lineOffset, defs);
}
