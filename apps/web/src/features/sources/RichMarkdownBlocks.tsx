import { Divider, Typography, theme } from "antd";
import type { CSSProperties, ReactNode } from "react";
import {
  RichBlockRow,
  type RichInlineRenderCtx,
  getRichHighlightStyle,
  renderRichInlineNodes,
  renderRichTableRow,
} from "./RichMarkdownInline";
import { splitParagraphByBreaks } from "./rich-markdown-helpers-pure";
import type { RichBlockNode, RichCalloutTone, RichListItem } from "./rich-markdown-types";

type ThemeToken = ReturnType<typeof theme.useToken>["token"];

interface BlockRenderCtx {
  readonly inlineCtx: RichInlineRenderCtx;
  readonly focusedLine: number | null;
  readonly showLineNumbers: boolean;
  readonly token: ThemeToken;
}

export interface RichMarkdownBlocksProps {
  readonly blocks: readonly RichBlockNode[];
  readonly inlineCtx: RichInlineRenderCtx;
  readonly focusedLine?: number | null;
  readonly showLineNumbers?: boolean;
}

const HEADING_LEVEL = { 1: 2, 2: 3, 3: 4, 4: 5, 5: 5, 6: 5 } as const;

function getCalloutStyle(tone: RichCalloutTone, token: ThemeToken): CSSProperties {
  const map: Record<RichCalloutTone, readonly [string, string, string]> = {
    info: [token.colorInfoBg, token.colorInfoBorder, token.colorInfo],
    success: [token.colorSuccessBg, token.colorSuccessBorder, token.colorSuccess],
    warning: [token.colorWarningBg, token.colorWarningBorder, token.colorWarning],
    error: [token.colorErrorBg, token.colorErrorBorder, token.colorError],
  };
  const [backgroundColor, borderColor, accent] = map[tone];
  return {
    padding: "8px 12px",
    borderRadius: token.borderRadius,
    backgroundColor,
    border: `1px solid ${borderColor}`,
    borderLeft: `4px solid ${accent}`,
  };
}

function renderListItem(item: RichListItem, rc: BlockRenderCtx, key: string) {
  const first = item.children[0];
  const checkbox =
    item.checked !== null ? (
      <input
        type="checkbox"
        checked={item.checked}
        readOnly
        aria-label={item.checked ? "已完成" : "未完成"}
        className="mr-1.5 align-middle"
      />
    ) : null;

  if (item.children.length === 1 && first?.kind === "paragraph") {
    const segs = splitParagraphByBreaks(first.children, first.startLine);
    if (segs.length <= 1) {
      const seg = segs[0];
      const lineNo = seg?.lineNo ?? item.startLine;
      const res = renderRichInlineNodes(
        seg?.nodes ?? first.children,
        rc.inlineCtx,
        rc.token,
        `${key}-p`,
      );
      const isFocused = rc.focusedLine === lineNo;
      const activeIdx = res.matchedActiveColorIndex;
      return (
        <li
          key={item.startLine}
          data-line-no={lineNo}
          data-highlighted={isFocused || activeIdx !== null ? "true" : undefined}
          className="py-0.5 pr-4"
          style={getRichHighlightStyle(rc.token, isFocused, activeIdx)}
        >
          {checkbox}
          {res.elements}
        </li>
      );
    }
    return (
      <li key={item.startLine} className="py-0.5 pr-4">
        {segs.map((seg, idx) => {
          const res = renderRichInlineNodes(seg.nodes, rc.inlineCtx, rc.token, `${key}-p-${idx}`);
          const isFocused = rc.focusedLine === seg.lineNo;
          const activeIdx = res.matchedActiveColorIndex;
          return (
            <div
              key={`${key}-seg-${seg.lineNo}-${idx}`}
              data-line-no={seg.lineNo}
              data-highlighted={isFocused || activeIdx !== null ? "true" : undefined}
              className="whitespace-pre-wrap break-words"
              style={getRichHighlightStyle(rc.token, isFocused, activeIdx)}
            >
              {idx === 0 ? checkbox : null}
              {res.elements.length > 0 ? res.elements : "\u00A0"}
            </div>
          );
        })}
      </li>
    );
  }

  const isFocused = rc.focusedLine === item.startLine;
  return (
    <li
      key={item.startLine}
      data-line-no={item.startLine}
      data-highlighted={isFocused ? "true" : undefined}
      className="py-0.5 pr-4"
      style={getRichHighlightStyle(rc.token, isFocused, null)}
    >
      {checkbox}
      {item.children.map((c, i) => renderBlock(c, rc, `${key}-${i}`))}
    </li>
  );
}

function renderCodeBlock(
  block: Extract<RichBlockNode, { kind: "code" }>,
  rc: BlockRenderCtx,
  key: string,
) {
  const { token, focusedLine, showLineNumbers } = rc;
  return (
    <pre
      key={key}
      className="mx-4 my-2 overflow-x-auto rounded-[6px] p-3 font-mono"
      style={{
        backgroundColor: token.colorBgLayout,
        border: `1px solid ${token.colorBorderSecondary}`,
      }}
    >
      {block.lines.map((line) => {
        const isFocused = focusedLine === line.lineNo;
        return (
          <span
            key={line.lineNo}
            data-line-no={line.lineNo}
            data-code-line="true"
            data-highlighted={isFocused ? "true" : undefined}
            className="block whitespace-pre"
            style={{ color: token.colorText, ...getRichHighlightStyle(token, isFocused, null) }}
          >
            {showLineNumbers ? (
              <span
                className="inline-block w-8 select-none pr-3 text-right tabular-nums"
                style={{ color: token.colorTextTertiary }}
              >
                {line.lineNo}
              </span>
            ) : null}
            {line.text || "\u00A0"}
          </span>
        );
      })}
    </pre>
  );
}

function renderBlock(block: RichBlockNode, rc: BlockRenderCtx, key: string): ReactNode {
  const { token, focusedLine, inlineCtx } = rc;
  switch (block.kind) {
    case "heading": {
      const res = renderRichInlineNodes(block.children, inlineCtx, token, `${key}-h`);
      return (
        <RichBlockRow
          key={key}
          lineNo={block.startLine}
          isFocusedLine={focusedLine === block.startLine}
          matchedActiveColorIndex={res.matchedActiveColorIndex}
          rc={rc}
        >
          <Typography.Title
            level={HEADING_LEVEL[block.depth]}
            className="mt-3 mb-1 whitespace-pre-wrap break-words"
            style={{ color: token.colorTextHeading }}
          >
            {res.elements}
          </Typography.Title>
        </RichBlockRow>
      );
    }
    case "paragraph":
      return splitParagraphByBreaks(block.children, block.startLine).map((seg, idx) => {
        const res = renderRichInlineNodes(seg.nodes, inlineCtx, token, `${key}-p-${idx}`);
        return (
          <RichBlockRow
            key={`${key}-seg-${seg.lineNo}-${idx}`}
            lineNo={seg.lineNo}
            isFocusedLine={focusedLine === seg.lineNo}
            matchedActiveColorIndex={res.matchedActiveColorIndex}
            rc={rc}
          >
            <Typography.Paragraph
              className="whitespace-pre-wrap break-words"
              style={{ marginBottom: 0, color: token.colorText }}
            >
              {res.elements.length > 0 ? res.elements : "\u00A0"}
            </Typography.Paragraph>
          </RichBlockRow>
        );
      });
    case "blockquote":
      return (
        <div
          key={key}
          className="mx-4 my-2 rounded-[6px] py-2 pl-3 pr-2"
          style={{
            backgroundColor: token.colorFillQuaternary,
            borderLeft: `3px solid ${token.colorBorder}`,
          }}
        >
          {block.children.map((c, i) => renderBlock(c, rc, `${key}-bq-${i}`))}
        </div>
      );
    case "callout": {
      const titleFocused = focusedLine === block.titleLineNo;
      return (
        <div key={key} className="mx-4 my-2" style={getCalloutStyle(block.tone, token)}>
          <div
            data-line-no={block.titleLineNo}
            data-highlighted={titleFocused ? "true" : undefined}
            className="mb-1"
            style={getRichHighlightStyle(token, titleFocused, null)}
          >
            <Typography.Text strong>{block.title}</Typography.Text>
          </div>
          {block.children.map((c, i) => renderBlock(c, rc, `${key}-co-${i}`))}
        </div>
      );
    }
    case "table":
      return (
        <div key={key} className="mx-4 my-2 overflow-x-auto">
          <table
            style={{
              width: "100%",
              borderCollapse: "collapse",
              border: `1px solid ${token.colorBorderSecondary}`,
            }}
          >
            <thead>{renderRichTableRow(block.header, block.align, true, rc)}</thead>
            <tbody>{block.rows.map((r) => renderRichTableRow(r, block.align, false, rc))}</tbody>
          </table>
        </div>
      );
    case "list": {
      const ListTag = block.ordered ? "ol" : "ul";
      return (
        <ListTag
          key={key}
          start={block.ordered ? block.start : undefined}
          className={block.ordered ? "my-1.5 pl-10 list-decimal" : "my-1.5 pl-10 list-disc"}
        >
          {block.items.map((item) => renderListItem(item, rc, `${key}-${item.startLine}`))}
        </ListTag>
      );
    }
    case "code":
      return renderCodeBlock(block, rc, key);
    case "thematicBreak": {
      const isFocused = focusedLine === block.startLine;
      return (
        <div
          key={key}
          data-line-no={block.startLine}
          data-highlighted={isFocused ? "true" : undefined}
          className="px-4"
          style={getRichHighlightStyle(token, isFocused, null)}
        >
          <Divider className="my-3" />
        </div>
      );
    }
    case "footnoteDefinition":
      return (
        <div
          key={key}
          data-testid="rich-footnote-def"
          className="mx-4 my-1.5 flex items-baseline gap-2 pl-2"
          style={{ borderLeft: `2px solid ${token.colorBorderSecondary}` }}
        >
          <span className="micro shrink-0 font-mono" style={{ color: token.colorTextTertiary }}>
            [{block.label}]
          </span>
          <div className="min-w-0 flex-1">
            {block.children.map((c, i) => renderBlock(c, rc, `${key}-fn-${i}`))}
          </div>
        </div>
      );
  }
}

export function RichMarkdownBlocks({
  blocks,
  inlineCtx,
  focusedLine = null,
  showLineNumbers = false,
}: RichMarkdownBlocksProps) {
  const { token } = theme.useToken();
  const rc: BlockRenderCtx = { inlineCtx, focusedLine, showLineNumbers, token };
  return (
    <div className="flex flex-col gap-0.5">
      {blocks.map((block, idx) => renderBlock(block, rc, `blk-${idx}`))}
    </div>
  );
}
