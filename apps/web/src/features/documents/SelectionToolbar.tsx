import { copyTextToClipboard } from "@/lib/obsidian";
import { Alert, Button, Tooltip, theme } from "antd";
import { BookmarkPlus, Plus } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { SelectionLinkPanel } from "./SelectionLinkPanel";
import { SelectionMultiMatchList } from "./SelectionMultiMatchList";
import type { TextSelectionCreatePayload } from "./WikilinkMarkdownPreview";
import {
  computeToolbarPlacement,
  findMatchedExistingConcepts,
  useSelectionToolbarDismiss,
} from "./selection-placement";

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
  isStashing?: boolean;
  linkError?: string | null;
  onClose: () => void;
  onStashSelection?: (payload: TextSelectionCreatePayload) => void;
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
  isStashing = false,
  linkError = null,
  onClose,
  onStashSelection,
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

  const matchedConcepts = useMemo<ExistingConceptOption[]>(
    () => (anchor ? findMatchedExistingConcepts(anchor.text, existingConcepts) : []),
    [anchor, existingConcepts],
  );

  const matchedExisting = matchedConcepts.length === 1 ? matchedConcepts[0]! : null;
  const hasMultipleMatches = matchedConcepts.length >= 2;

  useSelectionToolbarDismiss({
    active: Boolean(anchor),
    lockScroll: linkPanelOpen || hasMultipleMatches,
    toolbarRef,
    onClose,
  });

  if (!anchor || typeof document === "undefined") {
    return null;
  }

  // 宽度估算跟随主行按钮的实际内容，只参与右缘钳位与左右翻折判断
  const estimatedWidth = hasMultipleMatches
    ? 382
    : linkPanelOpen
      ? 318
      : matchedExisting
        ? 250
        : onStashSelection
          ? 304
          : 196;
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
            <Button type="text" size="small" onClick={handleCopy} data-testid="selection-copy-btn">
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
                  onClick={() => openCreateDrawer(matchedExisting.name)}
                  data-testid="selection-create-disambiguated-btn"
                >
                  另建
                </Button>
              </Tooltip>
            </>
          ) : (
            <>
              {onStashSelection ? (
                <Tooltip title="暂存为待确认概念（不改原文，稍后悬停即可补全或 1 击确认）">
                  <Button
                    type="primary"
                    size="small"
                    icon={<BookmarkPlus />}
                    loading={isStashing}
                    onClick={() => {
                      const payload: TextSelectionCreatePayload = {
                        text: anchor.text,
                        lineNo: anchor.lineNo,
                        excerpt: anchor.excerpt,
                      };
                      window.getSelection()?.removeAllRanges();
                      onClose();
                      onStashSelection(payload);
                    }}
                    data-testid="selection-stash-pending-btn"
                  >
                    暂存概念
                  </Button>
                </Tooltip>
              ) : null}

              <Tooltip title="立即打开抽屉填写完整概念卡">
                <Button
                  type={onStashSelection ? "default" : "primary"}
                  size="small"
                  aria-label="新建概念"
                  icon={<Plus />}
                  onClick={() => openCreateDrawer()}
                  data-testid="selection-create-concept-btn"
                >
                  {onStashSelection ? "立即建卡" : null}
                </Button>
              </Tooltip>

              <Button
                size="small"
                type={linkPanelOpen ? "default" : "text"}
                disabled={existingConcepts.length === 0}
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
          <SelectionMultiMatchList
            anchor={anchor}
            matchedConcepts={matchedConcepts}
            isLinking={isLinking}
            linkError={linkError}
            onClose={onClose}
            onInspectExistingConcept={onInspectExistingConcept}
            onLinkExistingConcept={onLinkExistingConcept}
          />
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
