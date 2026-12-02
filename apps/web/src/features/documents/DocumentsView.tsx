import { BackPanelLayout } from "@/components/shell/BackPanelLayout";
import { apiClient } from "@/lib/api-client";
import { queryKeys } from "@/lib/query-keys";
import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { DocumentDetailView } from "./DocumentDetailView";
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
  onOpenRegisterDialog: () => void;
  onDocumentPathResolved?: (relativePath: string) => void;
}

export function DocumentsView({
  selectedDocumentId,
  libraryName,
  onSelectDocument,
  onBackToOverview,
  onOpenCertifiedConcept,
  onOpenPendingConcept,
  onOpenInGraph,
  onOpenRegisterDialog,
  onDocumentPathResolved,
}: DocumentsViewProps) {
  const [driftedOnly, setDriftedOnly] = useState(false);
  const [selectedDirPath, setSelectedDirPath] = useState<string | null>(null);

  const listQuery = useQuery({
    queryKey: queryKeys.documents({ drifted_only: driftedOnly }),
    queryFn: () => apiClient.listDocuments({ drifted_only: driftedOnly }),
  });

  return (
    <BackPanelLayout
      panelTitle="文档树"
      sidebar={
        <DocumentTreeSidebar
          tree={listQuery.data?.tree ?? []}
          selectedDocumentId={selectedDocumentId}
          selectedDirPath={selectedDirPath}
          driftedOnly={driftedOnly}
          driftedCount={listQuery.data?.drifted_count ?? 0}
          onToggleDriftedOnly={setDriftedOnly}
          onSelectDocument={onSelectDocument}
          onSelectDir={(dirPath) => {
            setSelectedDirPath(dirPath);
            if (selectedDocumentId) {
              onBackToOverview();
            }
          }}
          onOpenRegisterDialog={onOpenRegisterDialog}
        />
      }
    >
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
          items={listQuery.data?.items ?? []}
          selectedDirPath={selectedDirPath}
          driftedOnly={driftedOnly}
          isLoading={listQuery.isLoading}
          onClearDirFilter={() => setSelectedDirPath(null)}
          onSelectDocument={onSelectDocument}
        />
      )}
    </BackPanelLayout>
  );
}
