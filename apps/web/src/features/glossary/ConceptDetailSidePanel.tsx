import { ObsidianFileActions, SidePanel, SidePanelSection } from "@/components/shell/SidePanel";
import { apiClient } from "@/lib/api-client";
import { queryKeys } from "@/lib/query-keys";
import { type ConceptDetailResponse, DEFAULT_DOMAIN_ID } from "@cheeses/shared";
import { useQuery } from "@tanstack/react-query";
import { Button, Tag, Tooltip, theme } from "antd";
import type { ReactNode } from "react";

export interface ConceptDetailSidePanelProps {
  data: ConceptDetailResponse;
  libraryName: string;
  onOpenInGraph: (conceptId: string) => void;
  /** 「所属知识域」行点击直达 `#/glossary?domain=<id>`（ADR-084 1A）。 */
  onOpenZone?: (zoneId: string) => void;
  /** Extra sections appended under the status block (e.g. quick tag editing). */
  children?: ReactNode;
}

/**
 * 概念详情右侧检查器（ADR-075 / ADR-084 / M16 统一节序）：
 * ① 外部动作（图谱 / Obsidian）→ ② 所属知识域（只读展示，点击直达）→ ③ 标签（属性统一在「自定义属性」Tab 维护）。
 */
export function ConceptDetailSidePanel({
  data,
  libraryName,
  onOpenInGraph,
  onOpenZone,
  children,
}: ConceptDetailSidePanelProps) {
  const { token } = theme.useToken();
  const isInvalid = data.concept.format_status === "invalid";

  const domainsQuery = useQuery({
    queryKey: queryKeys.domains,
    queryFn: () =>
      typeof apiClient.listDomains === "function"
        ? apiClient.listDomains()
        : Promise.resolve({ domains: [], ontology_version: 0 }),
    staleTime: 30_000,
  });

  const domains = domainsQuery.data?.domains ?? [];
  const domainMap = new Map(domains.map((d) => [d.id, d]));
  const normalizedTags = new Set(data.concept.tags.map((t) => t.trim().toLowerCase()));
  const matchedDomainIds = domains
    .filter((d) => d.match_tags.some((mt) => normalizedTags.has(mt.trim().toLowerCase())))
    .map((d) => d.id);
  const explicitIds =
    matchedDomainIds.length > 0 && data.concept.domain_ids.every((id) => id === DEFAULT_DOMAIN_ID)
      ? []
      : data.concept.domain_ids;
  const effectiveDomainIds = [...new Set([...explicitIds, ...matchedDomainIds])];
  const resolvedDomains = effectiveDomainIds
    .map((id) => domainMap.get(id))
    .filter((d): d is NonNullable<typeof d> => Boolean(d));

  return (
    <SidePanel ariaLabel="概念信息与操作">
      <SidePanelSection>
        <div className="flex flex-wrap items-center gap-1.5">
          {!isInvalid ? (
            <Button
              size="small"
              onClick={() => onOpenInGraph(data.concept.id)}
              data-testid="btn-open-in-graph"
            >
              图谱
            </Button>
          ) : null}
          <ObsidianFileActions libraryName={libraryName} relativePath={data.concept.note_path} />
        </div>
      </SidePanelSection>

      <SidePanelSection
        title="所属知识域"
        count={resolvedDomains.length}
        testId="concept-resolved-domains"
      >
        {resolvedDomains.length === 0 ? (
          <span style={{ color: token.colorTextTertiary }}>暂无</span>
        ) : (
          <div className="flex flex-col gap-0.5">
            {resolvedDomains.map((domain) => (
              <div
                key={domain.id}
                className="flex min-h-6 items-center gap-1.5"
                data-testid="concept-domain-row"
                data-domain-id={domain.id}
              >
                {onOpenZone ? (
                  <Tooltip title={`打开知识域「${domain.name}」`} trigger={["hover", "focus"]}>
                    <button
                      type="button"
                      onClick={() => onOpenZone(domain.id)}
                      className="min-w-0 flex-1 cursor-pointer truncate border-0 bg-transparent p-0 text-left hover:underline"
                      style={{ color: token.colorText }}
                    >
                      {domain.name}
                    </button>
                  </Tooltip>
                ) : (
                  <span className="min-w-0 flex-1 truncate" style={{ color: token.colorText }}>
                    {domain.name}
                  </span>
                )}
              </div>
            ))}
          </div>
        )}
      </SidePanelSection>

      <SidePanelSection title="标签" count={data.concept.tags.length}>
        <div className="flex flex-wrap items-center gap-1.5">
          {data.concept.tags.length === 0 ? (
            <span style={{ color: token.colorTextTertiary }}>暂无</span>
          ) : (
            data.concept.tags.map((tag) => (
              <Tag key={tag} style={{ marginInlineEnd: 0 }}>
                {tag}
              </Tag>
            ))
          )}
        </div>
      </SidePanelSection>

      {children}
    </SidePanel>
  );
}
