import { getConceptPaletteVars } from "@/lib/concept-palette";
import { copyTextToClipboard } from "@/lib/obsidian";
import {
  BookOutlined,
  CheckOutlined,
  CopyOutlined,
  LinkOutlined,
  PlusOutlined,
} from "@ant-design/icons";
import { normalizeTerm } from "@cheeses/shared";
import { Alert, Button, Tooltip, Typography, theme } from "antd";
import { useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { SelectionLinkPanel } from "./SelectionLinkPanel";
import type { TextSelectionCreatePayload } from "./WikilinkMarkdownPreview";
import { computeToolbarPlacement } from "./selection-placement";

export interface SelectionAnchor {
  text: string;
  lineNo: number;
  excerpt: string;
  /** Selection bounding box in viewport coordinates */
  rect: {
    left: number;
    top: number;
    right: number;
    bottom: number;
    width: number;
    height: number;
  };
  /** Preview container bounds in viewport coordinates so side placement stays neatly within the document area */
  containerRight: number;
  containerLeft: number;
}

export interface ExistingConceptOption {
  id: string;
  name: string;
  aliases: string[];
  summary: string;
  /** Assigned palette color index when this concept is already mentioned in the active doc. */
  colorIndex?: number;
}

export interface SelectionToolbarProps {
  anchor: SelectionAnchor | null;
  existingConcepts: ExistingConceptOption[];
  isLinking?: boolean;
  linkError?: string | null;
  onClose: () => void;
  onCreateConcept: (payload: TextSelectionCreatePayload) => void;
  onInspectExistingConcept: (conceptId: string, lineNo: number) => void;
  onLinkExistingConcept: (params: {
    conceptId: string;
    addAsAlias: boolean;
    selectedText: string;
    lineNo: number;
    excerpt: string;
  }) => void;
}

export function SelectionToolbar({
  anchor,
  existingConcepts,
  isLinking = false,
  linkError = null,
  onClose,
  onCreateConcept,
  onInspectExistingConcept,
  onLinkExistingConcept,
}: SelectionToolbarProps) {
  const toolbarRef = useRef<HTMLDivElement | null>(null);
  const lastAnchorKeyRef = useRef<string>("");
  const [copied, setCopied] = useState(false);
  const [linkPanelOpen, setLinkPanelOpen] = useState(false);
  const [selectedConceptId, setSelectedConceptId] = useState<string>("");
  const [addAsAlias, setAddAsAlias] = useState(true);
  const { token } = theme.useToken();

  const anchorKey = anchor ? `${anchor.lineNo}:${anchor.text}` : "";

  // Reset local panel state ONLY when the selection anchor itself actually changes
  // (NEVER reset on background React Query refreshes of existingConcepts!)
  useEffect(() => {
    if (anchorKey === lastAnchorKeyRef.current) return;
    lastAnchorKeyRef.current = anchorKey;

    if (!anchorKey) {
      setLinkPanelOpen(false);
      setSelectedConceptId("");
      setCopied(false);
      return;
    }
    setLinkPanelOpen(false);
    setSelectedConceptId(existingConcepts[0]?.id ?? "");
    setAddAsAlias((anchor?.text.length ?? 0) <= 24);
    setCopied(false);
  }, [anchorKey, anchor?.text.length, existingConcepts]);

  const matchedConcepts = useMemo<ExistingConceptOption[]>(() => {
    if (!anchor) return [];
    const norm = normalizeTerm(anchor.text);
    if (!norm) return [];
    const byName: ExistingConceptOption[] = [];
    const byAlias: ExistingConceptOption[] = [];
    for (const c of existingConcepts) {
      if (normalizeTerm(c.name) === norm) {
        byName.push(c);
      } else if (c.aliases.some((a) => normalizeTerm(a) === norm)) {
        byAlias.push(c);
      }
    }
    return [...byName, ...byAlias];
  }, [anchor, existingConcepts]);

  const matchedExisting = matchedConcepts.length === 1 ? matchedConcepts[0]! : null;
  const hasMultipleMatches = matchedConcepts.length >= 2;

  // Dismiss on Escape or click genuinely outside the toolbar and Ant Design Select dropdown.
  // While linkPanelOpen or multi-candidate card is open, do NOT auto-close on residual scroll
  // events (e.g. smooth scrollIntoView or Select virtual-list micro-scrolls) to prevent flash-close.
  useEffect(() => {
    if (!anchor) return;

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        onClose();
      }
    };

    const handleMouseDown = (event: MouseEvent) => {
      const target = event.target as HTMLElement | null;
      if (!target) return;
      if (toolbarRef.current?.contains(target)) return;
      if (target.closest(".ant-select-dropdown")) return;
      onClose();
    };

    const handleScroll = (event: Event) => {
      if (linkPanelOpen || hasMultipleMatches) return;
      const target = event.target;
      if (target instanceof HTMLElement) {
        if (target.closest(".ant-select-dropdown")) return;
        if (toolbarRef.current?.contains(target)) return;
      }
      onClose();
    };

    window.addEventListener("keydown", handleKeyDown);
    window.addEventListener("mousedown", handleMouseDown, true);
    window.addEventListener("scroll", handleScroll, true);
    window.addEventListener("resize", onClose);
    return () => {
      window.removeEventListener("keydown", handleKeyDown);
      window.removeEventListener("mousedown", handleMouseDown, true);
      window.removeEventListener("scroll", handleScroll, true);
      window.removeEventListener("resize", onClose);
    };
  }, [anchor, linkPanelOpen, hasMultipleMatches, onClose]);

  if (!anchor || typeof document === "undefined") {
    return null;
  }

  const estimatedWidth = hasMultipleMatches
    ? 404
    : linkPanelOpen
      ? 340
      : matchedExisting
        ? 360
        : 284;
  const estimatedHeight = hasMultipleMatches
    ? 48 + Math.min(matchedConcepts.length, 4) * 58
    : linkPanelOpen
      ? 230
      : 44;
  const {
    placement,
    left: rawLeft,
    top: clampedTop,
    caretOffsetY,
  } = computeToolbarPlacement(
    anchor,
    estimatedWidth,
    hasMultipleMatches || linkPanelOpen ? 24 : estimatedHeight / 2,
    estimatedHeight,
  );

  const effectiveConceptId = selectedConceptId || existingConcepts[0]?.id || "";

  const handleCopy = async () => {
    const ok = await copyTextToClipboard(anchor.text);
    if (ok) {
      setCopied(true);
      window.setTimeout(() => {
        setCopied(false);
        onClose();
      }, 650);
    }
  };

  const openCreateDrawer = (existingConflictName?: string) => {
    const payload: TextSelectionCreatePayload = {
      text: anchor.text,
      lineNo: anchor.lineNo,
      excerpt: anchor.excerpt,
      ...(existingConflictName ? { existingConflictName } : {}),
    };
    window.getSelection()?.removeAllRanges();
    onClose();
    onCreateConcept(payload);
  };

  const caretStyle =
    placement === "right"
      ? {
          left: -5,
          top: caretOffsetY,
          transform: "translateY(-50%) rotate(45deg)",
          borderLeft: `1px solid ${token.colorBorder}`,
          borderBottom: `1px solid ${token.colorBorder}`,
        }
      : {
          right: -5,
          top: caretOffsetY,
          transform: "translateY(-50%) rotate(45deg)",
          borderRight: `1px solid ${token.colorBorder}`,
          borderTop: `1px solid ${token.colorBorder}`,
        };

  const content = (
    <div
      ref={toolbarRef}
      role="toolbar"
      aria-label="划词概念工具条"
      data-testid="selection-floating-toolbar"
      data-placement={placement}
      style={{
        position: "fixed",
        left: rawLeft,
        top: clampedTop,
        zIndex: 1050,
      }}
      onMouseDown={(e) => {
        e.stopPropagation();
        // Keep text selection alive when clicking toolbar buttons; allow Select & Checkbox to work naturally
        const target = e.target as HTMLElement | null;
        if (!target?.closest("input, .ant-select, .ant-checkbox-wrapper")) {
          e.preventDefault();
        }
      }}
      onMouseUp={(e) => {
        // Prevent React synthetic mouseup from bubbling across createPortal into WikilinkMarkdownPreview
        e.stopPropagation();
      }}
    >
      <div
        className="relative rounded-[8px]"
        style={{
          background: token.colorBgContainer,
          border: `1px solid ${token.colorBorder}`,
          boxShadow: "0 8px 24px rgba(15, 23, 42, 0.14), 0 2px 6px rgba(15, 23, 42, 0.08)",
        }}
      >
        {/* Side pointer caret pointing horizontally toward the selected text */}
        <span
          aria-hidden="true"
          className="pointer-events-none absolute h-2.5 w-2.5"
          style={{
            ...caretStyle,
            background: token.colorBgContainer,
          }}
        />

        {/* Primary floating toolbar row */}
        <div className="flex items-center gap-1 whitespace-nowrap px-2 py-1.5">
          <Tooltip title={copied ? "已复制" : "复制选中文本"}>
            <Button
              type="text"
              size="small"
              icon={<span aria-hidden="true">{copied ? <CheckOutlined /> : <CopyOutlined />}</span>}
              onClick={handleCopy}
              data-testid="selection-copy-btn"
            >
              {copied ? "已复制" : "复制"}
            </Button>
          </Tooltip>

          <span
            className="mx-0.5 h-4 w-px"
            style={{ background: token.colorBorderSecondary }}
            aria-hidden="true"
          />

          {hasMultipleMatches ? (
            <>
              <span className="min-w-0 flex-1 truncate" style={{ color: token.colorTextSecondary }}>
                匹配 {matchedConcepts.length} 个同名概念
              </span>
              <Tooltip title="语义不同？用原名另建一个独立概念">
                <Button
                  type="text"
                  size="small"
                  icon={
                    <span aria-hidden="true">
                      <PlusOutlined />
                    </span>
                  }
                  onClick={() => openCreateDrawer(matchedConcepts[0]?.name)}
                  data-testid="selection-create-disambiguated-btn"
                >
                  另建
                </Button>
              </Tooltip>
            </>
          ) : matchedExisting ? (
            <>
              <Button
                type="primary"
                size="small"
                icon={
                  <span aria-hidden="true">
                    <BookOutlined />
                  </span>
                }
                onClick={() => {
                  window.getSelection()?.removeAllRanges();
                  onInspectExistingConcept(matchedExisting.id, anchor.lineNo);
                  onClose();
                }}
                data-testid="selection-inspect-existing-btn"
              >
                查看「{matchedExisting.name}」
              </Button>

              <Button
                size="small"
                icon={
                  <span aria-hidden="true">
                    <LinkOutlined />
                  </span>
                }
                loading={isLinking}
                onClick={() => {
                  onLinkExistingConcept({
                    conceptId: matchedExisting.id,
                    addAsAlias: false,
                    selectedText: anchor.text,
                    lineNo: anchor.lineNo,
                    excerpt: anchor.excerpt,
                  });
                }}
                data-testid="selection-quick-link-existing-btn"
              >
                关联此句
              </Button>

              <Tooltip title="语义不同？用原名另建一个独立概念">
                <Button
                  type="text"
                  size="small"
                  icon={
                    <span aria-hidden="true">
                      <PlusOutlined />
                    </span>
                  }
                  onClick={() => openCreateDrawer(matchedExisting.name)}
                  data-testid="selection-create-disambiguated-btn"
                >
                  另建
                </Button>
              </Tooltip>
            </>
          ) : (
            <>
              <Button
                type="primary"
                size="small"
                icon={
                  <span aria-hidden="true">
                    <PlusOutlined />
                  </span>
                }
                onClick={() => openCreateDrawer()}
                data-testid="selection-create-concept-btn"
              >
                新建概念
              </Button>

              <Button
                size="small"
                type={linkPanelOpen ? "default" : "text"}
                disabled={existingConcepts.length === 0}
                icon={
                  <span aria-hidden="true">
                    <LinkOutlined />
                  </span>
                }
                onClick={() => setLinkPanelOpen((prev) => !prev)}
                data-testid="selection-link-existing-btn"
              >
                关联已有
              </Button>
            </>
          )}
        </div>

        {/* Error banner for single-match quick-link failures (P1 fix) */}
        {linkError && matchedExisting && !hasMultipleMatches ? (
          <div
            className="px-2.5 py-2"
            style={{ borderTop: `1px solid ${token.colorBorderSecondary}` }}
            data-testid="selection-link-error"
          >
            <Alert type="error" showIcon title={linkError} />
          </div>
        ) : null}

        {/* Multi-candidate list when selection or unbound wikilink matches >= 2 homonyms (2A / AC-R3-04) */}
        {hasMultipleMatches ? (
          <div
            className="max-h-[232px] w-[404px] space-y-1.5 overflow-y-auto px-2.5 py-2"
            style={{ borderTop: `1px solid ${token.colorBorderSecondary}` }}
            data-testid="selection-multi-candidate-list"
          >
            {linkError ? (
              <div data-testid="selection-link-error">
                <Alert type="error" showIcon title={linkError} />
              </div>
            ) : null}
            {matchedConcepts.map((candidate) => {
              const dotColor =
                candidate.colorIndex !== undefined
                  ? getConceptPaletteVars(candidate.colorIndex).dot
                  : token.colorTextTertiary;
              return (
                <div
                  key={candidate.id}
                  className="flex items-center justify-between gap-2 rounded-[6px] px-2 py-1.5"
                  style={{
                    background: token.colorFillQuaternary,
                    border: `1px solid ${token.colorBorderSecondary}`,
                  }}
                  data-testid="selection-multi-candidate-item"
                  data-concept-id={candidate.id}
                >
                  <div className="min-w-0 flex-1">
                    <div className="flex min-w-0 items-center gap-1.5">
                      <span
                        className="h-2 w-2 shrink-0 rounded-full"
                        style={{ backgroundColor: dotColor }}
                        aria-hidden="true"
                      />
                      <span className="truncate font-medium" style={{ color: token.colorText }}>
                        {candidate.name}
                      </span>
                    </div>
                    <Typography.Text
                      type="secondary"
                      ellipsis={{ tooltip: candidate.summary }}
                      className="block pl-3.5"
                    >
                      {candidate.summary || "暂无简介"}
                    </Typography.Text>
                  </div>

                  <div className="flex shrink-0 items-center gap-1">
                    <Button
                      size="small"
                      type="text"
                      onClick={() => {
                        window.getSelection()?.removeAllRanges();
                        onInspectExistingConcept(candidate.id, anchor.lineNo);
                        onClose();
                      }}
                      data-testid="selection-candidate-inspect-btn"
                    >
                      查看
                    </Button>
                    <Button
                      size="small"
                      type="primary"
                      loading={isLinking}
                      onClick={() => {
                        onLinkExistingConcept({
                          conceptId: candidate.id,
                          addAsAlias: false,
                          selectedText: anchor.text,
                          lineNo: anchor.lineNo,
                          excerpt: anchor.excerpt,
                        });
                      }}
                      data-testid="selection-candidate-link-btn"
                    >
                      关联此句
                    </Button>
                  </div>
                </div>
              );
            })}
          </div>
        ) : null}

        {/* Inline compact sub-panel for linking selection to an existing concept (zero source .md write) */}
        {linkPanelOpen && !matchedExisting && !hasMultipleMatches ? (
          <SelectionLinkPanel
            anchor={anchor}
            existingConcepts={existingConcepts}
            isLinking={isLinking}
            linkError={linkError}
            effectiveConceptId={effectiveConceptId}
            onSelectConcept={setSelectedConceptId}
            addAsAlias={addAsAlias}
            onAddAsAliasChange={setAddAsAlias}
            onCancel={() => setLinkPanelOpen(false)}
            onConfirm={() => {
              onLinkExistingConcept({
                conceptId: effectiveConceptId,
                addAsAlias,
                selectedText: anchor.text,
                lineNo: anchor.lineNo,
                excerpt: anchor.excerpt,
              });
            }}
          />
        ) : null}
      </div>
    </div>
  );

  return createPortal(content, document.body);
}
