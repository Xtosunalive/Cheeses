import { MergedSubNavPortal, useIsMergedSubNav } from "@/components/shell/MergedSubNavContext";
import { QueryErrorState } from "@/components/shell/QueryErrorState";
import { SemanticPageTitle } from "@/components/shell/SemanticPageTitle";
import { apiClient } from "@/lib/api-client";
import { queryKeys } from "@/lib/query-keys";
import { rememberRecentDoc } from "@/lib/recent-docs";
import { useQuery } from "@tanstack/react-query";
import { Button, Splitter, Tabs, Tooltip, theme } from "antd";
import { PanelLeftOpen } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { DocumentDetailView } from "./DocumentDetailView";
import { DocumentTreeSidebar } from "./DocumentTreeSidebar";
import { DocumentsInboxOverview } from "./DocumentsInboxOverview";
import { ProblemFilesView } from "./ProblemFilesView";
import { usePendingReviewCount } from "./useInboxBulkSync";

function normalizeDocPrefix(raw: string): string {
  return raw
    .normalize("NFC")
    .replace(/\\/g, "/")
    .trim()
    .replace(/^(\.\/)+/, "")
    .replace(/^\/+/, "")
    .replace(/\/+$/, "");
}

function isDocUnderExcludedPrefixes(relPath: string, prefixes: readonly string[]): boolean {
  if (prefixes.length === 0) return false;
  const cleanRel = normalizeDocPrefix(relPath);
  return prefixes.some((prefix) => {
    const cleanPrefix = normalizeDocPrefix(prefix);
    return (
      cleanPrefix.length > 0 && (cleanRel === cleanPrefix || cleanRel.startsWith(`${cleanPrefix}/`))
    );
  });
}

export interface DocumentsViewProps {
  selectedDocumentId?: string;
  selectedDocumentLine?: number;
  fromConceptId?: string;
  fromConceptName?: string;
  /** 组卡头目录直达深链（ADR-068 ⑩）：挂载 / 路由变化时读取并设为选中目录；缺省零变化。 */
  deepLinkDir?: string;
  libraryName: string;
  onSelectDocument: (documentId: string, lineNo?: number) => void;
  onBackToOverview: () => void;
  onOpenCertifiedConcept: (conceptId: string) => void;
  onOpenPendingConcept: (pendingKey: string) => void;
  onOpenInGraph: (conceptId: string) => void;
  onDocumentPathResolved?: (relativePath: string) => void;
  /** 文档侧栏「所属知识域」行直达知识域详情（v1.3 契约 07 §三.9）。 */
  onOpenZone?: (zoneId: string) => void;
  /** v3.0 M22：文档失败横幅直达「设置 → 运行日志」。 */
  onOpenLogs?: () => void;
  /** v3.12 W2：从检索测试打开原文时提供独立返回检索测试入口。 */
  onReturnToMcpTest?: () => void;
  /** v3.14 UI-R5-06：全部同步结果「去处理」进入概念库核对真实待更新引用。 */
  onGoToReview?: () => void;
}

/**
 * 文档库视图（ADR-043 / ADR-045 / 剧本 8 ② / ADR-079 收件箱总览）：
 * - 1:1 对齐 auto-ontology `BackPanelLayout + DataTree`：左侧文档目录默认 300px（Splitter
 *   支持 240–480px 拖拽调宽），支持一键收起为 32px 窄条释放阅读空间；
 * - 未选中文档时主区 = 收件箱总览（指标条 + 待处理队列 + 最近阅读，替代原静态汇总表），
 *   选中文档后进阅读详情；活跃树默认不含已排除目录（排除后立即从树上移出）；
 * - 人工排除目录统一收口在文档树底部默认收起的 AntD Collapse「已排除目录」折叠区。
 */
export function DocumentsView({
  selectedDocumentId,
  selectedDocumentLine,
  fromConceptId,
  fromConceptName,
  deepLinkDir,
  libraryName,
  onSelectDocument,
  onBackToOverview,
  onOpenCertifiedConcept,
  onOpenPendingConcept,
  onOpenInGraph,
  onDocumentPathResolved,
  onOpenZone,
  onOpenLogs,
  onReturnToMcpTest,
  onGoToReview,
}: DocumentsViewProps) {
  const { token } = theme.useToken();
  const isMergedSubNav = useIsMergedSubNav();
  const [selectedDirPath, setSelectedDirPath] = useState<string | null>(null);
  const [treeCollapsed, setTreeCollapsed] = useState(false);
  const [overviewTab, setOverviewTab] = useState<"inbox" | "problems">("inbox");

  useEffect(() => {
    if (selectedDocumentId) rememberRecentDoc(selectedDocumentId);
  }, [selectedDocumentId]);

  const lastAppliedDeepLinkRef = useRef<string | null>(null);
  useEffect(() => {
    if (deepLinkDir === undefined || lastAppliedDeepLinkRef.current === deepLinkDir) return;
    lastAppliedDeepLinkRef.current = deepLinkDir;
    setSelectedDirPath(deepLinkDir || null);
  }, [deepLinkDir]);

  const treeQuery = useQuery({
    queryKey: queryKeys.documentsTree({ dir_path: selectedDirPath }),
    queryFn: () => apiClient.getDocumentsTree({ dir_path: selectedDirPath ?? undefined }),
  });
  const settingsQuery = useQuery({ queryKey: queryKeys.settings, queryFn: apiClient.getSettings });
  const pendingReviewCount = usePendingReviewCount();

  const handleSelectDir = (dirPath: string | null) => {
    setSelectedDirPath(dirPath);
    if (selectedDocumentId) onBackToOverview();
  };
  const handleDirExcluded = (excludedPrefix: string) => {
    if (
      selectedDirPath &&
      (selectedDirPath === excludedPrefix || selectedDirPath.startsWith(`${excludedPrefix}/`))
    ) {
      setSelectedDirPath(null);
    }
  };

  const excludedPaths = settingsQuery.data?.ignore_paths ?? [];
  const visibleItems = useMemo(() => {
    const rawItems = treeQuery.data?.items ?? [];
    const prefixes = excludedPaths.map((e) => e.path_prefix);
    return rawItems.filter((doc) => !isDocUnderExcludedPrefixes(doc.relative_path, prefixes));
  }, [treeQuery.data?.items, excludedPaths]);

  const treeErrorState = treeQuery.isError ? (
    <div className="p-3" data-testid="documents-tree-error">
      <QueryErrorState error={treeQuery.error} onRetry={() => void treeQuery.refetch()} compact />
    </div>
  ) : null;

  const rightWorkspace = selectedDocumentId ? (
    <DocumentDetailView
      key={selectedDocumentId}
      documentId={selectedDocumentId}
      initialLine={selectedDocumentLine}
      fromConceptId={fromConceptId}
      fromConceptName={fromConceptName}
      libraryName={libraryName}
      onSelectDocument={onSelectDocument}
      onOpenCertifiedConcept={onOpenCertifiedConcept}
      onOpenPendingConcept={onOpenPendingConcept}
      onOpenInGraph={onOpenInGraph}
      onBackToOverview={onBackToOverview}
      onTitleResolved={onDocumentPathResolved}
      onOpenZone={onOpenZone}
      onOpenLogs={onOpenLogs}
      onReturnToMcpTest={onReturnToMcpTest}
    />
  ) : treeQuery.isError && !treeQuery.data ? (
    <div className="p-6">
      <SemanticPageTitle title="文档库" />
      <QueryErrorState error={treeQuery.error} onRetry={() => void treeQuery.refetch()} />
    </div>
  ) : (
    <div
      className="flex h-full min-h-0 flex-col overflow-hidden"
      style={{ background: token.colorBgContainer }}
    >
      <div
        className="mx-auto w-full max-w-[960px] shrink-0 px-6 pt-3"
        data-testid="sources-overview-segmented"
      >
        <Tabs
          activeKey={overviewTab}
          onChange={(key) => setOverviewTab(key === "problems" ? "problems" : "inbox")}
          tabBarStyle={{ marginBottom: 0 }}
          data-testid="sources-tab-switch"
          items={[
            { key: "inbox", label: "收件箱" },
            { key: "problems", label: "问题文件" },
          ]}
        />
      </div>
      <div className="min-h-0 flex-1 overflow-hidden">
        {overviewTab === "problems" ? (
          <ProblemFilesView onOpenDocumentLine={onSelectDocument} />
        ) : (
          <DocumentsInboxOverview
            items={visibleItems}
            total={treeQuery.data?.total ?? 0}
            isLoading={treeQuery.isLoading}
            onSelectDocument={onSelectDocument}
            pendingReviewCount={pendingReviewCount}
            onGoToReview={() => onGoToReview?.()}
          />
        )}
      </div>
    </div>
  );

  const treePanel = (
    <div className="flex h-full min-h-0 flex-col overflow-hidden">
      {treeErrorState}
      <div className="min-h-0 flex-1">
        <DocumentTreeSidebar
          embedded={isMergedSubNav}
          tree={treeQuery.data?.tree ?? []}
          excludedPaths={excludedPaths}
          selectedDocumentId={selectedDocumentId}
          selectedDirPath={selectedDirPath}
          onSelectDocument={onSelectDocument}
          onSelectDir={handleSelectDir}
          onDirExcluded={handleDirExcluded}
          onCollapsePanel={isMergedSubNav ? undefined : () => setTreeCollapsed(true)}
        />
      </div>
    </div>
  );

  if (isMergedSubNav) {
    return (
      <div className="flex h-full min-h-0 flex-1 overflow-hidden" data-testid="documents-view">
        <MergedSubNavPortal fallback={null}>{treePanel}</MergedSubNavPortal>
        <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">{rightWorkspace}</div>
      </div>
    );
  }

  if (treeCollapsed) {
    return (
      <div className="flex h-full min-h-0 flex-1 overflow-hidden" data-testid="documents-view">
        <aside
          aria-label="文档目录已收起"
          className="flex h-full w-8 shrink-0 flex-col items-center pt-2"
          style={{
            background: token.colorBgContainer,
            borderRight: `1px solid ${token.colorBorderSecondary}`,
          }}
        >
          <Tooltip title="展开文档目录" placement="right">
            <Button
              type="text"
              size="small"
              icon={<PanelLeftOpen aria-hidden="true" />}
              aria-label="展开文档目录"
              data-testid="doc-tree-expand-btn"
              onClick={() => setTreeCollapsed(false)}
            />
          </Tooltip>
        </aside>
        <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">{rightWorkspace}</div>
      </div>
    );
  }

  return (
    <div className="flex h-full min-h-0 flex-1 overflow-hidden" data-testid="documents-view">
      <Splitter className="h-full w-full">
        <Splitter.Panel defaultSize={300} min={240} max={480}>
          {treePanel}
        </Splitter.Panel>
        <Splitter.Panel min="45%">{rightWorkspace}</Splitter.Panel>
      </Splitter>
    </div>
  );
}
