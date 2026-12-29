import { type DocumentResolvedLink, normalizeTerm } from "@cheeses/shared";
import type { ReactNode } from "react";
import { renderDocumentLinkPill } from "./document-link-pill";
import {
  type RenderConceptPillDeps,
  renderAmbiguousWikilinkPill,
  renderConceptPill,
  renderPlainSegment,
  renderUnresolvedWikilinkPill,
} from "./wikilink-pill-primitives";
import {
  type DocumentConceptTokenInfo,
  type PlainTextMatcher,
  WIKILINK_REGEX,
  extractWikilinkTarget,
} from "./wikilink-utils";

/**
 * 阅读行内药丸编排版（v3.6.2 / M41）：`renderLineTokens` 按双链 / 文档链接 / 证据概念
 * 组装行内节点；渲染原语见 `wikilink-pill-primitives.tsx`。新增 `columnOffset` 入参，
 * 供阅读态剥离 `#` / `>` 行首标记后校正服务端列号定位。
 */

export interface RenderLineResult {
  nodes: ReactNode[];
  matchedActiveColorIndex: number | null;
}

export function renderLineTokens(
  line: string,
  lineNo: number,
  targetConceptMap: Map<string, DocumentConceptTokenInfo> | undefined,
  matcher: PlainTextMatcher | null,
  deps: RenderConceptPillDeps,
  columnOffset = 0,
): RenderLineResult {
  const parts: ReactNode[] = [];
  let matchedActiveColorIndex: number | null = null;
  let lastIndex = 0;
  let match: RegExpExecArray | null = null;
  WIKILINK_REGEX.lastIndex = 0;
  const lineMap = deps.lineBindingByLine?.get(lineNo);
  const consumedDocLinkOffsets = new Set<number>();

  const trackActive = (colorIdx: number) => {
    matchedActiveColorIndex = colorIdx;
  };

  while (true) {
    match = WIKILINK_REGEX.exec(line);
    if (!match) break;

    if (match.index > lastIndex) {
      const plainChunk = line.slice(lastIndex, match.index);
      parts.push(
        ...renderPlainSegment(
          plainChunk,
          lineNo,
          lastIndex,
          matcher,
          deps,
          trackActive,
          columnOffset,
        ),
      );
    }

    const fullToken = match[0];
    const rawInner = match[1] ?? "";
    const rawTargetPart = rawInner.split("|")[0]?.trim() ?? "";
    const lineDocLinks = deps.documentLinksByLine?.get(lineNo);
    const resolvedDocLink =
      lineDocLinks?.find(
        (l) =>
          l.link_kind === "wikilink" &&
          l.status === "resolved" &&
          l.target_document_id &&
          !consumedDocLinkOffsets.has(l.offset) &&
          l.column === match!.index + 1 + columnOffset,
      ) ??
      lineDocLinks?.find(
        (l) =>
          l.link_kind === "wikilink" &&
          l.status === "resolved" &&
          l.target_document_id &&
          !consumedDocLinkOffsets.has(l.offset) &&
          rawTargetPart.length > 0 &&
          l.raw_target === rawTargetPart,
      );

    if (resolvedDocLink && deps.onOpenDocumentLink) {
      consumedDocLinkOffsets.add(resolvedDocLink.offset);
      parts.push(
        renderDocumentLinkPill(
          `docwl-${lineNo}-${match.index}`,
          resolvedDocLink.display_text || fullToken,
          resolvedDocLink,
          deps.onOpenDocumentLink,
        ),
      );
      lastIndex = match.index + fullToken.length;
      continue;
    }

    const targetName = extractWikilinkTarget(rawInner);
    const normKey = normalizeTerm(targetName);
    const lineExactInfo = normKey ? lineMap?.get(normKey) : undefined;
    const ambiguousItem =
      !lineExactInfo && normKey
        ? deps.ambiguousByLineTarget?.get(`${lineNo}::${normKey}`)
        : undefined;

    if (ambiguousItem) {
      parts.push(
        renderAmbiguousWikilinkPill(`amb-${lineNo}-${match.index}`, fullToken, ambiguousItem, deps),
      );
    } else {
      const info = lineExactInfo ?? (normKey ? targetConceptMap?.get(normKey) : undefined);
      const unresolvedDocLink = info
        ? undefined
        : lineDocLinks?.find(
            (l) =>
              l.link_kind === "wikilink" &&
              l.status === "unresolved" &&
              !consumedDocLinkOffsets.has(l.offset) &&
              (l.column === match!.index + 1 + columnOffset ||
                (rawTargetPart.length > 0 && l.raw_target === rawTargetPart)),
          );
      if (unresolvedDocLink) {
        consumedDocLinkOffsets.add(unresolvedDocLink.offset);
        parts.push(renderUnresolvedWikilinkPill(`unres-${lineNo}-${match.index}`, fullToken));
        lastIndex = match.index + fullToken.length;
        continue;
      }
      const pill = renderConceptPill(
        `wl-${lineNo}-${match.index}`,
        fullToken,
        info,
        lineNo,
        "wikilink",
        deps,
      );
      if (pill.isActive) {
        matchedActiveColorIndex = pill.colorIndex;
      }
      parts.push(pill.node);
    }

    lastIndex = match.index + fullToken.length;
  }

  if (lastIndex < line.length) {
    const trailingChunk = line.slice(lastIndex);
    parts.push(
      ...renderPlainSegment(
        trailingChunk,
        lineNo,
        lastIndex,
        matcher,
        deps,
        trackActive,
        columnOffset,
      ),
    );
  }

  return {
    nodes: parts.length > 0 ? parts : ["\u00A0"],
    matchedActiveColorIndex,
  };
}
