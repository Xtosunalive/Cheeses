import crypto from "node:crypto";
import type { OneShotAuthorization } from "./evidence-consent-service.js";
import type { EvidenceStartInput } from "./evidence-recall.js";

/**
 * v3.7 W3 证据整理待处理队列（自 `evidence-job-runner.ts` 拆出以守单文件红线）：
 * - 队列是**唯一持有者**：入队即持有整份任务对象（执行器不保留平行列表，取件即移出，
 *   失败回队/耗尽释放都经本队列，绝不悬挂两份账）；
 * - 输入集合哈希去重占位（持续许可路径防同集合重复排队；失败耗尽释放占位；
 *   单次补跑绕过全局占位、仅批内去重——显式授权必须真实重发）；
 * - 作业分桶：与队首同显式项目（严禁同批混项目），每作业 ≤INPUTS_PER_JOB 份输入。
 */

/** 队列任务（唯一持有形态；执行器侧一次性授权/排队代次随对象携带）。 */
export interface QueueItem {
  readonly input: EvidenceStartInput;
  readonly doc: import("../../core/read-model.js").RuntimeDocument;
  readonly projectKey: string;
  readonly oneShot: boolean;
  /** 单次补跑的一次性内存授权（oneShot 必填；scope 与状态戳唯一依据）。 */
  readonly oneShotAuthorization?: OneShotAuthorization;
  /** 排队时的许可代次（撤销后重开 → 代次变化 → 旧任务丢弃）。 */
  readonly generationAtEnqueue: number;
  /** fix5：排队时的单次失效计数（PII/模型/白名单/撤销变化 → 旧任务丢弃）。 */
  readonly invalidationAtEnqueue: number;
  attempts: number;
}

const INPUTS_PER_JOB = 20;

function inputCollectionHash(units: EvidenceStartInput["units"]): string {
  return units
    .map((unit) => `${unit.evidenceId}|${unit.sourceSequence}|${unit.contentHash}`)
    .sort()
    .join("|");
}

/** FIFO 待处理队列：唯一任务持有者（去重占位、同项目分桶、取件/回队/释放）。 */
export class EvidenceJobQueue {
  private readonly items: QueueItem[] = [];
  private readonly seenHashes = new Set<string>();

  get depth(): number {
    return this.items.length;
  }

  /** 去重入队（oneShot 绕过全局占位）；返回实数、去重数与实际入队的任务对象。 */
  enqueue(
    candidates: ReadonlyArray<QueueItem>,
    oneShot: boolean,
  ): { queued: number; deduplicated: number; accepted: readonly QueueItem[] } {
    let queued = 0;
    let deduplicated = 0;
    const accepted: QueueItem[] = [];
    const batchSeen = new Set<string>();
    for (const candidate of candidates) {
      const hash = inputCollectionHash(candidate.input.units);
      if (oneShot) {
        if (batchSeen.has(hash)) {
          deduplicated += 1;
          continue;
        }
        batchSeen.add(hash);
      } else {
        if (this.seenHashes.has(hash)) {
          deduplicated += 1;
          continue;
        }
        this.seenHashes.add(hash);
      }
      this.items.push(candidate);
      accepted.push(candidate);
      queued += 1;
    }
    return { queued, deduplicated, accepted };
  }

  /** 失败重试耗尽：释放去重占位（补跑可重新入队）。 */
  releaseDedupe(input: EvidenceStartInput): void {
    this.seenHashes.delete(inputCollectionHash(input.units));
  }

  /** 与队首同显式项目的一组（严禁同批混项目），每作业 ≤INPUTS_PER_JOB 份；取件即移出。 */
  takeJob(): { jobId: string; inputs: readonly QueueItem[] } | null {
    while (this.items.length > 0) {
      const first = this.items[0]!;
      const chosen = this.items
        .filter((item) => item.projectKey === first.projectKey)
        .slice(0, INPUTS_PER_JOB);
      if (chosen.length === 0) return null;
      for (const item of chosen) {
        const index = this.items.indexOf(item);
        if (index >= 0) this.items.splice(index, 1);
      }
      const evidenceJobId = crypto.randomUUID();
      return { jobId: `ejob_${evidenceJobId}`, inputs: chosen };
    }
    return null;
  }

  /** 失败重试：回队尾（有限次数，由调用方控制 attempts）。 */
  push(item: QueueItem): void {
    this.items.push(item);
  }

  /** 整批退回队首（未配模型等场景：输入保留待处理）。 */
  unshiftAll(inputs: readonly QueueItem[]): void {
    for (let i = inputs.length - 1; i >= 0; i -= 1) this.items.unshift(inputs[i]!);
  }
}
