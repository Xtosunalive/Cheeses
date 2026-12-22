import crypto from "node:crypto";
import { type AiRunStatus, CheesesError } from "@cheeses/shared";
import type { EvidenceGroupStore } from "../../core/collab-evidence-group-ops.js";
import type { ReadModelStore } from "../../core/read-model.js";
import { computeDiscoveryModelFingerprint } from "../ai/index.js";
import type { EvidenceJobInputResult } from "./evidence-analyze.js";
import type { EvidenceAnalysisDeps } from "./evidence-analyze.js";
import { analyzeEvidenceInput, toEvidenceJobInputResult } from "./evidence-analyze.js";
import type { EvidenceLlmSlot } from "./evidence-group-llm.js";
import { computeEvidenceGroupPromptVer } from "./evidence-group-llm.js";
import type { QueueItem } from "./evidence-job-queue.js";
import type { EvidenceOrganizeRunnerDeps } from "./evidence-job-runner.js";
import type { EvidenceStartInput } from "./evidence-recall.js";
import { assertMembersLiveForSend } from "./evidence-scope-check.js";

/**
 * v3.7 W3 单作业执行（自 `evidence-job-runner.ts` 拆出以守单文件红线）：
 * - ai_runs 登记（task_type="discovery"，doc_hashes **透传当前基线** → 旧概念水位零
 *   影响；evidence 完成另存 evidence_watermarks，旧模型缓存不可冒充完成）；
 * - 逐输入独立送模：三级重查（发送前含每次重试 / 落库前）由编排层以**容量削位后的
 *   实际发送集合**注入；失败交由调用方计数并回队（有限次数，耗尽释放去重占位）；
 * - 终态：任一输入未完成（失败/未许可/未配模型）→ failed，否则 completed；
 *   **已完成跳过不算失败**（fix4 `repeat`）；失败原因取固定机器码/固定文案脱敏拼接
 *   （不含原文与模型输出），回执可读（UI-R24-05）；
 * - 执行异常收敛终态（绝不悬挂 running），失败输入原样返回待调用方回队。
 */

export interface JobExecutionDeps {
  readonly store: ReadModelStore;
  readonly groupStore: EvidenceGroupStore;
  readonly now?: () => string;
  readonly buildAnalysisDeps: EvidenceOrganizeRunnerDeps["buildAnalysisDeps"];
  readonly consentDeps: EvidenceOrganizeRunnerDeps["consentDeps"];
  readonly verifyMemberSource?: EvidenceOrganizeRunnerDeps["verifyMemberSource"];
  /** fix6：整篇 skip_document 门（发送/落库前逐成员重查真实全文）。 */
  readonly piiWholeDocSkip?: EvidenceOrganizeRunnerDeps["piiWholeDocSkip"];
}

export interface JobExecutionResult {
  readonly failedCount: number;
  readonly inputResults: readonly EvidenceJobInputResult[];
  /** 本轮失败（待调用方按有限次数回队）的原始任务。 */
  readonly failedItems: readonly QueueItem[];
}

/** 执行一个作业的全部输入并回写 ai_runs 终态；返回失败份数与失败任务。 */
export async function executeJob(
  deps: JobExecutionDeps,
  jobId: string,
  jobItems: readonly QueueItem[],
  slot: EvidenceLlmSlot,
  apiKey: string,
): Promise<JobExecutionResult> {
  const now = deps.now?.() ?? new Date().toISOString();
  const runId = crypto.randomUUID();
  // 复用 ai_runs：doc_hashes 原样透传当前基线（旧概念水位零影响）。
  const baseline = { ...(deps.store.getLatestAiRun()?.doc_hashes ?? {}) };
  deps.store.insertAiRun({
    run_id: runId,
    idempotency_key: `evidence-organize-${jobId}`,
    task_type: "discovery",
    status: "running",
    scope_doc_ids: [...new Set(jobItems.map((item) => item.input.start.documentId))],
    doc_hashes: baseline,
    pii_redacted_count: 0,
    pii_skipped_count: 0,
    filtered_hallucination_count: 0,
    error_message: null,
    job_id: jobId,
    started_at: now,
    finished_at: null,
  });

  const inputResults: EvidenceJobInputResult[] = [];
  const failedItems: QueueItem[] = [];
  const failedReasons: string[] = [];
  let blockedCount = 0;
  const analysisBase = deps.buildAnalysisDeps(slot, apiKey);
  // fix5：**逐输入隔离异常**——单份输入的端点错误不再吞掉同批其余输入（AC-R9-14
  // 续批与有限重试）；错误用固定安全文案（端点错误体可能含原句，模型输出隔离失效
  // 防线：绝不把端点/模型回显文本写入 ai_runs 或日志）。
  for (const item of jobItems) {
    let result: EvidenceJobInputResult;
    try {
      result = await runInput(deps, item, slot, apiKey, analysisBase);
    } catch {
      result = {
        startDocumentId: item.input.start.documentId,
        status: "model_invalid",
        category: "failed",
        reason: "整理作业执行异常",
        groupIds: [],
        rejectionReasons: ["EVIDENCE_JOB_ENDPOINT_ERROR"],
      };
    }
    inputResults.push(result);
    // 未配模型/未许可/失败任一非完成 → 作业终态 failed（拦截批绝不记 completed）；
    // 仅「失败」类回队重试（未许可/未配模型不重试，丢弃旧批）；已完成跳过不算失败。
    if (result.category !== "completed" && result.category !== "no_match") {
      if (result.category === "failed") failedItems.push(item);
      if (result.category === "unauthorized" || result.category === "no_model") blockedCount += 1;
      const detail = result.status === "done" ? "" : result.reason;
      if (detail && !failedReasons.includes(detail)) failedReasons.push(detail);
    }
  }
  const failedCount = failedItems.length + blockedCount;
  finishRun(
    deps,
    runId,
    failedCount > 0 ? "failed" : "completed",
    failedCount > 0 ? `${failedCount} 份输入整理失败：${failedReasons.join("；")}` : null,
    deps.now?.() ?? new Date().toISOString(),
  );
  return { failedCount, inputResults, failedItems };
}

function finishRun(
  deps: JobExecutionDeps,
  runId: string,
  status: AiRunStatus,
  errorMessage: string | null,
  at: string,
): void {
  deps.store.updateAiRunStatus(runId, { status, errorMessage, finishedAt: at });
}

// 单份输入：三级重查由编排层闭包注入（以容量削位后的实际发送集合调用）。
async function runInput(
  deps: JobExecutionDeps,
  item: QueueItem,
  slot: EvidenceLlmSlot,
  apiKey: string,
  analysisBase: EvidenceAnalysisDeps,
): Promise<EvidenceJobInputResult> {
  const recheck = (units: readonly EvidenceStartInput["units"][number][]) =>
    assertMembersLiveForSend({
      consentDeps: deps.consentDeps,
      getDocumentById: (id) => deps.store.getDocumentById(id),
      input: { ...item.input, units },
      generationAtEnqueue: item.generationAtEnqueue,
      invalidationAtEnqueue: item.invalidationAtEnqueue,
      oneShot: item.oneShot,
      oneShotAuthorization: item.oneShotAuthorization,
      verifyMemberSource: deps.verifyMemberSource,
      wholeDocSkip: deps.piiWholeDocSkip,
    });
  const outcome = await analyzeEvidenceInput(item.input, {
    ...analysisBase,
    slot,
    apiKey,
    modelFingerprint: computeDiscoveryModelFingerprint(slot),
    promptVer: computeEvidenceGroupPromptVer(),
    recheckBeforeSend: recheck,
    recheckBeforePersist: (units) => {
      recheck(units);
      deps.groupStore.assertOpen();
    },
  });
  return toEvidenceJobInputResult(outcome, item.input.start.documentId);
}
