import { getConceptPaletteVars } from "@/lib/concept-palette";
import { Typography, type theme } from "antd";
import { ShieldAlert } from "lucide-react";
import { type CSSProperties, Fragment, type ReactNode } from "react";
import { RichMarkdownImage } from "./RichMarkdownImage";
import { renderDocumentLinkPill } from "./document-link-pill";
import type { RichInlineNode, RichTableAlign, RichTableRow } from "./rich-markdown-types";
import { renderLineTokens } from "./wikilink-pill";
import type { RenderConceptPillDeps } from "./wikilink-pill-primitives";
import type { DocumentConceptTokenInfo, PlainTextMatcher } from "./wikilink-utils";

type ThemeToken = ReturnType<typeof theme.useToken>["token"];

export interface RichInlineRenderCtx {
  readonly targetConceptMap?: Map<string, DocumentConceptTokenInfo>;
  readonly plainTextMatcher: PlainTextMatcher | null;
  readonly pillDeps: RenderConceptPillDeps;
}

export interface RichInlineRenderResult {
  readonly elements: ReactNode[];
  readonly matchedActiveColorIndex: number | null;
}

export function getRichHighlightStyle(
  token: ThemeToken,
  isFocusedLine: boolean,
  matchedActiveColorIndex: number | null,
): CSSProperties | undefined {
  const hasActive = matchedActiveColorIndex !== null;
  if (!hasActive && !isFocusedLine) return undefined;
  const palette = getConceptPaletteVars(matchedActiveColorIndex ?? 0);
  return {
    backgroundColor: hasActive ? palette.line : token.colorWarningBg,
    boxShadow: `inset 3px 0 0 ${hasActive ? palette.dot : token.colorWarning}`,
  };
}

export function RichBlockRow({
  lineNo,
  isFocusedLine,
  matchedActiveColorIndex,
  rc,
  children,
}: {
  readonly lineNo: number;
  readonly isFocusedLine: boolean;
  readonly matchedActiveColorIndex: number | null;
  readonly rc: { readonly showLineNumbers: boolean; readonly token: ThemeToken };
  readonly children: ReactNode;
}) {
  const { showLineNumbers, token } = rc;
  const hasActive = matchedActiveColorIndex !== null;
  const isHighlighted = hasActive || isFocusedLine;
  const palette = getConceptPaletteVars(matchedActiveColorIndex ?? 0);
  const numColor = hasActive
    ? palette.text
    : isFocusedLine
      ? token.colorWarning
      : token.colorTextTertiary;
  return (
    <div
      data-line-no={lineNo}
      data-highlighted={isHighlighted ? "true" : undefined}
      className={
        showLineNumbers
          ? "grid grid-cols-[40px_1fr] gap-3 px-3 py-1 transition-colors duration-200"
          : "px-4 py-1 transition-colors duration-200"
      }
      style={getRichHighlightStyle(token, isFocusedLine, matchedActiveColorIndex)}
    >
      {showLineNumbers ? (
        <span
          className="select-none text-right tabular-nums"
          style={{ color: numColor, fontWeight: isHighlighted ? 600 : 400 }}
        >
          {lineNo}
        </span>
      ) : null}
      <div className="min-w-0">{children}</div>
    </div>
  );
}

function extractInlinePlainText(nodes: readonly RichInlineNode[]): string {
  return nodes
    .map((n) => {
      if (n.kind === "text" || n.kind === "inlineCode") return n.value;
      if (n.kind === "image") return n.alt;
      if (n.kind === "footnoteReference") return `[${n.label}]`;
      if (n.kind === "break") return " ";
      return extractInlinePlainText(n.children);
    })
    .join("");
}

function safeDecodeUri(url: string): string {
  try {
    return decodeURI(url);
  } catch {
    return url;
  }
}

function renderBlockedMedia(key: string, title: string, content: ReactNode): ReactNode {
  return (
    <Typography.Text
      key={key}
      type="secondary"
      delete
      title={title}
      className="inline-flex items-center gap-1"
    >
      <ShieldAlert />
      {content}
    </Typography.Text>
  );
}

function renderSingleInlineNode(
  node: RichInlineNode,
  ctx: RichInlineRenderCtx,
  token: ThemeToken,
  key: string,
): { element: ReactNode; matchedActiveColorIndex: number | null } {
  switch (node.kind) {
    case "text": {
      const res = renderLineTokens(
        node.value,
        node.lineNo,
        ctx.targetConceptMap,
        ctx.plainTextMatcher,
        ctx.pillDeps,
        node.columnOffset,
      );
      return {
        element: <Fragment key={key}>{res.nodes}</Fragment>,
        matchedActiveColorIndex: res.matchedActiveColorIndex,
      };
    }
    case "strong":
    case "emphasis":
    case "delete": {
      const child = renderRichInlineNodes(node.children, ctx, token, `${key}-${node.kind}`);
      const Tag = node.kind === "strong" ? "strong" : node.kind === "emphasis" ? "em" : "del";
      return {
        element: <Tag key={key}>{child.elements}</Tag>,
        matchedActiveColorIndex: child.matchedActiveColorIndex,
      };
    }
    case "inlineCode":
      return {
        element: (
          <code
            key={key}
            className="rounded-[4px] px-1.5 py-0.5 font-mono"
            style={{ backgroundColor: token.colorFillTertiary, color: token.colorText }}
          >
            {node.value}
          </code>
        ),
        matchedActiveColorIndex: null,
      };
    case "break":
      return { element: <br key={key} />, matchedActiveColorIndex: null };
    case "link": {
      const lineDocLinks = ctx.pillDeps.documentLinksByLine?.get(node.lineNo);
      const resolvedDocLink = lineDocLinks?.find(
        (l) =>
          l.link_kind === "markdown" &&
          l.status === "resolved" &&
          Boolean(l.target_document_id) &&
          (l.raw_target === node.url || safeDecodeUri(node.url) === l.raw_target),
      );
      if (resolvedDocLink && ctx.pillDeps.onOpenDocumentLink) {
        const label =
          extractInlinePlainText(node.children).trim() || resolvedDocLink.display_text || node.url;
        return {
          element: renderDocumentLinkPill(
            key,
            label,
            resolvedDocLink,
            ctx.pillDeps.onOpenDocumentLink,
          ),
          matchedActiveColorIndex: null,
        };
      }
      const child = renderRichInlineNodes(node.children, ctx, token, `${key}-a`);
      return {
        element:
          node.safeUrl !== null ? (
            <Typography.Link
              key={key}
              href={node.safeUrl}
              target="_blank"
              rel="noopener noreferrer"
              title={node.title ?? undefined}
            >
              {child.elements}
            </Typography.Link>
          ) : (
            renderBlockedMedia(key, `已拦截不安全链接：${node.url}`, child.elements)
          ),
        matchedActiveColorIndex: child.matchedActiveColorIndex,
      };
    }
    case "image":
      return {
        element: (
          <RichMarkdownImage
            key={key}
            url={node.url}
            safeUrl={node.safeUrl}
            alt={node.alt}
            title={node.title}
          />
        ),
        matchedActiveColorIndex: null,
      };
    case "footnoteReference":
      return {
        element: (
          <sup
            key={key}
            data-testid="rich-footnote-ref"
            className="micro ml-0.5 font-mono"
            style={{ color: token.colorLink }}
          >
            [{node.label}]
          </sup>
        ),
        matchedActiveColorIndex: null,
      };
  }
}

export function renderRichInlineNodes(
  nodes: readonly RichInlineNode[],
  ctx: RichInlineRenderCtx,
  token: ThemeToken,
  keyPrefix: string,
): RichInlineRenderResult {
  const elements: ReactNode[] = [];
  let matchedActiveColorIndex: number | null = null;
  nodes.forEach((node, idx) => {
    const res = renderSingleInlineNode(node, ctx, token, `${keyPrefix}-${idx}`);
    elements.push(res.element);
    if (res.matchedActiveColorIndex !== null) {
      matchedActiveColorIndex = res.matchedActiveColorIndex;
    }
  });
  return { elements, matchedActiveColorIndex };
}

export function renderRichTableRow(
  row: RichTableRow,
  align: readonly RichTableAlign[],
  isHeader: boolean,
  rc: {
    readonly inlineCtx: RichInlineRenderCtx;
    readonly focusedLine: number | null;
    readonly token: ThemeToken;
  },
) {
  let activeColor: number | null = null;
  const CellTag = isHeader ? "th" : "td";
  const cells = row.cells.map((cell, colIdx) => {
    const res = renderRichInlineNodes(
      cell.children,
      rc.inlineCtx,
      rc.token,
      `t-${row.lineNo}-${colIdx}`,
    );
    if (res.matchedActiveColorIndex !== null) activeColor = res.matchedActiveColorIndex;
    return (
      <CellTag
        key={`cell-${row.lineNo}-${colIdx}`}
        style={{
          padding: "6px 10px",
          textAlign: align[colIdx] ?? "left",
          borderBottom: `1px solid ${rc.token.colorBorderSecondary}`,
          backgroundColor: isHeader ? rc.token.colorBgLayout : undefined,
        }}
      >
        {res.elements}
      </CellTag>
    );
  });
  const isFocused = rc.focusedLine === row.lineNo;
  return (
    <tr
      key={row.lineNo}
      data-line-no={row.lineNo}
      data-highlighted={isFocused || activeColor !== null ? "true" : undefined}
      style={getRichHighlightStyle(rc.token, isFocused, activeColor)}
    >
      {cells}
    </tr>
  );
}
