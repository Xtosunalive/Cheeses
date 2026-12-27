import { SidePanel } from "@/components/shell/SidePanel";
import type { DocumentResolvedDomain, Domain } from "@cheeses/shared";
import { Tabs, theme } from "antd";
import { useEffect, useState } from "react";
import { DocumentAuthorSection } from "./DocumentAuthorSection";
import type { DocumentConceptDrawerTarget } from "./DocumentConceptDrawerHost";
import { DocumentDomainsSection } from "./DocumentDomainsSection";
import { DocumentFrontmatterSection } from "./DocumentFrontmatterSection";
import { DocumentMentionedConceptsPanel } from "./DocumentMentionedConceptsPanel";
import { DocumentPathRow } from "./DocumentPathRow";
import { DocumentReferencesSection } from "./DocumentReferencesSection";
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
 * 文档详情右侧检查器编排组件（v3.13 W3 收敛 Cheeses Mono 发丝线分层与紧凑间距）：
 * 保持 300px 宽与「属性｜引用｜概念」三页签，正文药丸选中联动自动切至「概念」页签。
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
}: DocumentInspectorProps) {
  const { token } = theme.useToken();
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
      <div className="py-2" style={{ borderBottom: `1px solid ${token.colorBorderSecondary}` }}>
        <DocumentPathRow libraryName={libraryName} relativePath={relativePath} />
      </div>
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
        tabBarStyle={{
          margin: 0,
          padding: "0 12px",
          borderBottom: `1px solid ${token.colorBorderSecondary}`,
        }}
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
              </div>
            ),
          },
          {
            key: "concepts",
            label: <TabLabel text="概念" />,
            children: (
              <div className="px-3 pb-3">
                <DocumentMentionedConceptsPanel
                  key={documentId}
                  enrichedMentions={enrichedMentions}
                  pendingMentions={pendingMentions}
                  certifiedMentions={certifiedMentions}
                  activeEntityKey={activeEntityKey}
                  onClearHighlight={onClearHighlight}
                  onRejectPending={onRejectPending}
                  isRejecting={isRejecting}
                  onOpenEditDrawer={onOpenEditDrawer}
                  onLocateConcept={onLocateConcept}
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
