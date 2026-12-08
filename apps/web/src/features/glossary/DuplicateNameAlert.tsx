import { apiClient } from "@/lib/api-client";
import { useAuthorDisplay } from "@/lib/author-display";
import { queryKeys } from "@/lib/query-keys";
import { normalizeTerm } from "@cheeses/shared";
import { useQuery } from "@tanstack/react-query";
import { Typography, theme } from "antd";
import { CircleAlert } from "lucide-react";
import { useMemo } from "react";

export interface DuplicateNameAlertProps {
  candidateName: string;
  candidateAliases?: readonly string[];
  excludeConceptId?: string;
  enabled?: boolean;
  className?: string;
}

interface MatchedDuplicate {
  id: string;
  name: string;
  summary: string;
  matchType: "name" | "alias";
  /** v2.0 M18（R18）：候选归属作者（certified 列表行缺省 null → 不渲染作者标签）。 */
  ownerUserId: string | null;
}

/**
 * M6 同名/别名重合内联软提醒（ADR-038 / ADR-058）：
 * 采用紧凑表单级提示条（统一 14px 正文字阶与小号图标，避免 AntD Alert with-description
 * 24px 巨图标与 16px 大标题压过表单字段标题的视觉割裂），并与输入框保持呼吸间距。
 */
export function DuplicateNameAlert({
  candidateName,
  candidateAliases = [],
  excludeConceptId,
  enabled = true,
  className,
}: DuplicateNameAlertProps) {
  const { token } = theme.useToken();
  const { displayAuthor } = useAuthorDisplay();
  const certifiedQuery = useQuery({
    queryKey: queryKeys.concepts({ status: "certified" }),
    queryFn: () => apiClient.listConcepts({ status: "certified" }),
    enabled,
  });

  const matches = useMemo<MatchedDuplicate[]>(() => {
    const normName = normalizeTerm(candidateName);
    if (!normName) return [];
    const aliasNorms = new Set(
      candidateAliases.map((a) => normalizeTerm(a)).filter((n) => n.length > 0),
    );
    const items = certifiedQuery.data?.items ?? [];
    const found: MatchedDuplicate[] = [];

    for (const item of items) {
      if (item.certification !== "certified" || item.format_status !== "valid") continue;
      if (excludeConceptId && item.id === excludeConceptId) continue;

      const existingNameNorm = normalizeTerm(item.name);
      if (existingNameNorm === normName) {
        found.push({
          id: item.id,
          name: item.name,
          summary: item.summary,
          matchType: "name",
          ownerUserId: item.owner_user_id ?? null,
        });
        continue;
      }

      const existingAliasNorms = item.aliases
        .map((a) => normalizeTerm(a))
        .filter((n) => n.length > 0);
      if (
        existingAliasNorms.includes(normName) ||
        aliasNorms.has(existingNameNorm) ||
        existingAliasNorms.some((n) => aliasNorms.has(n))
      ) {
        found.push({
          id: item.id,
          name: item.name,
          summary: item.summary,
          matchType: "alias",
          ownerUserId: item.owner_user_id ?? null,
        });
      }
    }
    return found;
  }, [candidateName, candidateAliases, excludeConceptId, certifiedQuery.data]);

  if (matches.length === 0) {
    return null;
  }

  const hasExactNameMatch = matches.some((m) => m.matchType === "name");
  const title = hasExactNameMatch
    ? `库内已有 ${matches.length} 个同名或别名重合概念，语义不同可直接落盘`
    : `别名与库内 ${matches.length} 个已有概念重合，语义不同可继续落盘`;

  return (
    <div
      role="alert"
      className={className ? `mt-2 ${className}` : "mt-2"}
      data-testid="duplicate-concept-warning"
    >
      <div
        className="space-y-1.5 rounded-[6px] px-3 py-2"
        style={{
          background: token.colorWarningBg,
          border: `1px solid ${token.colorWarningBorder}`,
        }}
      >
        <div className="flex items-start gap-2">
          <CircleAlert
            aria-hidden="true"
            className="mt-1 shrink-0"
            style={{ color: token.colorWarning }}
          />
          <Typography.Text className="min-w-0 flex-1">{title}</Typography.Text>
        </div>

        <ul className="m-0 list-none space-y-1 pl-5">
          {matches.slice(0, 4).map((item) => {
            const trimmedSummary = item.summary.trim();
            const showSummary =
              trimmedSummary.length > 0 &&
              normalizeTerm(trimmedSummary) !== normalizeTerm(item.name);
            const authorText = displayAuthor(item.ownerUserId);
            return (
              <li key={item.id} className="flex min-w-0 items-baseline gap-1.5">
                <Typography.Text strong className="shrink-0">
                  「{item.name}」
                </Typography.Text>
                {authorText ? (
                  <Typography.Text
                    type="secondary"
                    className="shrink-0"
                    data-testid="duplicate-concept-owner"
                  >
                    {authorText}
                  </Typography.Text>
                ) : null}
                {showSummary ? (
                  <Typography.Text
                    type="secondary"
                    ellipsis={{ tooltip: trimmedSummary }}
                    className="min-w-0 flex-1"
                  >
                    — {trimmedSummary}
                  </Typography.Text>
                ) : (
                  <Typography.Text type="secondary" className="shrink-0">
                    （已有概念）
                  </Typography.Text>
                )}
              </li>
            );
          })}
        </ul>
      </div>
    </div>
  );
}
