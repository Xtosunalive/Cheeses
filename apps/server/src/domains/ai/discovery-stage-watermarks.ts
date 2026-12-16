import type { LocalSecurityManager } from "../../core/local-security.js";
import type { ReadModelStore, RuntimeDocument } from "../../core/read-model.js";
import type { resolveEffectiveModelConfig } from "./model-config.js";
import {
  classifyDocCompileState,
  computeDiscoveryModelFingerprint,
  computePiiPolicyHash,
} from "./watermark.js";

/**
 * 水位基线解析（M18 / ADR-093）：取「最新终态运行」的 doc_hashes。
 */
function resolveBaselineWatermarks(
  store: Pick<ReadModelStore, "getLatestAiRun" | "getLatestCompletedRun">,
): { readonly doc_hashes: Readonly<Record<string, string>> } | null {
  const latest = store.getLatestAiRun();
  if (latest && latest.status !== "running") {
    return { doc_hashes: latest.doc_hashes };
  }
  const latestCompleted = store.getLatestCompletedRun("discovery");
  return latestCompleted ? { doc_hashes: latestCompleted.doc_hashes } : null;
}

/** 纯函数：按水位指纹过滤待编译文档列表。 */
export function filterDiscoveryCandidates(input: {
  readonly documents: readonly RuntimeDocument[];
  readonly force: boolean;
  readonly processedHashes: Readonly<Record<string, string>>;
  readonly piiPolicyHash: string;
  readonly modelFingerprint: string;
}): RuntimeDocument[] {
  return input.documents.filter(
    (doc) =>
      doc.content_markdown !== undefined &&
      (input.force ||
        classifyDocCompileState(
          doc.document.id,
          doc.document.content_hash,
          input.processedHashes,
          input.piiPolicyHash,
          input.modelFingerprint,
        ) === "pending"),
  );
}

/** 纯函数：构造运行幂等键。 */
export function buildDiscoveryIdempotencyKey(
  scope: string,
  candidates: readonly RuntimeDocument[],
): string {
  return `${scope}:${[...candidates]
    .map((doc) => `${doc.document.id}@${doc.document.content_hash}`)
    .sort()
    .join(",")}`;
}

/** 阶段 2：多态增量水位解析与候选过滤。 */
export function resolveDiscoveryWatermarkStage(input: {
  readonly store: ReadModelStore;
  readonly security: LocalSecurityManager | undefined;
  readonly slot: ReturnType<typeof resolveEffectiveModelConfig>["slot"];
  readonly documents: readonly RuntimeDocument[];
  readonly force: boolean;
}): {
  readonly piiPolicyHash: string;
  readonly modelFingerprint: string;
  readonly processedHashes: Readonly<Record<string, string>>;
  readonly candidates: RuntimeDocument[];
} {
  const piiPolicyHash = input.security ? computePiiPolicyHash(input.security.getPiiConfig()) : "";
  const modelFingerprint = computeDiscoveryModelFingerprint(input.slot);
  const baseline = input.force ? null : resolveBaselineWatermarks(input.store);
  const processedHashes = baseline?.doc_hashes ?? {};
  const candidates = filterDiscoveryCandidates({
    documents: input.documents,
    force: input.force,
    processedHashes,
    piiPolicyHash,
    modelFingerprint,
  });
  return { piiPolicyHash, modelFingerprint, processedHashes, candidates };
}
