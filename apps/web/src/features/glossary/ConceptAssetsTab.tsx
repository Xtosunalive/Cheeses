import type { ConceptDetailResponse } from "@cheeses/shared";
import { EvidenceSection } from "./CertifiedDetailSections";
import { WakeupPanel } from "./WakeupPanel";

export interface ConceptAssetsTabProps {
  data: ConceptDetailResponse;
  onOpenDocument: (
    documentId: string,
    lineNo?: number,
    fromConcept?: { id: string; name: string },
  ) => void;
  onConflict: () => void;
}

/**
 * 概念详情 Tab 3「资产」（ADR-090 / ADR-094）：
 * 按来源文档组织摘录；他人材料（`can_open_source === false`）仅展示标题与摘录，不暴露路径且不可跳转。
 */
export function ConceptAssetsTab({ data, onOpenDocument, onConflict }: ConceptAssetsTabProps) {
  return (
    <div className="space-y-4" data-testid="concept-assets-tab">
      <EvidenceSection
        evidence={data.evidence}
        evidenceByDocument={data.evidence_by_document}
        allSourcesRemoved={data.all_sources_removed}
        onOpenDocument={(docId, lineNo) =>
          onOpenDocument(docId, lineNo, { id: data.concept.id, name: data.concept.name })
        }
        extraContent={
          <WakeupPanel
            conceptId={data.concept.id}
            detail={data}
            onConflict={onConflict}
            onOpenDocument={(docId, lineNo) =>
              onOpenDocument(docId, lineNo, { id: data.concept.id, name: data.concept.name })
            }
          />
        }
      />
    </div>
  );
}
