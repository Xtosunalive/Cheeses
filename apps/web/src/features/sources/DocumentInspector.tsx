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
  activeLineIndex: number;
  docCertifiedEntityById: Map<string, { entityKey: string; colorIndex: number; name: string }>;
  onSelectConceptEntity: (entityKey: string, clickedLineNo?: number) => void;
  onClearHighlight: () => void;
  onRejectPending: (pendingKey: string) => void;
  isRejecting: boolean;
  onOpenEditDrawer: (target: DocumentConceptDrawerTarget) => void;
  onJumpLineIndex: (index: number) => void;
  onOpenFullConcept: (entry: DocumentMentionEntry) => void;
  onOpenInGraph: (conceptId: string) => void;
  onOpenDocument?: (documentId: string, lineNo?: number) => void;
  onJumpCurrentLine?: (lineNo: number) => void;
  onRunDiscovery: () => void;
  isDiscovering: boolean;
}

/**
 * 文档详情右侧检查器编排组件（M37 Step 0 纯拆自 `DocumentDetailView.tsx`）。
 * v3.6.2 / M41（#151 / #153）：改组为 AntD 原生 Tabs「属性｜引用｜概念」，
 * 页签头与文档树顶栏、阅读页头同为 48px 顶对齐行；属性页集中承载文档归属、
 * 文档属性（含原「原文标签」去重归并）、原文路径与所属知识域；引用页承载
 * 本文引用与反向引用；概念页承载本文概念与「AI 发现」。
 * 正文点击概念联动选中态时自动切到「概念」页签，保持既有「正文药丸 → 侧栏阅读卡」链路。
 */
const CONCEPTS_TAB_KEY = "concepts";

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
  activeLineIndex,
  docCertifiedEntityById,
  onSelectConceptEntity,
  onClearHighlight,
  onRejectPending,
  isRejecting,
  onOpenEditDrawer,
  onJumpLineIndex,
  onOpenFullConcept,
  onOpenInGraph,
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
    <>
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
    </>
  );

  return (
    <SidePanel ariaLabel="文档信息与操作">
      <Tabs
        activeKey={activeTabKey}
        onChange={setActiveTabKey}
        items={[
          { key: "properties", label: "属性", children: propertiesTab },
          {
            key: "references",
            label: "引用",
            children: (
              <DocumentReferencesSection
                documentId={documentId}
                onOpenDocument={onOpenDocument}
                onJumpCurrentLine={onJumpCurrentLine}
              />
            ),
          },
          {
            key: "concepts",
            label: "概念",
            children: (
              <DocumentMentionedConceptsPanel
                enrichedMentions={enrichedMentions}
                pendingMentions={pendingMentions}
                certifiedMentions={certifiedMentions}
                activeEntityKey={activeEntityKey}
                activeLineIndex={activeLineIndex}
                docCertifiedEntityById={docCertifiedEntityById}
                onSelectConceptEntity={onSelectConceptEntity}
                onClearHighlight={onClearHighlight}
                onRejectPending={onRejectPending}
                isRejecting={isRejecting}
                onOpenEditDrawer={onOpenEditDrawer}
                onJumpLineIndex={onJumpLineIndex}
                onOpenFullConcept={onOpenFullConcept}
                onOpenInGraph={onOpenInGraph}
                onRunDiscovery={onRunDiscovery}
                isDiscovering={isDiscovering}
              />
            ),
          },
        ]}
        data-testid="document-inspector-tabs"
      />
    </SidePanel>
  );
}
