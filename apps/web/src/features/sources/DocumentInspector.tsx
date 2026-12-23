import { SidePanel } from "@/components/shell/SidePanel";
import type { DocumentResolvedDomain, Domain } from "@cheeses/shared";
import { Tabs } from "antd";
import { useEffect, useState } from "react";
import { DocumentAuthorSection } from "./DocumentAuthorSection";
import type { DocumentConceptDrawerTarget } from "./DocumentConceptDrawerHost";
import { DocumentDomainsSection } from "./DocumentDomainsSection";
import { DocumentFrontmatterSection } from "./DocumentFrontmatterSection";
import { DocumentMentionedConceptsPanel } from "./DocumentMentionedConceptsPanel";
import { DocumentPathRow } from "./DocumentPathRow";
import { DocumentReferencesSection } from "./DocumentReferencesSection";
import { OriginalComparison } from "./OriginalComparison";
import type { DocumentMentionEntry } from "./document-mentions";

export interface DocumentInspectorProps {
  documentId: string;
  authorUserId: string | null | undefined;
  contentMarkdown: string;
  relativePath: string;
  libraryName: string;
  resolvedDomains: DocumentResolvedDomain[];
  customDomains: Domain[];
  domainTogglePendingId: string | null;
  onOpenZone: (zoneId: string) => void;
  onToggleDocumentDomain: (domain: Domain, nextLinked: boolean) => void;
  enrichedMentions: DocumentMentionEntry[];
  pendingMentions: DocumentMentionEntry[];
  certifiedMentions: DocumentMentionEntry[];
  activeEntityKey: string | null;
  onClearHighlight: () => void;
  onRejectPending: (pendingKey: string) => void;
  isRejecting: boolean;
  onOpenEditDrawer: (target: DocumentConceptDrawerTarget) => void;
  /** 概念清单导航：滚动正文至对应行并在词旁弹出轻量浮卡（M41 验收修订）。 */
  onLocateConcept: (entityKey: string, lineNo: number) => void;
  onOpenDocument?: (documentId: string, lineNo?: number) => void;
  onJumpCurrentLine?: (lineNo: number) => void;
  onRunDiscovery: () => void;
  isDiscovering: boolean;
}

const CONCEPTS_TAB_KEY = "concepts";

/**
 * 页签标签与文档树顶栏 / 阅读页头同高（48px nav）：antd 线型页签自带 12px 垂直内边距，
 * 标签内容取 24px（h-6）居中，二者合成 48px 页签行，且零 CSS 覆盖。
 */
function TabLabel({ text }: { readonly text: string }) {
  return <span className="inline-flex h-6 items-center">{text}</span>;
}

/**
 * 文档详情右侧检查器编排组件（M37 Step 0 纯拆自 `DocumentDetailView.tsx`）。
 * v3.6.2 / M41（#151 / #153）：AntD 原生 Tabs「属性｜引用｜概念」，页签头与文档树顶栏、
 * 阅读页头同为贴顶 48px 行（SidePanel flush 形态）；属性页集中承载文档归属、文档属性
 * （含原「原文标签」去重归并）、原文路径与所属知识域；引用页承载本文引用与反向引用；
 * 概念页承载纯导航清单 +「AI 发现」——详情统一由正文词旁浮卡承载，清单与详情互斥。
 * 正文药丸点击联动选中态时自动切到「概念」页签，保持「正文药丸 → 清单定位」链路。
 */
export function DocumentInspector({
  documentId,
  authorUserId,
  contentMarkdown,
  relativePath,
  libraryName,
  resolvedDomains,
  customDomains,
  domainTogglePendingId,
  onOpenZone,
  onToggleDocumentDomain,
  enrichedMentions,
  pendingMentions,
  certifiedMentions,
  activeEntityKey,
  onClearHighlight,
  onRejectPending,
  isRejecting,
  onOpenEditDrawer,
  onLocateConcept,
  onOpenDocument,
  onJumpCurrentLine,
  onRunDiscovery,
  isDiscovering,
}: DocumentInspectorProps) {
  const [activeTabKey, setActiveTabKey] = useState("properties");

  // 正文药丸选中联动：activeEntityKey 变为非空时自动切到「概念」页签（清除高亮不抢页签）
  useEffect(() => {
    if (activeEntityKey) {
      setActiveTabKey(CONCEPTS_TAB_KEY);
    }
  }, [activeEntityKey]);

  const propertiesTab = (
    <div className="px-3 pb-3">
      <DocumentAuthorSection documentId={documentId} authorUserId={authorUserId} />
      <DocumentFrontmatterSection contentMarkdown={contentMarkdown} />
      <DocumentPathRow libraryName={libraryName} relativePath={relativePath} />
      <DocumentDomainsSection
        resolvedDomains={resolvedDomains}
        customDomains={customDomains}
        domainTogglePendingId={domainTogglePendingId}
        onOpenZone={onOpenZone}
        onToggleDocumentDomain={onToggleDocumentDomain}
        variant="flush"
      />
    </div>
  );

  return (
    <SidePanel ariaLabel="文档信息与操作" flush>
      <Tabs
        activeKey={activeTabKey}
        onChange={setActiveTabKey}
        tabBarStyle={{ margin: 0, padding: "0 12px" }}
        items={[
          { key: "properties", label: <TabLabel text="属性" />, children: propertiesTab },
          {
            key: "references",
            label: <TabLabel text="引用" />,
            children: (
              <div className="px-3 pb-3">
                <DocumentReferencesSection
                  documentId={documentId}
                  onOpenDocument={onOpenDocument}
                  onJumpCurrentLine={onJumpCurrentLine}
                />
                {/*
                  v3.7 W5（UI-R22-01）：本文引用与反向引用之后的「对照原文」——默认仅一行
                  折叠控件，展开才请求；换文档随 key 恢复收起；零组时不渲染展开内容。
                */}
                <OriginalComparison
                  key={documentId}
                  documentId={documentId}
                  path={relativePath}
                  onOpenDocument={onOpenDocument}
                  onJumpCurrentLine={onJumpCurrentLine}
                />
              </div>
            ),
          },
          {
            key: "concepts",
            label: <TabLabel text="概念" />,
            children: (
              <div className="px-3 pb-3">
                <DocumentMentionedConceptsPanel
                  enrichedMentions={enrichedMentions}
                  pendingMentions={pendingMentions}
                  certifiedMentions={certifiedMentions}
                  activeEntityKey={activeEntityKey}
                  onClearHighlight={onClearHighlight}
                  onRejectPending={onRejectPending}
                  isRejecting={isRejecting}
                  onOpenEditDrawer={onOpenEditDrawer}
                  onLocateConcept={onLocateConcept}
                  onRunDiscovery={onRunDiscovery}
                  isDiscovering={isDiscovering}
                />
              </div>
            ),
          },
        ]}
        data-testid="document-inspector-tabs"
      />
    </SidePanel>
  );
}
