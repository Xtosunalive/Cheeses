import type { LocalSecurityManager } from "../core/local-security.js";
import type { ReadModelStore } from "../core/read-model.js";
import {
  type DiscoveryHistorySupplementService,
  DiscoveryJobRunner,
  DiscoveryPipeline,
} from "../domains/ai/index.js";

/**
 * 概念发现与证据整理的单飞接线（v3.7 W3；自 `library-runtime.ts` 拆出以守函数红线）：
 * - 同步管线 ↔ 异步批量共享互斥（既有语义不变）；
 * - 双向互斥：概念发现的共享同步探针并入证据整理作业探针——概念发现忙时证据作业
 *   挂起，证据作业运行中时概念发现批量/同步被拒；证据侧探针由组合根回填。
 */
export interface DiscoveryWiring {
  readonly pipeline: DiscoveryPipeline;
  readonly jobRunner: DiscoveryJobRunner;
  /** 组合根回填：证据整理作业活跃探针（概念发现侧调用）。 */
  setEvidenceOrganizeProbe(probe: (() => void) | null): void;
}

/**
 * v3.7 W5（UI-R9-03 / AC-R9-15）：把证据侧历史补料服务懒桥接进两条发现路径——
 * getter 仅在首次发送时求值，保持证据装配的延迟初始化语义（ai 域零反向依赖）。
 */
export function bridgeHistorySupplement(
  wiring: Pick<DiscoveryWiring, "pipeline" | "jobRunner">,
  get: () => DiscoveryHistorySupplementService,
): void {
  const lazy: DiscoveryHistorySupplementService = {
    resolve: (input) => get().resolve(input),
    recheck: (supplement) => get().recheck(supplement),
    historyWatermarkFor: (documentId) => get().historyWatermarkFor?.(documentId) ?? null,
  };
  wiring.pipeline.setHistorySupplementProvider(lazy);
  wiring.jobRunner.setHistorySupplementProvider(lazy);
}

export function wireDiscoverySingleFlight(deps: {
  readonly store: ReadModelStore;
  readonly piiGuard: unknown;
  readonly security: LocalSecurityManager;
}): DiscoveryWiring {
  const pipeline = new DiscoveryPipeline({
    store: deps.store,
    piiGuard: deps.piiGuard as ConstructorParameters<typeof DiscoveryPipeline>[0]["piiGuard"],
    security: deps.security,
  });
  pipeline.setAuditRetentionResolver(() => deps.security.getAuditRetentionDays());
  const jobRunner = new DiscoveryJobRunner({
    store: deps.store,
    piiGuard: deps.piiGuard as ConstructorParameters<typeof DiscoveryJobRunner>[0]["piiGuard"],
    security: deps.security,
  });
  jobRunner.setAuditRetentionResolver(() => deps.security.getAuditRetentionDays());
  // fix7 必改2：单飞**双向**互斥对齐——证据作业探针同时并入批量侧（pipeline 共享
  // 探针）与同步侧（jobRunner 共享同步探针）；证据侧探针由组合根回填。
  let evidenceOrganizeProbe: (() => void) | null = null;
  pipeline.setSharedSingleFlightProbe(() => {
    jobRunner.assertNoActiveJob();
    evidenceOrganizeProbe?.();
  });
  jobRunner.setSharedSyncRunProbe(() => {
    pipeline.assertNoSyncRun();
    evidenceOrganizeProbe?.();
  });
  return {
    pipeline,
    jobRunner,
    setEvidenceOrganizeProbe(probe) {
      evidenceOrganizeProbe = probe;
    },
  };
}
