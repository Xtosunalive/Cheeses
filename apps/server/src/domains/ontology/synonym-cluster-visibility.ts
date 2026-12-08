import type { SynonymCluster } from "@cheeses/shared";
import { isPendingEvidenceQuarantined } from "../../core/ignore-paths.js";
import type { ActorFilter } from "../../core/member-source-dirs.js";
import type { ReadModelStore } from "../../core/read-model.js";

/**
 * M9 归并建议折叠组可见性过滤（v1.2.3 红队观察项收口：从 ontology/service.ts 抽离的
 * 独立 helper，ADR-071 ② 隔离口径）：归并组 Fail-Closed 跟随成员隔离——任一成员命中
 * `ontology.yaml#ignore_paths` 即整组隐藏（避免归并预览泄漏已排除目录的候选名）；
 * 取消排除后随成员一并恢复。纯读函数，零缓存零副作用。
 */
export function listVisibleSynonymClusters(
  store: ReadModelStore,
  actor?: ActorFilter,
): SynonymCluster[] {
  const ignorePaths = store.getOntology().ignore_paths;
  const resolveDoc = (docId: string) => store.getDocumentById(docId)?.document;
  return store.listSynonymClusters(actor).filter(
    (cluster) =>
      !cluster.member_pending_keys.some((key) => {
        const member = store.getPendingConcept(key);
        return (
          member !== undefined &&
          isPendingEvidenceQuarantined(member.evidence, ignorePaths, resolveDoc)
        );
      }),
  );
}
