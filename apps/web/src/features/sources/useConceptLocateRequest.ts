import { useRef, useState } from "react";

export interface ConceptLocateRequest {
  readonly entityKey: string;
  readonly lineNo: number;
  readonly nonce: number;
}

/**
 * 侧栏概念清单导航请求（v3.6.2 / M41 验收修订纯拆自 `DocumentDetailView.tsx`）：
 * 递增 nonce 驱动阅读画布「滚动落定后在词旁固定浮卡」；正文滚动与高亮由
 * jumpLine / activeEntityKey 既有链路承担。
 */
export function useConceptLocateRequest() {
  const [locateRequest, setLocateRequest] = useState<ConceptLocateRequest | null>(null);
  const nonceRef = useRef(0);

  const locateConcept = (
    entityKey: string,
    lineNo: number,
    select: (entityKey: string, lineNo: number) => void,
    jump: (lineNo: number) => void,
  ) => {
    nonceRef.current += 1;
    setLocateRequest({ entityKey, lineNo, nonce: nonceRef.current });
    select(entityKey, lineNo);
    jump(lineNo);
  };

  return { locateRequest, locateConcept };
}
