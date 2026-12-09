import { Button } from "antd";
import { useState } from "react";
import { AliasGlossaryDrawer } from "./AliasGlossaryDrawer";
import { CleanupListDrawer } from "./CleanupListDrawer";
import { ConceptTypesDrawer } from "./ConceptTypesDrawer";
import { DedupeCandidatesDrawer } from "./DedupeCandidatesDrawer";
import { RelationSuggestionsDrawer } from "./RelationSuggestionsDrawer";

export interface GlossaryAssistEntryProps {
  /** 域工作区内打开时限定扫描范围（缺省全库）。 */
  domainId?: string;
  /** 清理清单「去处理」直达概念详情。 */
  onOpenCertified?: (conceptId: string) => void;
  /** 建图建议证据 `L{n}` 行下钻（v3.1 返工轮 2，App 层路由 source-detail + line）。 */
  onOpenDocument?: (documentId: string, lineNo?: number) => void;
}

/**
 * v3.0 建库与治理辅助入口（概念库胶囊工具条右侧）：
 * 去重候选 / 建图建议（M23）+ 清理清单 / 概念类型（M24）+ 别名词典（v3.1 M25，
 * 非 Owner 只读查看，Owner 可管理）；全部抽屉打开才发请求，关闭态零 DOM 与零请求。
 */
export function GlossaryAssistEntry({
  domainId,
  onOpenCertified,
  onOpenDocument,
}: GlossaryAssistEntryProps) {
  const [dedupeOpen, setDedupeOpen] = useState(false);
  const [relationOpen, setRelationOpen] = useState(false);
  const [cleanupOpen, setCleanupOpen] = useState(false);
  const [typesOpen, setTypesOpen] = useState(false);
  const [aliasGlossaryOpen, setAliasGlossaryOpen] = useState(false);

  return (
    <>
      {/* 终验裁决 #64 硬伤 3：整组按钮 flex-nowrap + whitespace-nowrap，作为单一
          弹性单元参与外层排布——任一按钮绝不逐个折行跌落到第二行。 */}
      <div className="flex flex-nowrap items-center whitespace-nowrap">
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
        <Button
          type="text"
          size="small"
          onClick={() => setTypesOpen(true)}
          data-testid="btn-open-concept-types-drawer"
        >
          概念类型
        </Button>
        <Button
          type="text"
          size="small"
          onClick={() => setAliasGlossaryOpen(true)}
          data-testid="btn-open-alias-glossary-drawer"
        >
          别名词典
        </Button>
      </div>
      <DedupeCandidatesDrawer
        open={dedupeOpen}
        onClose={() => setDedupeOpen(false)}
        domainId={domainId}
      />
      <RelationSuggestionsDrawer
        open={relationOpen}
        onClose={() => setRelationOpen(false)}
        domainId={domainId}
        onOpenDocument={onOpenDocument}
      />
      <CleanupListDrawer
        open={cleanupOpen}
        onClose={() => setCleanupOpen(false)}
        onOpenCertified={onOpenCertified ?? (() => undefined)}
      />
      <ConceptTypesDrawer open={typesOpen} onClose={() => setTypesOpen(false)} />
      <AliasGlossaryDrawer open={aliasGlossaryOpen} onClose={() => setAliasGlossaryOpen(false)} />
    </>
  );
}
