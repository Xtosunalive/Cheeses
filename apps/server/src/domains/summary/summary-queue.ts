import crypto from "node:crypto";
import {
  type AiModelSlot,
  CheesesError,
  type SummaryJobState,
  type SummaryQueueStatus,
  type TriggerSummaryQueueResponse,
} from "@cheeses/shared";
import { isDocumentVisibleToActor } from "../../core/document-visibility.js";
import { loadCurrentSource } from "../../core/loader-current-source.js";
import type { LocalSecurityManager } from "../../core/local-security.js";
import { logger } from "../../core/logger.js";
import type { ReadModelStore } from "../../core/read-model.js";
import type { PassageIndexRow } from "../../core/sqlite-passage-ops.js";
import type { VectorsSummaryOps } from "../../core/vectors-summary-ops.js";
import {
  type AiService,
  callChatCompletion,
  computePiiPolicyHash,
  fenceUntrustedDocument,
} from "../ai/index.js";
import type { SummaryConsentService } from "./summary-consent.js";
import {
  SUMMARY_PROMPT_VERSION,
  buildSummaryPromptMessages,
  parseAndValidateSummaryOutput,
  verifyLineRangeGroundTruth,
} from "./summary-pure.js";

export type SummaryChatCompletionFn = typeof callChatCompletion;
type SummaryPiiGuardPort = Pick<AiService["piiGuard"], "guard" | "guardIgnoringLoopback">;

export interface SummaryQueueDeps {
  readonly summaryOps: VectorsSummaryOps;
  readonly store: ReadModelStore;
  readonly localSecurity: LocalSecurityManager;
  readonly consentService: SummaryConsentService;
  readonly piiGuard: SummaryPiiGuardPort;
  readonly libraryRealDir: string;
  readonly chatCompletion?: SummaryChatCompletionFn;
}

type Cand = { readonly row: PassageIndexRow; readonly contentHash: string };
type RunCtx = {
  jobId: string;
  slot: AiModelSlot;
  apiKey: string;
  gen: number;
  epoch: number;
  pii: string;
};
type StepRes = { readonly abort?: string; readonly error?: string } | null;
const STATES = new Set(["running", "interrupted", "completed", "failed"]);
const rej = (
  reason: string,
  state: SummaryJobState = "idle",
  job_id: string | null = null,
): TriggerSummaryQueueResponse => ({ accepted: false, job_id, state, reason });

function readExcerpt(deps: SummaryQueueDeps, r: PassageIndexRow, expectedHash: string) {
  const doc = deps.store.getDocumentById(r.document_id);
  if (!doc || !deps.consentService.isDocumentAuthorized(doc).allowed) return null;
  try {
    const src = loadCurrentSource(deps.libraryRealDir, doc.document.relative_path);
    if (src.hash !== expectedHash) return null;
    const truth = verifyLineRangeGroundTruth(src.raw, r.start_line, r.end_line);
    if (!truth.ok) return null;
    src.assertUnchanged();
    return { relativePath: doc.document.relative_path, excerpt: truth.excerpt };
  } catch {
    return null;
  }
}

export class SummaryQueueService {
  private _disposed = false;
  private _inFlight: Promise<void> | null = null;
  private _activeJobId: string | null = null;
  private _pauseRequested = false;
  private _currentRelativePath: string | null = null;
  private readonly _generatingIds = new Set<string>();

  constructor(private readonly deps: SummaryQueueDeps) {}

  reconcileOnBoot(): number {
    return this.isDisposed() ? 0 : this.deps.summaryOps.markRunningJobsInterruptedOnBoot();
  }
  dispose(): void {
    this._disposed = true;
    this._generatingIds.clear();
    if (this._activeJobId && !this.deps.summaryOps.isClosed()) {
      this.deps.summaryOps.finishJob(this._activeJobId, "interrupted", "runtime_disposed");
    }
    this._activeJobId = null;
  }
  isDisposed(): boolean {
    return this._disposed || this.deps.summaryOps.isClosed();
  }
  isPassageGenerating(passageId: string): boolean {
    return this._generatingIds.has(passageId);
  }
  async waitForIdle(): Promise<void> {
    if (this._inFlight) await this._inFlight;
  }
  invalidateForDocuments(documentIds: readonly string[]): number {
    return this.isDisposed() ? 0 : this.deps.summaryOps.deleteByDocumentIds(documentIds);
  }
  clearAllSummaries(): void {
    if (!this.deps.summaryOps.isClosed()) this.deps.summaryOps.deleteAllSummaries();
  }
  private collectActiveDocIds(): Set<string> {
    const ignore = this.deps.store.getOntology().ignore_paths;
    const docs = new Set<string>();
    for (const [id, doc] of this.deps.store.documentsById) {
      if (isDocumentVisibleToActor(doc, undefined, ignore)) docs.add(id);
    }
    return docs;
  }

  private collectActivePassageIds(activeDocIds?: ReadonlySet<string>): Set<string> {
    const active = new Set<string>();
    if (!this.deps.store.passages) return active;
    const docs = activeDocIds ?? this.collectActiveDocIds();
    for (const r of this.deps.store.passages.iterateAll()) {
      if (docs.has(r.document_id)) active.add(r.passage_id);
    }
    return active;
  }

  private pruneOrphansForTrigger(target: ReadonlySet<string> | null): void {
    if (!target) return void this.pruneToActiveDocuments();
    if (!this.deps.store.passages) return;
    const ignore = this.deps.store.getOntology().ignore_paths;
    const activeByDoc = new Map<string, Set<string>>();
    for (const docId of target) {
      const doc = this.deps.store.getDocumentById(docId);
      if (isDocumentVisibleToActor(doc, undefined, ignore)) activeByDoc.set(docId, new Set());
      else this.deps.summaryOps.deleteByDocumentIds([docId]);
    }
    if (activeByDoc.size === 0) return;
    for (const r of this.deps.store.passages.iterateAll()) {
      activeByDoc.get(r.document_id)?.add(r.passage_id);
    }
    for (const [docId, activePids] of activeByDoc) {
      this.deps.summaryOps.pruneOrphanSummariesForDocument(docId, activePids);
    }
  }

  pruneToActiveDocuments(): number {
    if (this.isDisposed()) return 0;
    const activeDocs = this.collectActiveDocIds();
    let pruned = this.deps.summaryOps.pruneAbsentDocuments(activeDocs);
    if (this.deps.store.passages) {
      pruned += this.deps.summaryOps.pruneOrphanSummaries(this.collectActivePassageIds(activeDocs));
    }
    return pruned;
  }

  getStatus(): SummaryQueueStatus {
    const view = this.deps.consentService.getView();
    const ops = this.deps.summaryOps;
    const closed = ops.isClosed();
    const job = closed ? null : ops.getLatestJob();
    const modelId = view.active_model ?? "";
    const activePassageIds = !closed ? this.collectActivePassageIds() : undefined;
    const failedDb =
      modelId && !closed
        ? ops.countFailedSummaries(modelId, SUMMARY_PROMPT_VERSION, { activePassageIds })
        : 0;
    const state = (
      this._inFlight ? "running" : job && STATES.has(job.status) ? job.status : "idle"
    ) as SummaryJobState;
    return {
      enabled: view.enabled,
      state,
      active_job_id: this._inFlight ? this._activeJobId : null,
      total_count: job?.total_count ?? 0,
      processed_count: job?.processed_count ?? 0,
      failed_count: this._inFlight ? (job?.failed_count ?? 0) : failedDb,
      interrupted_count: closed ? 0 : ops.countInterruptedJobs(),
      last_error: job?.last_error ?? null,
      can_resume: view.enabled && !this._inFlight && state === "interrupted",
      can_retry: view.enabled && !this._inFlight && failedDb > 0,
      updated_at: job?.updated_at ?? null,
      current_relative_path: this._inFlight ? this._currentRelativePath : null,
    };
  }

  pauseRun(): TriggerSummaryQueueResponse {
    if (this.isDisposed()) return rej("runtime_disposed");
    if (!this._inFlight || !this._activeJobId) return rej("not_running", this.getStatus().state);
    this._pauseRequested = true;
    return { accepted: true, job_id: this._activeJobId, state: "interrupted", reason: null };
  }

  triggerRun(opts?: {
    readonly documentIds?: readonly string[];
    readonly triggerKind?: "scan" | "manual" | "resume" | "retry";
    readonly forceRetryFailed?: boolean;
  }): TriggerSummaryQueueResponse {
    if (this.isDisposed()) return rej("runtime_disposed");
    if (this._inFlight) return rej("already_running", "running", this._activeJobId);
    if (
      opts?.triggerKind === "scan" &&
      this.deps.summaryOps.getLatestJob()?.status === "interrupted"
    ) {
      return rej("interrupted_requires_manual_resume", "interrupted");
    }
    const consent = this.deps.consentService.getActiveConsent();
    const { slot, apiKey } = this.deps.consentService.resolveModel();
    if (!consent || !slot.enabled) return rej("consent_disabled_or_model_unconfigured");

    const pii = computePiiPolicyHash(this.deps.localSecurity.getPiiConfig());
    const retry = opts?.forceRetryFailed === true || opts?.triggerKind === "retry";
    const target = opts?.documentIds ? new Set(opts.documentIds) : null;
    this.pruneOrphansForTrigger(target);
    const candidates: Cand[] = [];
    for (const r of this.deps.store.passages?.iterateAll() ?? []) {
      if (target && !target.has(r.document_id)) continue;
      const doc = this.deps.store.getDocumentById(r.document_id);
      if (!doc || !this.deps.consentService.isDocumentAuthorized(doc).allowed) continue;
      const contentHash = doc.document.content_hash ?? doc.document.acknowledged_hash;
      const ex = this.deps.summaryOps.getSummary(r.passage_id, slot.model, SUMMARY_PROMPT_VERSION);
      const same =
        ex?.content_hash === contentHash &&
        ex.passage_hash === r.passage_hash &&
        ex.start_line === r.start_line &&
        ex.end_line === r.end_line &&
        ex.pii_policy_hash === pii;
      const skip =
        same &&
        (ex.status === "ready" ||
          (ex.status === "failed" && (!retry || ex.error_message === "pii_blocked")));
      if (skip) continue;
      candidates.push({ row: r, contentHash });
    }
    if (candidates.length === 0) return rej("no_candidates", this.getStatus().state);
    const jobId = crypto.randomUUID();
    const ok = this.deps.summaryOps.createJob({
      jobId,
      triggerKind: opts?.triggerKind ?? "manual",
      modelId: slot.model,
      promptVer: SUMMARY_PROMPT_VERSION,
      totalCount: candidates.length,
    });
    if (!ok) return rej("job_create_failed");

    this._activeJobId = jobId;
    this._pauseRequested = false;
    for (const c of candidates) this._generatingIds.add(c.row.passage_id);
    this._inFlight = this.runJob(
      { jobId, slot, apiKey, gen: consent.generation, epoch: consent.epoch, pii },
      candidates,
    ).catch(() => {});
    return { accepted: true, job_id: jobId, state: "running", reason: null };
  }

  private abortReason(ctx: RunCtx): string | null {
    if (this.isDisposed()) return "runtime_disposed";
    if (this._pauseRequested) return "user_paused";
    const c = this.deps.consentService.getActiveConsent();
    if (!c || c.generation !== ctx.gen || c.epoch !== ctx.epoch)
      return "consent_revoked_or_changed";
    const { slot } = this.deps.consentService.resolveModel();
    return slot.enabled && slot.model === ctx.slot.model && slot.base_url === ctx.slot.base_url
      ? null
      : "model_changed";
  }

  private async runJob(ctx: RunCtx, candidates: readonly Cand[]): Promise<void> {
    let [processedCount, failedCount, lastError]: [number, number, string | null] = [0, 0, null];
    const ops = this.deps.summaryOps;
    const finish = (s: "completed" | "failed" | "interrupted", e: string | null) =>
      !ops.isClosed() && ops.finishJob(ctx.jobId, s, e);
    try {
      await Promise.resolve();
      for (const c of candidates) {
        this._currentRelativePath =
          this.deps.store.getDocumentById(c.row.document_id)?.document.relative_path ?? null;
        const abort = this.abortReason(ctx);
        const res = abort !== null ? { abort } : await this.processCandidate(ctx, c);
        if (res?.abort) return void finish("interrupted", res.abort);
        processedCount += 1;
        if (res?.error) [failedCount, lastError] = [failedCount + 1, res.error];
        this._generatingIds.delete(c.row.passage_id);
        ops.updateJobProgress(ctx.jobId, { processedCount, failedCount, lastError });
      }
      if (!this.isDisposed())
        finish(failedCount > 0 ? "failed" : "completed", failedCount > 0 ? lastError : null);
    } catch (err) {
      logger.warn(
        { err: err instanceof Error ? err.message : String(err), jobId: ctx.jobId },
        "Summary background job failed unexpectedly",
      );
      try {
        finish("failed", err instanceof Error ? err.message.slice(0, 120) : "summary_job_error");
      } catch {
        /* db may be full/closed */
      }
    } finally {
      for (const c of candidates) this._generatingIds.delete(c.row.passage_id);
      if (this._activeJobId === ctx.jobId) this._activeJobId = null;
      this._pauseRequested = false;
      this._currentRelativePath = null;
      this._inFlight = null;
    }
  }

  private async processCandidate(ctx: RunCtx, c: Cand): Promise<StepRes> {
    const { row, contentHash } = c;
    const verified = readExcerpt(this.deps, row, contentHash);
    if (!verified) return this.put(ctx, c, "source_mismatch");
    let stage: "pii" | "llm" = "pii";
    try {
      const combined = `文档路径：${verified.relativePath}\n标题链：${row.heading_path.join(" / ") || "无"}\n正文：\n${verified.excerpt}`;
      const d = this.deps.piiGuard.guard(combined, ctx.slot.base_url);
      if (d.action === "skip") return this.put(ctx, c, "pii_blocked");
      const fencedRedactedContent = fenceUntrustedDocument({
        content: d.text,
        document_label: "待摘要原段",
        start_line: row.start_line,
      }).fenced_text;
      stage = "llm";
      const res = await (this.deps.chatCompletion ?? callChatCompletion)({
        slot: ctx.slot,
        apiKey: ctx.apiKey,
        responseFormat: { type: "json_object" },
        quietErrors: true,
        messages: buildSummaryPromptMessages({
          startLine: row.start_line,
          endLine: row.end_line,
          fencedRedactedContent,
        }),
      });
      const abort = this.abortReason(ctx);
      if (abort !== null) return { abort };
      const parsed = parseAndValidateSummaryOutput(res.content);
      if (!parsed.ok) return this.put(ctx, c, `invalid_summary_output:${parsed.reason}`);
      if (!readExcerpt(this.deps, row, contentHash)) return this.put(ctx, c, "source_mismatch");
      return this.put(ctx, c, null, parsed.l0, parsed.l1Facts);
    } catch (err) {
      if (stage === "pii") return this.put(ctx, c, "pii_guard_failed");
      const abort = this.abortReason(ctx);
      if (abort !== null) return { abort };
      const msg =
        err instanceof CheesesError ? `${err.code} (${err.status})` : "summary_generation_failed";
      return this.put(ctx, c, msg);
    }
  }

  private put(
    ctx: RunCtx,
    c: Cand,
    err: string | null,
    l0Text = "",
    l1Facts: readonly string[] = [],
  ): StepRes {
    const doc = this.deps.store.getDocumentById(c.row.document_id);
    if (!this.isDisposed() && doc && this.deps.consentService.isDocumentAuthorized(doc).allowed) {
      this.deps.summaryOps.upsertSummary({
        passageId: c.row.passage_id,
        documentId: c.row.document_id,
        contentHash: c.contentHash,
        passageHash: c.row.passage_hash,
        startLine: c.row.start_line,
        endLine: c.row.end_line,
        modelId: ctx.slot.model,
        promptVer: SUMMARY_PROMPT_VERSION,
        piiPolicyHash: ctx.pii,
        l0Text,
        l1Facts,
        status: err === null ? "ready" : "failed",
        errorMessage: err,
      });
    }
    return err === null ? null : { error: err };
  }
}
