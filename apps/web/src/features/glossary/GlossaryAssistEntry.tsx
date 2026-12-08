import { Button } from "antd";
import { useState } from "react";
import { DedupeCandidatesDrawer } from "./DedupeCandidatesDrawer";
import { RelationSuggestionsDrawer } from "./RelationSuggestionsDrawer";

export interface GlossaryAssistEntryProps {
  /** 域工作区内打开时限定扫描范围（缺省全库）。 */
  domainId?: string;
}

/**
 * v3.0 M23 建库辅助入口（概念库胶囊工具条右侧）：去重候选 / 建图建议两个业务动作按钮
 * 与对应抽屉（打开才发扫描请求，关闭态零 DOM 与零请求）。
 */
export function GlossaryAssistEntry({ domainId }: GlossaryAssistEntryProps) {
  const [dedupeOpen, setDedupeOpen] = useState(false);
  const [relationOpen, setRelationOpen] = useState(false);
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
    </>
  );
}
