import type { AuthContext, ContextLayerDetailLevel, ContextLayerSummary } from "@cheeses/shared";
import { isDocumentVisibleToActor } from "../../core/document-visibility.js";
import { isBlacklistedRelPath } from "../../core/ignore-paths.js";
import type { LocalSecurityManager } from "../../core/local-security.js";
import type { ReadModelStore } from "../../core/read-model.js";
import type { VectorsSummaryOps } from "../../core/vectors-summary-ops.js";
import {
  type PiiGuard,
  type callChatCompletion,
  resolveEffectiveModelConfig,
} from "../ai/index.js";
import { resolveVerifiedPassageContext } from "./summary-ground-truth.js";
import {
  buildSummaryInFlightKey,
  isChatSlotReadyForOnDemand,
  summaryPolicyHash,
} from "./summary-ondemand-pure.js";
import { runOnDemandGeneration } from "./summary-ondemand-runner.js";
import {
  buildOnDemandStatusPayload,
  findFreshCachedSummaryPayload,
  verifyAndProjectAfterFlight,
} from "./summary-ondemand-verify.js";
import { SUMMARY_PROMPT_VERSION, buildEmptyContextLayerSummary } from "./summary-pure.js";

export interface SummaryOnDemandDeps {
  readonly summaryOps: VectorsSummaryOps | null;
  readonly store: ReadModelStore;
  readonly localSecurity: LocalSecurityManager;
  readonly piiGuard: PiiGuard;
  readonly libraryRealDir: string;
  readonly libraryId: string;
  readonly chatCompletion?: typeof callChatCompletion;
}

/**
 * 原段 L0/L1/L2 按需即时 AI 摘要服务（v3.10 W3 / ADR-132）：
 * - 强鉴权 + 原文真身核对 + 孤儿行清理；
 * - 哈希缓存命中 0 LLM 调用；同段并发单飞去重 + 返回前按调用方实时重验；
 * - 严禁写入 collab.sqlite、本体真身、TALOS 或 hash_audit_entries。
 */
export class SummaryOnDemandService {
  private disposed = false;
  private readonly inFlight = new Map<string, Promise<ContextLayerSummary>>();

  constructor(private readonly deps: SummaryOnDemandDeps) {}

  dispose(): void {
    this.disposed = true;
    this.inFlight.clear();
  }

  private isWritable(): boolean {
    return !this.disposed && Boolean(this.deps.summaryOps) && !this.deps.summaryOps!.isClosed();
  }

  /** 按全库活跃原段集合清理孤儿摘要（含整篇文档删除与被拉黑文档的残留行）。 */
  pruneOrphanSummaries(): number {
    if (!this.isWritable()) return 0;
    const ignorePaths = this.deps.store.getOntology().ignore_paths;
    const activePassageIds = new Set<string>();
    for (const runtimeDoc of this.deps.store.listDocuments()) {
      const doc = runtimeDoc.document;
      if (
        doc.mount_status !== "mounted" ||
        doc.excluded_by_blacklist ||
        isBlacklistedRelPath(doc.relative_path, ignorePaths)
      ) {
        continue;
      }
      const rows =
        this.deps.store.passages?.listByDocumentRange(doc.id, 1, Number.MAX_SAFE_INTEGER) ?? [];
      for (const row of rows) {
        activePassageIds.add(row.passage_id);
      }
    }
    return this.deps.summaryOps!.pruneOrphanSummaries(activePassageIds);
  }

  async generatePassageSummary(
    passageId: string,
    auth: AuthContext,
    options?: { readonly detailLevel?: ContextLayerDetailLevel; readonly force?: boolean },
  ): Promise<ContextLayerSummary> {
    const detailLevel = options?.detailLevel ?? "l1";
    const force = options?.force ?? false;
    if (this.disposed) {
      return buildEmptyContextLayerSummary(passageId, "no_match", detailLevel);
    }
    return this.generateForPassage(passageId, passageId, auth, detailLevel, force);
  }

  async generateDocumentSummaryAtLine(
    documentId: string,
    lineNo: number,
    auth: AuthContext,
    options?: { readonly force?: boolean },
  ): Promise<ContextLayerSummary> {
    const force = options?.force ?? false;
    if (this.disposed || !Number.isInteger(lineNo) || lineNo < 1) {
      return buildEmptyContextLayerSummary("", "no_match", "l0");
    }
    const passage = this.deps.store.passages?.listByDocumentRange(documentId, lineNo, lineNo)[0];
    if (!passage) {
      return buildEmptyContextLayerSummary("", "no_match", "l0");
    }
    return this.generateForPassage(passage.passage_id, "", auth, "l0", force);
  }

  private async generateForPassage(
    passageId: string,
    noMatchPassageId: string,
    auth: AuthContext,
    detailLevel: ContextLayerDetailLevel,
    force: boolean,
  ): Promise<ContextLayerSummary> {
    const verified = resolveVerifiedPassageContext({
      passageId,
      store: this.deps.store,
      summaryOps: this.deps.summaryOps,
      libraryRealDir: this.deps.libraryRealDir,
      readOnly: !this.isWritable(),
      isVisible: (doc, ignorePaths) => isDocumentVisibleToActor(doc, auth, ignorePaths),
    });
    if (verified.status !== "ok") {
      return buildEmptyContextLayerSummary(noMatchPassageId, "no_match", detailLevel);
    }
    const { citation, source } = verified;

    if (this.isWritable()) {
      const activeRows =
        this.deps.store.passages?.listByDocumentRange(
          citation.document_id,
          1,
          Number.MAX_SAFE_INTEGER,
        ) ?? [];
      this.deps.summaryOps!.pruneOrphanSummariesForDocument(
        citation.document_id,
        new Set(activeRows.map((row) => row.passage_id)),
      );
    }

    const { slot, apiKey } = resolveEffectiveModelConfig(
      "chat",
      this.deps.localSecurity.getAiModelsConfig(),
    );
    const promptVer = SUMMARY_PROMPT_VERSION;
    if (!isChatSlotReadyForOnDemand(slot)) {
      return buildOnDemandStatusPayload({
        passageId,
        citation,
        source,
        status: "unauthorized",
        modelId: slot.model || null,
        promptVer,
        detailLevel,
      });
    }

    const piiPolicyHash = summaryPolicyHash(this.deps.localSecurity.getPiiConfig(), slot.base_url);
    if (!force) {
      const cached = findFreshCachedSummaryPayload({
        summaryOps: this.deps.summaryOps,
        isWritable: this.isWritable(),
        passageId,
        citation,
        source,
        modelId: slot.model,
        promptVer,
        piiPolicyHash,
        detailLevel,
      });
      if (cached) return cached;
    }

    const flightKey = buildSummaryInFlightKey({
      libraryId: this.deps.libraryId,
      passageId,
      contentHash: source.contentHash,
      modelId: slot.model,
      promptVer,
      piiPolicyHash,
    });
    let promise = this.inFlight.get(flightKey);
    if (!promise) {
      promise = runOnDemandGeneration({
        flightKey,
        passageId,
        citation,
        source,
        slot,
        apiKey,
        promptVer,
        piiPolicyHash,
        piiGuard: this.deps.piiGuard,
        libraryRealDir: this.deps.libraryRealDir,
        chatCompletion: this.deps.chatCompletion,
        store: {
          summaryOps: this.deps.summaryOps,
          store: this.deps.store,
          localSecurity: this.deps.localSecurity,
          isWritable: () => this.isWritable(),
        },
      }).finally(() => {
        if (this.inFlight.get(flightKey) === promise) this.inFlight.delete(flightKey);
      });
      this.inFlight.set(flightKey, promise);
    }
    const result = await promise;
    return verifyAndProjectAfterFlight({
      disposed: this.disposed,
      isWritable: this.isWritable(),
      store: this.deps.store,
      summaryOps: this.deps.summaryOps,
      localSecurity: this.deps.localSecurity,
      libraryRealDir: this.deps.libraryRealDir,
      passageId,
      noMatchPassageId,
      auth,
      detailLevel,
      initialCitation: citation,
      initialContentHash: source.contentHash,
      initialModelId: slot.model,
      promptVer,
      initialPiiPolicyHash: piiPolicyHash,
      result,
    });
  }
}
