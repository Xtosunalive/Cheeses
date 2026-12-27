import { DetailSectionLabel, KeyPointsList } from "@/components/shell/DetailPrimitives";
import { SemanticPageTitle } from "@/components/shell/SemanticPageTitle";
import { SidePanel, SidePanelSection } from "@/components/shell/SidePanel";
import { Button, Collapse, Switch, Tabs, Tag, Tooltip, Typography, theme } from "antd";
import { ArrowLeft, ExternalLink, Pencil } from "lucide-react";
import { useState } from "react";
import { ConceptEvidenceDiffRow } from "./V314ConceptEvidenceBlock";
import { V314StatusDot } from "./V314SharedBlocks";
import { DEMO_CONCEPT, type DemoConceptEvidenceItem } from "./v314-demo-data";

export interface V314ConceptDiffSceneProps {
  onBackToResult: () => void;
}

function ConceptDiffSidePanel() {
  const { token } = theme.useToken();
  return (
    <SidePanel ariaLabel="概念信息与操作" widthClass="w-[260px] xl:w-[300px]">
      <SidePanelSection>
        <div className="flex flex-wrap items-center gap-1.5">
          <Button size="small">图谱</Button>
          <Button size="small" icon={<ExternalLink />} disabled>
            Obsidian
          </Button>
        </div>
      </SidePanelSection>
      <SidePanelSection title="所属知识域" count={1}>
        <span style={{ color: token.colorText }}>{DEMO_CONCEPT.domainName}</span>
      </SidePanelSection>
      <SidePanelSection title="标签" count={DEMO_CONCEPT.tags.length}>
        <div className="flex flex-wrap items-center gap-1.5">
          {DEMO_CONCEPT.tags.map((tag) => (
            <Tag key={tag} style={{ marginInlineEnd: 0 }}>
              {tag}
            </Tag>
          ))}
        </div>
      </SidePanelSection>
    </SidePanel>
  );
}

export function V314ConceptDiffScene({ onBackToResult }: V314ConceptDiffSceneProps) {
  const { token } = theme.useToken();
  const [onlyPending, setOnlyPending] = useState(false);
  const [syncedIds, setSyncedIds] = useState<ReadonlySet<string>>(() => new Set());

  const visibleEvidence = onlyPending
    ? DEMO_CONCEPT.evidence.filter((ev) => ev.state === "changed" && !syncedIds.has(ev.id))
    : DEMO_CONCEPT.evidence;

  const groupedByDoc = new Map<string, DemoConceptEvidenceItem[]>();
  for (const item of visibleEvidence) {
    const list = groupedByDoc.get(item.relativePath) ?? [];
    list.push(item);
    groupedByDoc.set(item.relativePath, list);
  }

  const markSynced = (id: string) => {
    setSyncedIds((prev) => new Set(prev).add(id));
  };

  const overviewTab = (
    <div className="flex flex-col gap-7 pt-2">
      <section className="space-y-2">
        <DetailSectionLabel label="简介" />
        <p className="m-0" style={{ color: token.colorText }}>
          {DEMO_CONCEPT.summary}
        </p>
      </section>

      <section className="space-y-2">
        <DetailSectionLabel label="核心要点" meta={DEMO_CONCEPT.keyPoints.length} />
        <KeyPointsList keyPoints={DEMO_CONCEPT.keyPoints} />
      </section>

      <section className="space-y-2.5" data-testid="concept-evidence-section">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <DetailSectionLabel
              label="原文引用"
              meta={`${groupedByDoc.size} 篇，共 ${visibleEvidence.length} 处`}
            />
          </div>
          <div className="inline-flex items-center gap-2">
            <span className="micro" style={{ color: token.colorTextSecondary }}>
              仅看待更新
            </span>
            <Switch
              size="small"
              checked={onlyPending}
              onChange={setOnlyPending}
              aria-label="仅看待更新"
            />
          </div>
        </div>

        {visibleEvidence.length === 0 ? (
          <div
            className="rounded-[10px] px-4 py-3"
            style={{ border: `1px solid ${token.colorBorderSecondary}` }}
          >
            <span className="micro" style={{ color: token.colorTextSecondary }}>
              暂无待更新的引用
            </span>
          </div>
        ) : (
          <Collapse
            size="small"
            defaultActiveKey={[...groupedByDoc.keys()]}
            items={[...groupedByDoc.entries()].map(([relativePath, items]) => ({
              key: relativePath,
              label: (
                <div className="flex min-w-0 flex-wrap items-center gap-2">
                  <span className="min-w-0 truncate font-medium" style={{ color: token.colorText }}>
                    {relativePath}
                  </span>
                  <span
                    className="shrink-0 tabular-nums"
                    style={{ color: token.colorTextTertiary }}
                  >
                    {`${items.length} 处`}
                  </span>
                </div>
              ),
              children: (
                <div className="space-y-3">
                  {items.map((ev) =>
                    onlyPending && ev.state !== "changed" ? null : (
                      <ConceptEvidenceDiffRow
                        key={ev.id}
                        ev={ev}
                        isResolved={ev.state !== "changed" || syncedIds.has(ev.id)}
                        onSync={markSynced}
                      />
                    ),
                  )}
                </div>
              ),
            }))}
          />
        )}
      </section>
    </div>
  );

  return (
    <div className="h-full min-h-0 overflow-hidden" style={{ background: token.colorBgContainer }}>
      <div className="flex h-full min-h-0 flex-1 overflow-hidden">
        <div className="min-w-0 flex-1 overflow-y-auto px-6 py-5">
          <div className="mx-auto max-w-[760px]">
            <div className="flex flex-col gap-5" data-testid="v314-concept-diff-scene">
              <SemanticPageTitle title={DEMO_CONCEPT.name} />
              <div
                className="flex items-center justify-between gap-3 pb-3"
                style={{ borderBottom: `1px solid ${token.colorBorderSecondary}` }}
              >
                <div className="flex min-w-0 items-center gap-2.5">
                  <Tooltip title="返回同步结果" trigger={["hover", "focus"]}>
                    <Button
                      size="small"
                      aria-label="返回同步结果"
                      icon={<ArrowLeft />}
                      onClick={onBackToResult}
                    />
                  </Tooltip>
                  <Typography.Title level={3} className="truncate">
                    {DEMO_CONCEPT.name}
                  </Typography.Title>
                  <span className="inline-flex items-center gap-1.5">
                    <V314StatusDot tone="success" />
                    <span style={{ color: token.colorTextSecondary }}>概念已确认</span>
                  </span>
                </div>
                <Tooltip title="编辑" trigger={["hover", "focus"]}>
                  <Button type="primary" aria-label="编辑" icon={<Pencil />} disabled />
                </Tooltip>
              </div>
              <Tabs
                activeKey="overview"
                items={[
                  { key: "overview", label: "概览", children: overviewTab },
                  { key: "terms", label: "术语", children: null, disabled: true },
                  { key: "assets", label: "资产", children: null, disabled: true },
                  { key: "graph", label: "关系图谱", children: null, disabled: true },
                  { key: "properties", label: "自定义属性", children: null, disabled: true },
                  { key: "records", label: "记录", children: null, disabled: true },
                ]}
              />
            </div>
          </div>
        </div>
        <ConceptDiffSidePanel />
      </div>
    </div>
  );
}
