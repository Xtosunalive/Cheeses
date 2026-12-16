import { getConceptPaletteVars } from "@/lib/concept-palette";
import {
  type DocumentAmbiguousWikilink,
  type DocumentResolvedLink,
  normalizeTerm,
} from "@cheeses/shared";
import type { ReactNode } from "react";
import { renderDocumentLinkPill } from "./document-link-pill";
import {
  type DocumentConceptTokenInfo,
  type PlainTextMatcher,
  WIKILINK_REGEX,
  extractWikilinkTarget,
} from "./wikilink-utils";

const MD_LINK_REGEX = /\[([^\]]+)\]\((?:<([^>\r\n]+)>|([^)\r\n]+))\)/g;

export interface RenderConceptPillDeps {
  activeEntityKey?: string | null;
  onSelectConcept?: (entityKey: string, lineNo: number) => void;
  lineBindingByLine?: Map<number, Map<string, DocumentConceptTokenInfo>>;
  ambiguousByLineTarget?: Map<string, DocumentAmbiguousWikilink>;
  onSelectAmbiguousWikilink?: (item: DocumentAmbiguousWikilink, element: HTMLElement) => void;
  documentLinksByLine?: Map<number, DocumentResolvedLink[]>;
  onOpenDocumentLink?: (link: DocumentResolvedLink) => void;
}

interface PillResult {
  node: ReactNode;
  isActive: boolean;
  colorIndex: number;
}

function renderConceptPill(
  key: string,
  label: string,
  info: DocumentConceptTokenInfo | undefined,
  lineNo: number,
  matchSource: "wikilink" | "evidence",
  deps: RenderConceptPillDeps,
): PillResult {
  const { activeEntityKey, onSelectConcept } = deps;
  const colorIndex = info?.colorIndex ?? 0;
  const palette = getConceptPaletteVars(colorIndex);
  const isActive = Boolean(activeEntityKey && info?.entityKey === activeEntityKey);
  const isDimmed = Boolean(activeEntityKey && !isActive);

  const commonStyle = {
    backgroundColor: isActive ? palette.activeBg : palette.bg,
    borderWidth: "1px",
    borderStyle: matchSource === "evidence" ? ("dashed" as const) : ("solid" as const),
    borderColor: isActive ? palette.dot : palette.border,
    color: palette.text,
    opacity: isDimmed ? 0.38 : 1,
    boxShadow: isActive ? `0 0 0 2px ${palette.line}` : undefined,
  };

  if (info && onSelectConcept) {
    return {
      isActive,
      colorIndex,
      node: (
        // biome-ignore lint/a11y/useKeyWithClickEvents: keyboard access lives in SidePanel concept rows; focusable button/tabindex breaks native drag-to-select inside inline highlights in Chromium
        <span
          key={key}
          onClick={() => {
            const sel = window.getSelection();
            if (sel && !sel.isCollapsed && sel.toString().trim().length > 0) {
              return;
            }
            onSelectConcept(info.entityKey, lineNo);
          }}
          title={`${info.name}（点击高亮查看要点；划选可复用或另建概念）`}
          className="inline cursor-pointer rounded-[4px] px-1.5 py-0 font-medium align-baseline transition-all duration-150 select-text"
          style={commonStyle}
          data-testid="wikilink-highlight"
          data-match-source={matchSource}
          data-concept-key={info.entityKey}
          data-color-index={colorIndex}
          data-active={isActive ? "true" : undefined}
        >
          {label}
        </span>
      ),
    };
  }

  return {
    isActive,
    colorIndex,
    node: (
      <span
        key={key}
        className="inline rounded-[4px] px-1.5 py-0 font-medium transition-opacity duration-150 select-text"
        style={commonStyle}
        data-testid="wikilink-highlight"
        data-match-source={matchSource}
        data-concept-key={info?.entityKey}
        data-color-index={colorIndex}
        data-active={isActive ? "true" : undefined}
      >
        {label}
      </span>
    ),
  };
}

function renderAmbiguousWikilinkPill(
  key: string,
  label: string,
  ambiguous: DocumentAmbiguousWikilink,
  deps: RenderConceptPillDeps,
): ReactNode {
  const palette = getConceptPaletteVars(0);
  return (
    // biome-ignore lint/a11y/useKeyWithClickEvents: inline select-text span preserves Chromium drag-to-select inside highlights
    <span
      key={key}
      onClick={(event) => {
        const sel = window.getSelection();
        if (sel && !sel.isCollapsed && sel.toString().trim().length > 0) {
          return;
        }
        deps.onSelectAmbiguousWikilink?.(ambiguous, event.currentTarget);
      }}
      title={`「${ambiguous.target}」匹配 ${ambiguous.candidates.length} 个同名概念（点击选择查看或关联此行）`}
      className="inline cursor-pointer rounded-[4px] px-1.5 py-0 font-medium align-baseline transition-all duration-150 select-text"
      style={{
        backgroundColor: palette.bg,
        borderWidth: "1px",
        borderStyle: "dashed",
        borderColor: palette.border,
        color: palette.text,
      }}
      data-testid="ambiguous-wikilink-highlight"
      data-ambiguous-target={ambiguous.target}
      data-ambiguous-line={ambiguous.line}
    >
      {label}
    </span>
  );
}

function renderPlainSegment(
  segment: string,
  lineNo: number,
  segOffset: number,
  matcher: PlainTextMatcher | null,
  deps: RenderConceptPillDeps,
  onMatchedActive: (colorIdx: number) => void,
): ReactNode[] {
  const mdLinks = deps.documentLinksByLine
    ?.get(lineNo)
    ?.filter((l) => l.link_kind === "markdown" && l.status === "resolved" && l.target_document_id);
  if (mdLinks && mdLinks.length > 0 && deps.onOpenDocumentLink) {
    const out: ReactNode[] = [];
    let last = 0;
    MD_LINK_REGEX.lastIndex = 0;
    for (let m = MD_LINK_REGEX.exec(segment); m; m = MD_LINK_REGEX.exec(segment)) {
      const col = segOffset + m.index + 1;
      const resolved = mdLinks.find((l) => l.column === col);
      if (!resolved) continue;
      if (m.index > last) {
        out.push(
          ...renderPlainTextConcepts(
            segment.slice(last, m.index),
            lineNo,
            segOffset + last,
            matcher,
            deps,
            onMatchedActive,
          ),
        );
      }
      out.push(
        renderDocumentLinkPill(
          `mdlink-${lineNo}-${segOffset}-${m.index}`,
          m[1] || m[0],
          resolved,
          deps.onOpenDocumentLink,
        ),
      );
      last = m.index + m[0].length;
    }
    if (last < segment.length) {
      out.push(
        ...renderPlainTextConcepts(
          segment.slice(last),
          lineNo,
          segOffset + last,
          matcher,
          deps,
          onMatchedActive,
        ),
      );
    }
    return out;
  }
  return renderPlainTextConcepts(segment, lineNo, segOffset, matcher, deps, onMatchedActive);
}

function renderPlainTextConcepts(
  segment: string,
  lineNo: number,
  segOffset: number,
  matcher: PlainTextMatcher | null,
  deps: RenderConceptPillDeps,
  onMatchedActive: (colorIdx: number) => void,
): ReactNode[] {
  if (!matcher || !segment) return [segment];

  const out: ReactNode[] = [];
  let last = 0;
  matcher.regex.lastIndex = 0;
  let m: RegExpExecArray | null = null;
  const lineMap = deps.lineBindingByLine?.get(lineNo);

  while (true) {
    m = matcher.regex.exec(segment);
    if (!m) break;
    if (m.index > last) {
      out.push(segment.slice(last, m.index));
    }
    const matchedText = m[0];
    const norm = normalizeTerm(matchedText);
    const lineExact = norm ? lineMap?.get(norm) : undefined;
    const candidates = norm ? (matcher.byNorm.get(norm) ?? []) : [];
    const matchedCandidate =
      lineExact ??
      candidates.find(
        (info) =>
          !info.evidenceLines ||
          info.evidenceLines.length === 0 ||
          info.evidenceLines.includes(lineNo),
      );

    if (matchedCandidate) {
      const pill = renderConceptPill(
        `ev-${lineNo}-${segOffset}-${m.index}`,
        matchedText,
        matchedCandidate,
        lineNo,
        "evidence",
        deps,
      );
      if (pill.isActive) {
        onMatchedActive(pill.colorIndex);
      }
      out.push(pill.node);
    } else {
      out.push(matchedText);
    }
    last = m.index + matchedText.length;
  }

  if (last < segment.length) {
    out.push(segment.slice(last));
  }
  return out;
}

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
      parts.push(...renderPlainSegment(plainChunk, lineNo, lastIndex, matcher, deps, trackActive));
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
          l.column === match!.index + 1,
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
    parts.push(...renderPlainSegment(trailingChunk, lineNo, lastIndex, matcher, deps, trackActive));
  }

  return {
    nodes: parts.length > 0 ? parts : ["\u00A0"],
    matchedActiveColorIndex,
  };
}
