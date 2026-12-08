import { useOptionalAuth } from "@/lib/auth-context";
import { Button } from "antd";
import { useState } from "react";
import { CleanupListDrawer } from "./CleanupListDrawer";
import { ConceptTypesDrawer } from "./ConceptTypesDrawer";
import { DedupeCandidatesDrawer } from "./DedupeCandidatesDrawer";
import { RelationSuggestionsDrawer } from "./RelationSuggestionsDrawer";

export interface GlossaryAssistEntryProps {
  /** 域工作区内打开时限定扫描范围（缺省全库）。 */
  domainId?: string;
  /** 清理清单「去处理」直达概念详情。 */
  onOpenCertified?: (conceptId: string) => void;
}

/**
 * v3.0 建库与治理辅助入口（概念库胶囊工具条右侧）：
 * 去重候选 / 建图建议（M23）+ 清理清单 / 概念类型（M24，概念类型仅 Owner 可见）；
 * 全部抽屉打开才发请求，关闭态零 DOM 与零请求。
 */
export function GlossaryAssistEntry({ domainId, onOpenCertified }: GlossaryAssistEntryProps) {
  const auth = useOptionalAuth();
  const isOwner = auth === null ? true : auth.status?.account?.system_role === "owner";
  const [dedupeOpen, setDedupeOpen] = useState(false);
  const [relationOpen, setRelationOpen] = useState(false);
  const [cleanupOpen, setCleanupOpen] = useState(false);
  const [typesOpen, setTypesOpen] = useState(false);

  return (
    <>
      <Button
        type="text"
        size="small"
        onClick={() => setDedupeOpen(true)}
        data-testid="btn-open-dedupe-drawer"
      >
        去重候选
      </Button>
      <Button
        type="text"
        size="small"
        onClick={() => setRelationOpen(true)}
        data-testid="btn-open-relation-drawer"
      >
        建图建议
      </Button>
      <Button
        type="text"
        size="small"
        onClick={() => setCleanupOpen(true)}
        data-testid="btn-open-cleanup-drawer"
      >
        清理清单
      </Button>
      {isOwner ? (
        <Button
          type="text"
          size="small"
          onClick={() => setTypesOpen(true)}
          data-testid="btn-open-concept-types-drawer"
        >
          概念类型
        </Button>
      ) : null}
      <DedupeCandidatesDrawer
        open={dedupeOpen}
        onClose={() => setDedupeOpen(false)}
        domainId={domainId}
      />
      <RelationSuggestionsDrawer
        open={relationOpen}
        onClose={() => setRelationOpen(false)}
        domainId={domainId}
      />
      <CleanupListDrawer
        open={cleanupOpen}
        onClose={() => setCleanupOpen(false)}
        onOpenCertified={onOpenCertified ?? (() => undefined)}
      />
      {isOwner ? <ConceptTypesDrawer open={typesOpen} onClose={() => setTypesOpen(false)} /> : null}
    </>
  );
}
