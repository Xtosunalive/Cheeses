import { QueryErrorState } from "@/components/shell/QueryErrorState";
import { SemanticPageTitle } from "@/components/shell/SemanticPageTitle";
import { DocumentDetailView } from "@/features/documents/DocumentDetailView";
import { toastDiscoveryResult } from "@/lib/ai-discovery";
import { ApiClientError, apiClient } from "@/lib/api-client";
import { queryKeys } from "@/lib/query-keys";
import { toast } from "@/lib/toast";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Button, Splitter, Tooltip, theme } from "antd";
import { PanelLeftOpen } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { DocumentTreeSidebar } from "./DocumentTreeSidebar";
import { DocumentsOverviewTable } from "./DocumentsOverviewTable";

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
  onSelectDocument: (documentId: string) => void;
  onBackToOverview: () => void;
  onOpenCertifiedConcept: (conceptId: string) => void;
  onOpenPendingConcept: (pendingKey: string) => void;
  onOpenInGraph: (conceptId: string) => void;
  onDocumentPathResolved?: (relativePath: string) => void;
  /** 文档侧栏「所属知识域」行直达知识域详情（v1.3 契约 07 §三.9）。 */
  onOpenZone?: (zoneId: string) => void;
}

/**
 * 文档库视图（ADR-043 / ADR-045 / 剧本 8 ②）：
 * - 1:1 对齐 auto-ontology `BackPanelLayout + DataTree`：左侧文档目录默认 300px（Splitter
 *   支持 240–480px 拖拽调宽），支持一键收起为 32px 窄条释放阅读空间；
 * - 活跃文档树与右侧同构汇总表默认不含已排除目录（排除后立即从上方树移出）；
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
}: DocumentsViewProps) {
  const { token } = theme.useToken();
  const queryClient = useQueryClient();
  const [driftedOnly, setDriftedOnly] = useState(false);
  const [selectedDirPath, setSelectedDirPath] = useState<string | null>(null);
  const [treeCollapsed, setTreeCollapsed] = useState(false);

  // 目录深链（#/documents?dir=<prefix>）：设为选中目录；祖先目录由目录树的
  // 既有上溯展开 effect 打开。无参数（undefined）时行为零变化。
  const lastAppliedDeepLinkRef = useRef<string | null>(null);
  useEffect(() => {
    if (deepLinkDir === undefined) return;
    if (lastAppliedDeepLinkRef.current === deepLinkDir) return;
    lastAppliedDeepLinkRef.current = deepLinkDir;
    setSelectedDirPath(deepLinkDir || null);
  }, [deepLinkDir]);

  const treeQuery = useQuery({
    queryKey: queryKeys.documentsTree({
      dir_path: selectedDirPath,
      drifted_only: driftedOnly,
    }),
    queryFn: () =>
      apiClient.getDocumentsTree({
        dir_path: selectedDirPath ?? undefined,
        drifted_only: driftedOnly || undefined,
      }),
  });

  const settingsQuery = useQuery({
    queryKey: queryKeys.settings,
    queryFn: apiClient.getSettings,
  });

  const handleSelectDir = (dirPath: string | null) => {
    setSelectedDirPath(dirPath);
    if (selectedDocumentId) {
      onBackToOverview();
    }
  };

  const handleDirExcluded = (excludedPrefix: string) => {
    if (
      selectedDirPath &&
      (selectedDirPath === excludedPrefix || selectedDirPath.startsWith(`${excludedPrefix}/`))
    ) {
      setSelectedDirPath(null);
    }
  };

  // M9：目录级按需 AI 发现（契约 01：仅目录菜单人工触发，绝不随保存自动运行）。
  const discoverDirMutation = useMutation({
    mutationFn: (dirPath: string) =>
      apiClient.runAiDiscovery({ scope: "directory", dir_path: dirPath }),
    onSuccess: async (result) => {
      toastDiscoveryResult(result);
      await queryClient.invalidateQueries();
    },
    onError: (err) => {
      // ADR-066：发现范围由「语义编译 → 允许范围」决定，拦截时把「去哪配置」直接说清楚
      const base = err instanceof ApiClientError ? err.message : "AI 发现失败，请重试。";
      const guided =
        err instanceof ApiClientError && err.status === 403
          ? `${base}。可到「设置 → 语义编译 → 允许范围」勾选该目录后再试。`
          : base;
      toast.error(guided);
    },
  });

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
    />
  ) : treeQuery.isError && !treeQuery.data ? (
    <div className="p-6">
      <SemanticPageTitle title="文档库" />
      {/* AC-R7-07 诚实四态：汇总表请求失败就近重试，绝不伪装空表 */}
      <QueryErrorState error={treeQuery.error} onRetry={() => void treeQuery.refetch()} />
    </div>
  ) : (
    <DocumentsOverviewTable
      items={visibleItems}
      selectedDirPath={selectedDirPath}
      driftedOnly={driftedOnly}
      isLoading={treeQuery.isLoading}
      onSelectDocument={onSelectDocument}
    />
  );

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
          <div className="flex h-full min-h-0 flex-col overflow-hidden">
            {treeErrorState}
            <div className="min-h-0 flex-1">
              <DocumentTreeSidebar
                tree={treeQuery.data?.tree ?? []}
                excludedPaths={excludedPaths}
                selectedDocumentId={selectedDocumentId}
                selectedDirPath={selectedDirPath}
                driftedOnly={driftedOnly}
                driftedCount={treeQuery.data?.drifted_count ?? 0}
                onToggleDriftedOnly={setDriftedOnly}
                onSelectDocument={onSelectDocument}
                onSelectDir={handleSelectDir}
                onDirExcluded={handleDirExcluded}
                onDiscoverDir={(dirPath) => discoverDirMutation.mutate(dirPath)}
                onCollapsePanel={() => setTreeCollapsed(true)}
              />
            </div>
          </div>
        </Splitter.Panel>
        <Splitter.Panel min="45%">{rightWorkspace}</Splitter.Panel>
      </Splitter>
    </div>
  );
}
