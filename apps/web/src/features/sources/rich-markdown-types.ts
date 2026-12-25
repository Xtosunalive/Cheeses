/**
 * cheeses v3.9 W2（#145 / ADR-129）文档只读富渲染纯 AST 块树与行内节点契约。
 * Stage 1 串行锁定：H-2A（解析与安全纯内核）与 H-2B（块级与行内渲染器）共同依赖本文件。
 */

export type RichCalloutTone = "info" | "success" | "warning" | "error";

export type RichTableAlign = "left" | "center" | "right" | null;

export type RichInlineNode =
  | {
      readonly kind: "text";
      readonly value: string;
      readonly lineNo: number;
      readonly columnOffset: number;
    }
  | {
      readonly kind: "strong";
      readonly children: readonly RichInlineNode[];
      readonly lineNo: number;
    }
  | {
      readonly kind: "emphasis";
      readonly children: readonly RichInlineNode[];
      readonly lineNo: number;
    }
  | {
      readonly kind: "delete";
      readonly children: readonly RichInlineNode[];
      readonly lineNo: number;
    }
  | {
      readonly kind: "inlineCode";
      readonly value: string;
      readonly lineNo: number;
    }
  | {
      readonly kind: "break";
      readonly lineNo: number;
    }
  | {
      readonly kind: "link";
      readonly url: string;
      readonly safeUrl: string | null;
      readonly title: string | null;
      readonly children: readonly RichInlineNode[];
      readonly lineNo: number;
    }
  | {
      readonly kind: "image";
      readonly url: string;
      readonly safeUrl: string | null;
      readonly alt: string;
      readonly title: string | null;
      readonly lineNo: number;
    }
  | {
      readonly kind: "footnoteReference";
      readonly identifier: string;
      readonly label: string;
      readonly lineNo: number;
    };

interface RichTableCell {
  readonly children: readonly RichInlineNode[];
}

export interface RichTableRow {
  readonly lineNo: number;
  readonly cells: readonly RichTableCell[];
}

export interface RichListItem {
  readonly startLine: number;
  readonly endLine: number;
  readonly checked: boolean | null;
  readonly children: readonly RichBlockNode[];
}

interface RichCodeLine {
  readonly lineNo: number;
  readonly text: string;
}

export type RichBlockNode =
  | {
      readonly kind: "heading";
      readonly depth: 1 | 2 | 3 | 4 | 5 | 6;
      readonly startLine: number;
      readonly endLine: number;
      readonly children: readonly RichInlineNode[];
    }
  | {
      readonly kind: "paragraph";
      readonly startLine: number;
      readonly endLine: number;
      readonly children: readonly RichInlineNode[];
    }
  | {
      readonly kind: "blockquote";
      readonly startLine: number;
      readonly endLine: number;
      readonly children: readonly RichBlockNode[];
    }
  | {
      readonly kind: "callout";
      readonly calloutType: string;
      readonly tone: RichCalloutTone;
      readonly title: string;
      readonly titleLineNo: number;
      readonly startLine: number;
      readonly endLine: number;
      readonly children: readonly RichBlockNode[];
    }
  | {
      readonly kind: "table";
      readonly startLine: number;
      readonly endLine: number;
      readonly align: readonly RichTableAlign[];
      readonly header: RichTableRow;
      readonly rows: readonly RichTableRow[];
    }
  | {
      readonly kind: "list";
      readonly ordered: boolean;
      readonly start: number;
      readonly startLine: number;
      readonly endLine: number;
      readonly items: readonly RichListItem[];
    }
  | {
      readonly kind: "code";
      readonly lang: string | null;
      readonly startLine: number;
      readonly endLine: number;
      readonly lines: readonly RichCodeLine[];
    }
  | {
      readonly kind: "thematicBreak";
      readonly startLine: number;
      readonly endLine: number;
    }
  | {
      readonly kind: "footnoteDefinition";
      readonly identifier: string;
      readonly label: string;
      readonly startLine: number;
      readonly endLine: number;
      readonly children: readonly RichBlockNode[];
    };

export interface ParsedCalloutHeader {
  readonly calloutType: string;
  readonly tone: RichCalloutTone;
  readonly title: string;
}
