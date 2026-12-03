import { copyTextToClipboard } from "@/lib/obsidian";
import {
  BookOutlined,
  CheckOutlined,
  CopyOutlined,
  LinkOutlined,
  PlusOutlined,
} from "@ant-design/icons";
import { normalizeTerm } from "@cheeses/shared";
import { Button, Tooltip, theme } from "antd";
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

  // Dismiss on Escape or click genuinely outside the toolbar and Ant Design Select dropdown.
  // While linkPanelOpen is true, do NOT auto-close on scroll events (opening Ant Design Select
  // triggers internal virtual-list / focus micro-scrolls that previously caused the flash-close bug).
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
      if (linkPanelOpen) return;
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
  }, [anchor, linkPanelOpen, onClose]);

  const matchedExisting = useMemo(() => {
    if (!anchor) return null;
    const norm = normalizeTerm(anchor.text);
    if (!norm) return null;
    return (
      existingConcepts.find(
        (c) => normalizeTerm(c.name) === norm || c.aliases.some((a) => normalizeTerm(a) === norm),
      ) ?? null
    );
  }, [anchor, existingConcepts]);

  if (!anchor || typeof document === "undefined") {
    return null;
  }

  const estimatedWidth = linkPanelOpen ? 340 : matchedExisting ? 360 : 284;
  const estimatedHeight = linkPanelOpen ? 230 : 44;
  const {
    placement,
    left: rawLeft,
    top: clampedTop,
    caretOffsetY,
  } = computeToolbarPlacement(
    anchor,
    estimatedWidth,
    linkPanelOpen ? 24 : estimatedHeight / 2,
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

          {matchedExisting ? (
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

              <Tooltip title="语义不同？另建一个带区分后缀的新概念">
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

        {/* Inline compact sub-panel for linking selection to an existing concept (zero source .md write) */}
        {linkPanelOpen && !matchedExisting ? (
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
