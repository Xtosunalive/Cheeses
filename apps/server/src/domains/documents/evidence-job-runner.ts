import { CheesesError } from "@cheeses/shared";
import type { EvidenceGroupStore } from "../../core/collab-evidence-group-ops.js";
import { isExcludedMaskedPath as isExcludedMaskedRelPath } from "../../core/collab-evidence-ops.js";
import type { LocalSecurityManager } from "../../core/local-security.js";
import type { ReadModelStore, RuntimeDocument } from "../../core/read-model.js";
import { resolveEffectiveModelConfig } from "../ai/index.js";
import type { EvidenceEnqueueReceipt } from "./evidence-analyze.js";
import type { EvidenceAnalysisDeps } from "./evidence-analyze.js";
import type {
  EvidenceConsentDeps,
  EvidenceConsentService,
  OneShotAuthorization,
} from "./evidence-consent-service.js";
import type { EvidenceLlmSlot } from "./evidence-group-llm.js";
import { executeJob } from "./evidence-job-execute.js";
import { EvidenceJobQueue, type QueueItem } from "./evidence-job-queue.js";
import { docInOneShotAuthorizationScope } from "./evidence-one-shot.js";
import type {
  EvidenceRecallDeps,
  EvidenceStartInput,
  EvidenceStartRef,
} from "./evidence-recall.js";
import { buildEvidenceStartInputs } from "./evidence-recall.js";
import { checkConsentForDocument } from "./evidence-scope-check.js";

/**
 * v3.7 W3 证据整理作业执行器（UI-R9-02 / AC-R9-14 / AC-R13-07）：
 * - 与概念发现共享单飞（双向互斥）；忙时按输入集合哈希去重保留待处理，释放后接续；
 *   队列仅在内存（重启不偷跑；启动清扫把遗留 running 作业标中断）；
 * - 任务绑定排队许可代次：发送前（含每次重试）/落库前逐成员重查（代次相等、最新有效
 *   模型含端点路径与云端密钥、账号、实时源哈希与观察序号、范围与实时白名单、PII、
 *   同库）；任一失败零发送/零落库；单成员范围外跳过整份输入，绝不作废整库许可；
 * - 每作业 ≤20 份输入且同显式项目；每份输入独立送模（≤9 段）；持续许可路径须至少
 *   两条不同合格定位；oneShot 补跑不核/不建持续许可、绕过完成水位与全局去重占位；
 * - 未配模型停止作业泵（不无限回队）；有限重试，耗尽释放去重占位；
 * - 复用 ai_runs（doc_hashes 透传基线 → 旧概念水位零影响）；执行异常收敛终态不悬挂；
 *   四类结果保留原因（未配模型/未许可/无匹配/失败）。
 */

export type { EvidenceEnqueueReceipt } from "./evidence-analyze.js";

export interface EvidenceOrganizeRunnerDeps {
  readonly store: ReadModelStore;
  readonly security: LocalSecurityManager;
  readonly groupStore: EvidenceGroupStore;
  readonly libraryId: string;
  readonly consentDeps: EvidenceConsentDeps;
  readonly recallDeps: EvidenceRecallDeps;
  /** 逐成员实时源复核（全文/范围哈希+观察序号；发送与落库前都会重跑）。 */
  readonly verifyMemberSource?: (unit: EvidenceStartInput["units"][number]) => boolean;
  /** fix6：整篇文档级 skip_document 门（发送/落库前逐成员重查真实全文）。 */
  readonly piiWholeDocSkip?: (documentId: string) => boolean;
  /** 分析依赖装配（组合根注入：回读校验、可见性、PII 守卫、模型调用、范围复算）。 */
  readonly buildAnalysisDeps: (slot: EvidenceLlmSlot, apiKey: string) => EvidenceAnalysisDeps;
  /** 与概念发现共享单飞的双向互斥探针（批量与同步管线忙时都抛 409）。 */
  readonly assertDiscoveryIdle: () => void;
  /** 忙时重探间隔毫秒（测试注入 0；默认 2000）。 */
  readonly retryDelayMs?: number;
  readonly now?: () => string;
}

const MAX_INPUT_ATTEMPTS = 3;

export class EvidenceOrganizeRunner {
  /** 队列是唯一任务持有者：入队即持有，取件即移出，回队/释放都经队列（无平行账）。 */
  private readonly queue = new EvidenceJobQueue();
  private active = false;
  private pumping = false;

  constructor(private readonly deps: EvidenceOrganizeRunnerDeps) {}

  /** 概念发现侧共享探针调用：本执行器有活跃作业时抛 409（双向互斥的另一半）。 */
  assertNoActiveJob(): void {
    if (this.active) {
      throw new CheesesError(
        409,
        "DISCOVERY_JOB_ACTIVE",
        "已有一次 AI 发现正在运行，请等待其完成后再试。",
      );
    }
  }

  /** 队列深度（设置回执与验收用）。 */
  pendingCount(): number {
    return this.queue.depth;
  }

  /**
   * 实扫变化入口：变更文档 → **该文档全部最新观察片段**逐一起点（改写只处理新增/变动
   * 段；排除脱敏的最新空版本跳过）→ 独立输入排队；排队即核许可/范围/模型。
   */
  enqueueFromScan(changedDocIds: readonly string[]): Promise<EvidenceEnqueueReceipt> {
    const starts = this.deps.groupStore
      .listLatestEvidenceRecords()
      .filter(
        (record) =>
          changedDocIds.includes(record.document_id) &&
          !isExcludedMaskedRelPath(record.relative_path),
      )
      .map((record) => ({
        documentId: record.document_id,
        startLine: record.start_line,
        endLine: record.end_line,
      }));
    return this.enqueueStarts(starts, false);
  }

  /** 单次明确补跑入口（本人一次性内存授权；不核/不建持久许可）。 */
  enqueueRunOnce(authorization: OneShotAuthorization): Promise<EvidenceEnqueueReceipt> {
    const starts = this.deps.groupStore
      .listLatestEvidenceRecords()
      .filter((record) => !isExcludedMaskedRelPath(record.relative_path))
      .map((record) => ({
        documentId: record.document_id,
        startLine: record.start_line,
        endLine: record.end_line,
      }));
    return this.enqueueStarts(starts, true, authorization);
  }

  /** 排队（异步组装完成后回实数）：逐起点核对，去重后按项目分桶成作业。 */
  async enqueueStarts(
    starts: readonly EvidenceStartRef[],
    oneShot: boolean,
    oneShotAuthorization?: OneShotAuthorization,
  ): Promise<EvidenceEnqueueReceipt> {
    let reason = "";
    const scopeChecked: EvidenceStartRef[] = [];
    for (const start of starts) {
      const doc = this.deps.store.getDocumentById(start.documentId);
      if (!doc) {
        reason = "EVIDENCE_ORG_DOC_GONE";
        continue;
      }
      // 排队即核：未配模型/许可失效/范围外 → 零排队（范围外仅跳过该文档，不作废许可）；
      // 单次补跑（oneShot）不核持续许可（显式授权即本次放行），发送前仍逐成员核对。
      if (!oneShot) {
        const check = checkConsentForDocument(this.deps.consentDeps, doc);
        if (!check.ok) {
          // 保留首个原因（硬性失配会持久写停，后续起点原因会变为「已撤销」，不失真）。
          if (!reason) reason = check.reason;
          continue;
        }
      } else if (!oneShotAuthorization) {
        throw new CheesesError(403, "ROLE_FORBIDDEN", "单次补跑缺少一次性授权，拒绝入队。");
      } else if (
        this.deps.security.getEvidenceInvalidationCounter() !==
        oneShotAuthorization.invalidationStamp
      ) {
        // fix4：入队前核对失效计数（授权创建后任何配置变化 → 拒绝入队）。
        reason = "EVIDENCE_ORG_INVALIDATED";
        continue;
      }
      scopeChecked.push(start);
    }
    // 单次补跑：以一次性授权范围构建本批召回筛选（同库、同授权对象，绝不串持续许可）；
    // fix6：并遵循整篇 skip_document 门（命中文档任何段不得进入候选）。
    const recallDeps: EvidenceRecallDeps = oneShot
      ? {
          ...this.deps.recallDeps,
          inAuthorizedScope: (documentId) => {
            const doc = this.deps.store.getDocumentById(documentId);
            if (doc == null) return false;
            if (this.deps.piiWholeDocSkip?.(documentId)) return false;
            return (
              oneShotAuthorization != null &&
              docInOneShotAuthorizationScope(oneShotAuthorization, {
                documentId: doc.document.id,
                relativePath: doc.document.relative_path,
              })
            );
          },
        }
      : this.deps.recallDeps;
    // 组装期间源改写（实时回读核验失败）→ 放弃本批组装，留待下次实扫补采。
    let inputs: EvidenceStartInput[];
    try {
      inputs = await buildEvidenceStartInputs(recallDeps, scopeChecked);
    } catch {
      reason = "EVIDENCE_RECALL_SOURCE_CHANGED";
      void this.pump();
      return { queued: 0, deduplicated: 0, reason };
    }
    // fix5：单次与持续任务一律绑定排队时失效计数（PII/模型/白名单/撤销）。
    const generationAtEnqueue =
      this.deps.consentDeps.security.getEvidenceOrganizeConsent()?.generation ?? 0;
    const invalidationAtEnqueue = this.deps.security.getEvidenceInvalidationCounter();
    // 持续许可路径门禁（UI-R9-01）：至少两条不同合格定位才自动送模；无跨篇匹配
    //（inputs 少于起点）或候选不足两条 → 跳过该起点（绝不单独发送起点自身）。
    const candidates: QueueItem[] = [];
    for (const input of inputs) {
      if (!oneShot && input.units.length < 2) {
        reason = "EVIDENCE_ORG_INSUFFICIENT_MEMBERS";
        continue;
      }
      const doc = this.deps.store.getDocumentById(input.start.documentId);
      if (!doc) continue;
      candidates.push({
        input,
        doc,
        projectKey: input.startProject ?? "",
        oneShot,
        oneShotAuthorization,
        generationAtEnqueue,
        invalidationAtEnqueue,
        attempts: 0,
      });
    }
    const { queued, deduplicated } = this.queue.enqueue(candidates, oneShot);
    if (!oneShot && (candidates.length < inputs.length || inputs.length < scopeChecked.length)) {
      reason = "EVIDENCE_ORG_INSUFFICIENT_MEMBERS";
    }
    void this.pump();
    return { queued, deduplicated, reason };
  }

  /**
   * 作业泵：单飞空闲即取下一作业；忙时保留待处理并定时重探；未配模型时**停止泵**
   * （输入保留在队列，由下一次实扫/补跑触发，绝不无限回队）；执行异常收敛终态。
   */
  private async pump(): Promise<void> {
    if (this.pumping) return;
    this.pumping = true;
    try {
      while (this.queue.depth > 0) {
        if (this.active) return;
        try {
          this.deps.assertDiscoveryIdle();
        } catch {
          setTimeout(() => void this.pump(), this.deps.retryDelayMs ?? 2000);
          return;
        }
        // 未配模型：先停泵（输入保留在队列），由下一次实扫/补跑触发；绝不取件后空转。
        const resolved = this.resolveSlot();
        if (!resolved) return;
        const job = this.queue.takeJob();
        if (!job) return;
        this.active = true;
        try {
          // 单作业执行（ai_runs 登记 + 逐输入送模 + 终态回写）拆至
          // `evidence-job-execute.ts`；失败输入按有限次数回队，耗尽释放去重占位。
          const execution = await executeJob(
            this.jobExecutionDeps(),
            job.jobId,
            job.inputs,
            resolved.slot,
            resolved.apiKey,
          );
          for (const failed of execution.failedItems) {
            failed.attempts += 1;
            if (failed.attempts >= MAX_INPUT_ATTEMPTS) {
              // 重试耗尽：释放去重占位（补跑可重新入队），不无限回队。
              this.queue.releaseDedupe(failed.input);
            } else {
              this.queue.push(failed);
            }
          }
        } catch {
          // 执行异常（含模型端点抛错）：作业终态已在 executeJob 收敛；此处绝不悬挂。
          this.active = false;
          this.pumping = false;
          return;
        } finally {
          this.active = false;
        }
      }
    } finally {
      this.pumping = false;
    }
  }

  private resolveSlot() {
    const { slot, apiKey } = resolveEffectiveModelConfig(
      "discovery",
      this.deps.security.getAiModelsConfig(),
    );
    return slot.enabled ? { slot, apiKey } : null;
  }

  /** 作业执行依赖快照（executeJob 注入面；不含 runner 队列状态）。 */
  private jobExecutionDeps() {
    return {
      store: this.deps.store,
      groupStore: this.deps.groupStore,
      now: this.deps.now,
      buildAnalysisDeps: this.deps.buildAnalysisDeps,
      consentDeps: this.deps.consentDeps,
      verifyMemberSource: this.deps.verifyMemberSource,
      piiWholeDocSkip: this.deps.piiWholeDocSkip,
    };
  }
}
