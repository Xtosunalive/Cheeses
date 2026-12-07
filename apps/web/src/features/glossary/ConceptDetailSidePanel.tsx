import { ObsidianFileActions, SidePanel, SidePanelSection } from "@/components/shell/SidePanel";
import { apiClient } from "@/lib/api-client";
import { queryKeys } from "@/lib/query-keys";
import type { ConceptDetailResponse } from "@cheeses/shared";
import { useQuery } from "@tanstack/react-query";
import { Button, Tag, Tooltip, theme } from "antd";
import { Plus } from "lucide-react";
import type { ReactNode } from "react";
import { PropertyList } from "./ConceptDetailReadSections";

export interface ConceptDetailSidePanelProps {
  data: ConceptDetailResponse;
  libraryName: string;
  onOpenInGraph: (conceptId: string) => void;
  /** 「所属知识域」行点击直达 `#/settings/zones/:id`（ADR-084 1A）。 */
  onOpenZone?: (zoneId: string) => void;
  /** 「+ 添加属性」空态触发器 → 进入编辑态（ADR-075 检查器空态一行灰字触发）。 */
  onAddProperty?: () => void;
  /** Extra sections appended under the status block (e.g. quick tag editing). */
  children?: ReactNode;
}

/**
 * 概念详情右侧检查器（ADR-075 / ADR-084 统一固定节序）：
 * ① 外部动作（图谱 / Obsidian）→ ② 所属知识域（只读展示，点击直达）→ ③ 标签 → ④ 自由属性。
 */
export function ConceptDetailSidePanel({
  data,
  libraryName,
  onOpenInGraph,
  onOpenZone,
  onAddProperty,
  children,
}: ConceptDetailSidePanelProps) {
  const { token } = theme.useToken();
  const isInvalid = data.concept.format_status === "invalid";
  const propertyCount = Object.keys(data.concept.properties).length;
  const hasProperties = propertyCount > 0;

  const domainsQuery = useQuery({
    queryKey: queryKeys.domains,
    queryFn: () =>
      typeof apiClient.listDomains === "function"
        ? apiClient.listDomains()
        : Promise.resolve({ domains: [], ontology_version: 0 }),
    staleTime: 30_000,
  });

  const domainMap = new Map((domainsQuery.data?.domains ?? []).map((d) => [d.id, d]));
  const resolvedDomains = data.concept.domain_ids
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

      <SidePanelSection title="自由属性" count={propertyCount}>
        {hasProperties ? (
          <PropertyList properties={data.concept.properties} />
        ) : onAddProperty && !isInvalid ? (
          <Button
            type="text"
            size="small"
            className="px-0!"
            icon={<Plus />}
            onClick={onAddProperty}
            aria-label="添加属性"
            data-testid="btn-add-property-empty"
          >
            添加属性
          </Button>
        ) : (
          <span style={{ color: token.colorTextTertiary }}>暂无</span>
        )}
      </SidePanelSection>

      {children}
    </SidePanel>
  );
}
