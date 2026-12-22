import { describe, expect, it, vi } from "vitest";
import { wireDiscoverySingleFlight } from "../../src/boot/ai-discovery-wiring.js";
import { DiscoveryJobRunner, DiscoveryPipeline } from "../../src/domains/ai/index.js";

/**
 * v3.7 W3 fix7 必改2：单飞**双向互斥**接线回归（真实 DiscoveryPipeline/JobRunner +
 * wireDiscoverySingleFlight 组合根接线，不触真实模型）：
 * - 证据整理作业探针回填后，**同步单篇管线与批量作业两侧的共享探针都必须调用它**——
 *   此前仅批量侧接线，同步 runDiscovery 可与证据作业并行打模型（复核必改）；
 * - 探针静默时两个方向照常放行（不误伤）；jobRunner 侧同时保留既有
 *   `pipeline.assertNoSyncRun` 语义（不放宽）。
 */

function makeSecurityStub() {
  return {
    getAuditRetentionDays: () => 90,
    getAiModelsConfig: () => ({ overrides: {} }),
  } as never;
}

function makeWiring() {
  const security = makeSecurityStub();
  const setSingleFlight = vi.spyOn(DiscoveryPipeline.prototype, "setSharedSingleFlightProbe");
  const setSyncRun = vi.spyOn(DiscoveryJobRunner.prototype, "setSharedSyncRunProbe");
  const wiring = wireDiscoverySingleFlight({
    store: {} as never,
    piiGuard: {} as never,
    security,
  });
  const pipelineProbe = setSingleFlight.mock.calls.at(-1)?.[0] ?? null;
  const jobRunnerSyncProbe = setSyncRun.mock.calls.at(-1)?.[0] ?? null;
  return { wiring, pipelineProbe, jobRunnerSyncProbe };
}

describe("boot/ai-discovery-wiring（单飞双向互斥接线）", () => {
  it("证据探针回填 → 同步管线与批量作业两侧共享探针均调用证据探针", () => {
    const { wiring, pipelineProbe, jobRunnerSyncProbe } = makeWiring();
    expect(pipelineProbe).not.toBeNull();
    expect(jobRunnerSyncProbe).not.toBeNull();
    wiring.setEvidenceOrganizeProbe(() => {
      throw new Error("EVIDENCE_JOB_ACTIVE");
    });
    // 同步方向：pipeline 共享探针（runDiscovery 的 assertNoActiveExternalJob）被证据阻断。
    expect(() => pipelineProbe!()).toThrow("EVIDENCE_JOB_ACTIVE");
    // 批量方向：jobRunner 共享同步探针同样被证据阻断。
    expect(() => jobRunnerSyncProbe!()).toThrow("EVIDENCE_JOB_ACTIVE");
  });

  it("证据探针静默 → 两方向照常放行（不误伤既有语义）", () => {
    const { wiring, pipelineProbe, jobRunnerSyncProbe } = makeWiring();
    wiring.setEvidenceOrganizeProbe(() => undefined);
    expect(() => pipelineProbe!()).not.toThrow();
    expect(() => jobRunnerSyncProbe!()).not.toThrow();
    wiring.setEvidenceOrganizeProbe(null);
    expect(() => pipelineProbe!()).not.toThrow();
    expect(() => jobRunnerSyncProbe!()).not.toThrow();
  });
});
