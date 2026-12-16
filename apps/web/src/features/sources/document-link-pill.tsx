import { toast } from "@/lib/toast";
import type { DocumentResolvedLink } from "@cheeses/shared";
import type { ReactNode } from "react";

export function buildDocumentLinksByLine(
  documentLinks: readonly DocumentResolvedLink[],
): Map<number, DocumentResolvedLink[]> {
  const map = new Map<number, DocumentResolvedLink[]>();
  for (const link of documentLinks) {
    const list = map.get(link.line) ?? [];
    list.push(link);
    map.set(link.line, list);
  }
  return map;
}

export function openResolvedDocumentLink(
  link: DocumentResolvedLink,
  onOpenDocument?: (documentId: string, lineNo?: number) => void,
): void {
  if (!link.target_document_id || !onOpenDocument) return;
  if (link.target_subpath_missing) {
    toast.info("目标章节或块位置已失效，已打开原文件");
    onOpenDocument(link.target_document_id);
    return;
  }
  onOpenDocument(link.target_document_id, link.target_line ?? undefined);
}

export function renderDocumentLinkPill(
  key: string,
  label: string,
  link: DocumentResolvedLink,
  onOpenDocumentLink: (link: DocumentResolvedLink) => void,
): ReactNode {
  const targetTitle = link.target_title || link.target_relative_path || link.raw_target;
  const hint = link.target_subpath_missing
    ? `打开文档：${targetTitle}（原章节或块位置已失效）`
    : `打开文档：${targetTitle}`;
  return (
    // biome-ignore lint/a11y/useKeyWithClickEvents: 保持与行内概念标一致，避免破坏正文拖选；键盘访问在右侧「本文引用」检查器
    <span
      key={key}
      onClick={() => {
        const sel = window.getSelection();
        if (sel && !sel.isCollapsed && sel.toString().trim().length > 0) return;
        onOpenDocumentLink(link);
      }}
      title={hint}
      className="inline cursor-pointer rounded-[4px] px-1 py-0 font-medium underline decoration-dotted underline-offset-2 align-baseline select-text"
      style={{ color: "var(--ant-color-primary, #1677ff)" }}
      data-testid="doc-link-inline"
      data-target-doc-id={link.target_document_id ?? undefined}
    >
      {label}
    </span>
  );
}
