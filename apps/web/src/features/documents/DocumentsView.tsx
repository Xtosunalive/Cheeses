import { DocumentDetailView } from "@/features/documents/DocumentDetailView";
import { apiClient } from "@/lib/api-client";
import { queryKeys } from "@/lib/query-keys";
import { useQuery } from "@tanstack/react-query";
import { Splitter } from "antd";
import { useState } from "react";
import { DocumentTreeSidebar } from "./DocumentTreeSidebar";
import { DocumentsOverviewTable } from "./DocumentsOverviewTable";

export interface DocumentsViewProps {
  selectedDocumentId?: string;
  libraryName: string;
  onSelectDocument: (documentId: string) => void;
  onBackToOverview: () => void;
  onOpenCertifiedConcept: (conceptId: string) => void;
  onOpenPendingConcept: (pendingKey: string) => void;
  onOpenInGraph: (conceptId: string) => void;
  onDocumentPathResolved?: (relativePath: string) => void;
}

/**
 * 文档库视图（ADR-043 / 剧本 8 ②）：`Tree.DirectoryTree + Splitter` 左树右表，
 * 树端点常驻 `include_blacklisted=true`（拉黑目录仍可见、置灰、可右键移出）。
 * 树选目录 → 右侧汇总表按 dir_path 过滤；表内目录列点击反向选中树节点。
 */
export function DocumentsView({
  selectedDocumentId,
  libraryName,
  onSelectDocument,
  onBackToOverview,
  onOpenCertifiedConcept,
  onOpenPendingConcept,
  onOpenInGraph,
  onDocumentPathResolved,
}: DocumentsViewProps) {
  const [driftedOnly, setDriftedOnly] = useState(false);
  const [selectedDirPath, setSelectedDirPath] = useState<string | null>(null);

  const treeQuery = useQuery({
    queryKey: queryKeys.documentsTree({
      dir_path: selectedDirPath,
      drifted_only: driftedOnly,
      include_blacklisted: true,
    }),
    queryFn: () =>
      apiClient.getDocumentsTree({
        dir_path: selectedDirPath ?? undefined,
        drifted_only: driftedOnly || undefined,
        include_blacklisted: true,
      }),
  });

  const handleSelectDir = (dirPath: string | null) => {
    setSelectedDirPath(dirPath);
    if (selectedDocumentId) {
      onBackToOverview();
    }
  };

  return (
    <div className="flex h-full min-h-0 flex-1 overflow-hidden" data-testid="documents-view">
      <Splitter className="h-full w-full">
        <Splitter.Panel defaultSize="22%" min="16%" max="40%">
          <DocumentTreeSidebar
            tree={treeQuery.data?.tree ?? []}
            selectedDocumentId={selectedDocumentId}
            selectedDirPath={selectedDirPath}
            driftedOnly={driftedOnly}
            driftedCount={treeQuery.data?.drifted_count ?? 0}
            onToggleDriftedOnly={setDriftedOnly}
            onSelectDocument={onSelectDocument}
            onSelectDir={handleSelectDir}
          />
        </Splitter.Panel>
        <Splitter.Panel min="50%">
          {selectedDocumentId ? (
            <DocumentDetailView
              key={selectedDocumentId}
              documentId={selectedDocumentId}
              libraryName={libraryName}
              onSelectDocument={onSelectDocument}
              onOpenCertifiedConcept={onOpenCertifiedConcept}
              onOpenPendingConcept={onOpenPendingConcept}
              onOpenInGraph={onOpenInGraph}
              onBackToOverview={onBackToOverview}
              onTitleResolved={onDocumentPathResolved}
            />
          ) : (
            <DocumentsOverviewTable
              items={treeQuery.data?.items ?? []}
              selectedDirPath={selectedDirPath}
              driftedOnly={driftedOnly}
              isLoading={treeQuery.isLoading}
              onClearDirFilter={() => setSelectedDirPath(null)}
              onSelectDocument={onSelectDocument}
              onSelectDir={handleSelectDir}
            />
          )}
        </Splitter.Panel>
      </Splitter>
    </div>
  );
}
