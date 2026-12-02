import { copyTextToClipboard } from "@/lib/obsidian";
import {
  BookOutlined,
  CheckOutlined,
  CopyOutlined,
  LinkOutlined,
  PlusOutlined,
} from "@ant-design/icons";
import { normalizeTerm } from "@cheeses/shared";
import { Alert, Button as AntButton, Checkbox, Select, Tooltip } from "antd";
import { useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import type { TextSelectionCreatePayload } from "./WikilinkMarkdownPreview";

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

  const viewportWidth = typeof window !== "undefined" ? window.innerWidth : 1440;
  const viewportHeight = typeof window !== "undefined" ? window.innerHeight : 900;

  // Side-aligned placement (right side by default, flips to left side if right space is insufficient)
  // Avoids occupying the top-of-selection slot commonly used by desktop AI assistants (PopClip / Doubao / etc.)
  const estimatedWidth = linkPanelOpen ? 340 : matchedExisting ? 360 : 284;
  const estimatedHeight = linkPanelOpen ? 230 : 44;
  const horizontalGap = 12;

  const rightSpace = viewportWidth - 12 - (anchor.rect.right + horizontalGap);
  const leftSpace = anchor.rect.left - horizontalGap - 12;

  const placement: "right" | "left" =
    rightSpace >= estimatedWidth || rightSpace >= leftSpace ? "right" : "left";

  const rawLeft =
    placement === "right"
      ? Math.min(anchor.rect.right + horizontalGap, viewportWidth - estimatedWidth - 12)
      : Math.max(12, anchor.rect.left - horizontalGap - estimatedWidth);

  const selectionCenterY = anchor.rect.top + Math.max(anchor.rect.height, 20) / 2;
  const rawTop = selectionCenterY - (linkPanelOpen ? 24 : estimatedHeight / 2);
  const clampedTop = Math.max(
    60,
    Math.min(Math.max(60, viewportHeight - estimatedHeight - 16), rawTop),
  );
  const caretOffsetY = Math.max(14, Math.min(estimatedHeight - 14, selectionCenterY - clampedTop));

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
        className="relative rounded-[8px] border border-[var(--border-strong)] bg-[var(--surface-elevated)] shadow-lg"
        style={{
          boxShadow: "0 8px 24px rgba(15, 23, 42, 0.14), 0 2px 6px rgba(15, 23, 42, 0.08)",
        }}
      >
        {/* Side pointer caret pointing horizontally toward the selected text */}
        <span
          aria-hidden="true"
          className="pointer-events-none absolute h-2.5 w-2.5 bg-[var(--surface-elevated)]"
          style={
            placement === "right"
              ? {
                  left: -5,
                  top: caretOffsetY,
                  transform: "translateY(-50%) rotate(45deg)",
                  borderLeft: "1px solid var(--border-strong)",
                  borderBottom: "1px solid var(--border-strong)",
                }
              : {
                  right: -5,
                  top: caretOffsetY,
                  transform: "translateY(-50%) rotate(45deg)",
                  borderRight: "1px solid var(--border-strong)",
                  borderTop: "1px solid var(--border-strong)",
                }
          }
        />

        {/* Primary floating toolbar row */}
        <div className="flex items-center gap-1 px-2 py-1.5 whitespace-nowrap">
          <Tooltip title={copied ? "已复制" : "复制选中文本"}>
            <AntButton
              type="text"
              size="small"
              icon={<span aria-hidden="true">{copied ? <CheckOutlined /> : <CopyOutlined />}</span>}
              onClick={handleCopy}
              data-testid="selection-copy-btn"
            >
              {copied ? "已复制" : "复制"}
            </AntButton>
          </Tooltip>

          <span className="h-4 w-px bg-[var(--border-hairline)] mx-0.5" aria-hidden="true" />

          {matchedExisting ? (
            <>
              <AntButton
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
              </AntButton>

              <AntButton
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
              </AntButton>

              <Tooltip title="语义不同？另建一个带区分后缀的新概念">
                <AntButton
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
                </AntButton>
              </Tooltip>
            </>
          ) : (
            <>
              <AntButton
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
              </AntButton>

              <AntButton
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
              </AntButton>
            </>
          )}
        </div>

        {/* Inline compact sub-panel for linking selection to an existing concept (zero source .md write) */}
        {linkPanelOpen && !matchedExisting ? (
          <div
            className="w-[340px] border-t-hairline px-3 py-2.5 space-y-2.5"
            data-testid="selection-link-panel"
          >
            <div className="flex items-center justify-between gap-2 t-12 text-[var(--text-muted)]">
              <span className="truncate">
                将「<span className="font-medium text-[var(--text-primary)]">{anchor.text}</span>
                」关联到已有概念
              </span>
              <span className="font-mono shrink-0">L{anchor.lineNo}</span>
            </div>

            {linkError ? <Alert type="error" showIcon title={linkError} /> : null}

            <Select<string>
              className="w-full"
              size="middle"
              showSearch
              optionFilterProp="label"
              placeholder="选择目标已确认概念"
              value={effectiveConceptId || undefined}
              onChange={(val) => setSelectedConceptId(val)}
              getPopupContainer={(trigger) => trigger.parentElement ?? document.body}
              options={existingConcepts.map((c) => ({
                value: c.id,
                label: c.name,
              }))}
              data-testid="selection-link-concept-select"
            />

            <Checkbox
              checked={addAsAlias}
              onChange={(e) => setAddAsAlias(e.target.checked)}
              data-testid="selection-link-as-alias"
            >
              <span className="t-12 text-[var(--text-secondary)]">
                同时将「{anchor.text}」记为别名（不改原文）
              </span>
            </Checkbox>

            <div className="flex items-center justify-end gap-1.5 pt-0.5">
              <AntButton size="small" onClick={() => setLinkPanelOpen(false)} disabled={isLinking}>
                取消
              </AntButton>
              <AntButton
                type="primary"
                size="small"
                loading={isLinking}
                disabled={!effectiveConceptId}
                onClick={() => {
                  onLinkExistingConcept({
                    conceptId: effectiveConceptId,
                    addAsAlias,
                    selectedText: anchor.text,
                    lineNo: anchor.lineNo,
                    excerpt: anchor.excerpt,
                  });
                }}
                data-testid="btn-confirm-link-existing"
              >
                确认关联
              </AntButton>
            </div>
          </div>
        ) : null}
      </div>
    </div>
  );

  return createPortal(content, document.body);
}
