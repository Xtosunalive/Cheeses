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
  rect: {
    left: number;
    top: number;
    right: number;
    bottom: number;
    width: number;
  };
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
  const [copied, setCopied] = useState(false);
  const [linkPanelOpen, setLinkPanelOpen] = useState(false);
  const [selectedConceptId, setSelectedConceptId] = useState<string>("");
  const [addAsAlias, setAddAsAlias] = useState(true);

  const anchorKey = anchor ? `${anchor.lineNo}:${anchor.text}` : "";

  useEffect(() => {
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

  // Dismiss on Escape, click outside toolbar/select-dropdown, or document scroll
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
      const target = event.target as HTMLElement | null;
      if (target?.closest?.(".ant-select-dropdown")) return;
      if (toolbarRef.current && target && toolbarRef.current.contains(target)) return;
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
  }, [anchor, onClose]);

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
  const toolbarHalfWidth = linkPanelOpen ? 168 : 156;
  const selectionCenterX = anchor.rect.left + anchor.rect.width / 2;
  const clampedLeft = Math.max(
    toolbarHalfWidth + 12,
    Math.min(
      Math.max(toolbarHalfWidth + 12, viewportWidth - toolbarHalfWidth - 12),
      selectionCenterX,
    ),
  );
  const arrowOffsetX = Math.max(
    -toolbarHalfWidth + 20,
    Math.min(toolbarHalfWidth - 20, selectionCenterX - clampedLeft),
  );

  // Place above selection with 10px gap by default; auto-flip below when near top bar
  const requiredTopClearance = linkPanelOpen ? 236 : 104;
  const placement: "top" | "bottom" = anchor.rect.top >= requiredTopClearance ? "top" : "bottom";
  const topPx = placement === "top" ? anchor.rect.top - 10 : anchor.rect.bottom + 10;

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

  const content = (
    <div
      ref={toolbarRef}
      role="toolbar"
      aria-label="划词概念工具条"
      data-testid="selection-floating-toolbar"
      data-placement={placement}
      style={{
        position: "fixed",
        left: clampedLeft,
        top: topPx,
        transform: placement === "top" ? "translate(-50%, -100%)" : "translate(-50%, 0)",
        zIndex: 1050,
      }}
      onMouseDown={(e) => {
        // Keep text selection alive when clicking toolbar buttons; allow inputs inside Select to focus normally
        const target = e.target as HTMLElement | null;
        if (!target?.closest("input, .ant-select")) {
          e.preventDefault();
        }
      }}
    >
      <div
        className="relative rounded-[8px] border border-[var(--border-strong)] bg-[var(--surface-elevated)] shadow-lg"
        style={{
          boxShadow: "0 8px 24px rgba(15, 23, 42, 0.14), 0 2px 6px rgba(15, 23, 42, 0.08)",
        }}
      >
        {/* Pointer caret cleanly pointing toward the selected text */}
        <span
          aria-hidden="true"
          className="pointer-events-none absolute h-2.5 w-2.5 rotate-45 bg-[var(--surface-elevated)]"
          style={
            placement === "top"
              ? {
                  bottom: -5,
                  left: `calc(50% + ${arrowOffsetX}px)`,
                  transform: "translateX(-50%) rotate(45deg)",
                  borderRight: "1px solid var(--border-strong)",
                  borderBottom: "1px solid var(--border-strong)",
                }
              : {
                  top: -5,
                  left: `calc(50% + ${arrowOffsetX}px)`,
                  transform: "translateX(-50%) rotate(45deg)",
                  borderLeft: "1px solid var(--border-strong)",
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
                onClick={() => {
                  const payload: TextSelectionCreatePayload = {
                    text: anchor.text,
                    lineNo: anchor.lineNo,
                    excerpt: anchor.excerpt,
                  };
                  window.getSelection()?.removeAllRanges();
                  onClose();
                  onCreateConcept(payload);
                }}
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
            className="w-[336px] border-t-hairline px-3 py-2.5 space-y-2.5"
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
