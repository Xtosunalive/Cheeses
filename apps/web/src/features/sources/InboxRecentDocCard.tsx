import { DocumentStatusBadge } from "@/components/shell/StatusBadge";
import { apiClient } from "@/lib/api-client";
import { displayFileName } from "@/lib/file-name";
import { queryKeys } from "@/lib/query-keys";
import type { DocumentListItem } from "@cheeses/shared";
import { useQuery } from "@tanstack/react-query";
import { theme } from "antd";
import { useState } from "react";

/** 正文首两行非空非标题行（方案 B「最近阅读」卡摘要；无缓存时不伪造）。 */
function firstSnippetLines(contentMarkdown: string): string {
  return contentMarkdown
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0 && !line.startsWith("#"))
    .slice(0, 2)
    .join(" ");
}

/** 「最近阅读」快捷卡（从 `DocumentsInboxOverview` 拆出保持单文件 ≤ 400 行，ADR-079）。 */
export function InboxRecentDocCard({
  documentId,
  items,
  onSelectDocument,
}: {
  readonly documentId: string;
  readonly items: readonly DocumentListItem[];
  readonly onSelectDocument: (documentId: string) => void;
}) {
  const { token } = theme.useToken();
  const [hovered, setHovered] = useState(false);
  const detailQuery = useQuery({
    queryKey: queryKeys.documentDetail(documentId),
    queryFn: () => apiClient.getDocumentDetail(documentId),
  });
  const item = items.find((doc) => doc.id === documentId);
  if (!item) return null;
  const snippet = detailQuery.data ? firstSnippetLines(detailQuery.data.content_markdown) : "";
  const pills = (detailQuery.data?.mentioned_concepts ?? []).slice(0, 4);

  return (
    <div
      // biome-ignore lint/a11y/useSemanticElements: 卡整面可点击跳详情，保持既有无边框悬停卡语义
      role="button"
      tabIndex={0}
      onClick={() => onSelectDocument(documentId)}
      onKeyDown={(event) => {
        if (event.key === "Enter" || event.key === " ") {
          event.preventDefault();
          onSelectDocument(documentId);
        }
      }}
      onMouseEnter={() => setHovered(true)}
      onMouseLeave={() => setHovered(false)}
      onFocus={() => setHovered(true)}
      onBlur={() => setHovered(false)}
      className="cursor-pointer rounded-[10px] px-4 py-3 transition-colors"
      style={{
        background: hovered ? token.colorFillQuaternary : token.colorBgContainer,
        border: `1px solid ${hovered ? token.colorBorder : token.colorBorderSecondary}`,
      }}
      data-testid="recent-doc-card"
      data-doc-path={item.relative_path}
    >
      <div className="flex items-center justify-between gap-3">
        <span className="min-w-0 flex-1 truncate font-medium" style={{ color: token.colorText }}>
          {displayFileName(item.title)}
        </span>
        <span className="flex max-w-[55%] shrink-0 items-center gap-2">
          <span className="truncate font-mono micro" style={{ color: token.colorTextTertiary }}>
            {displayFileName(item.relative_path)}
          </span>
          <DocumentStatusBadge status={item.status} />
        </span>
      </div>
      {snippet ? (
        <p className="m-0 mt-1.5 line-clamp-2 micro" style={{ color: token.colorTextTertiary }}>
          {snippet}
        </p>
      ) : null}
      {pills.length > 0 ? (
        <div className="mt-2.5 flex flex-wrap items-center gap-1.5">
          {pills.map((concept) => {
            const pillKey = concept.kind === "certified" ? concept.id : concept.pending_key;
            return (
              <span
                key={pillKey ?? concept.name}
                className="inline-flex items-center gap-1 rounded-full px-2 py-0.5 micro"
                style={{
                  background: token.colorBgContainer,
                  color: token.colorTextSecondary,
                  border: `1px solid ${token.colorBorderSecondary}`,
                }}
              >
                <span
                  aria-hidden="true"
                  className="h-1.5 w-1.5 shrink-0 rounded-full"
                  style={{
                    background:
                      concept.kind === "certified" ? token.colorSuccess : token.colorWarning,
                  }}
                />
                {concept.name}
              </span>
            );
          })}
        </div>
      ) : null}
    </div>
  );
}
