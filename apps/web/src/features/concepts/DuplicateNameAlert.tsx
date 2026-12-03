import { apiClient } from "@/lib/api-client";
import { queryKeys } from "@/lib/query-keys";
import { normalizeTerm } from "@cheeses/shared";
import { useQuery } from "@tanstack/react-query";
import { Alert, Typography, theme } from "antd";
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
}

/**
 * M6 soft disambiguation warning (ADR-038 / 1A): live-checks existing active certified
 * concepts as the user types a name/alias and renders a non-blocking inline Alert
 * showing each matching concept's summary so homonyms can be created in one click.
 */
export function DuplicateNameAlert({
  candidateName,
  candidateAliases = [],
  excludeConceptId,
  enabled = true,
  className,
}: DuplicateNameAlertProps) {
  const { token } = theme.useToken();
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
    ? `库内已存在 ${matches.length} 个同名或别名重合概念（语义不同可直接用原名落盘）`
    : `别名与库内 ${matches.length} 个已有概念重合（语义不同可继续落盘）`;

  return (
    <div className={className} data-testid="duplicate-concept-warning">
      <Alert
        type="warning"
        showIcon
        title={title}
        description={
          <ul className="m-0 mt-1 list-none space-y-1 pl-0">
            {matches.slice(0, 4).map((item) => (
              <li key={item.id} className="flex min-w-0 items-baseline gap-1.5">
                <span className="shrink-0 font-medium" style={{ color: token.colorText }}>
                  「{item.name}」
                </span>
                <Typography.Text
                  type="secondary"
                  ellipsis={{ tooltip: item.summary }}
                  className="min-w-0 flex-1"
                >
                  {item.summary || "暂无简介"}
                </Typography.Text>
              </li>
            ))}
          </ul>
        }
      />
    </div>
  );
}
