import type { ContextLayerCitation, IgnorePathEntry } from "@cheeses/shared";
import { isBlacklistedRelPath } from "../../core/ignore-paths.js";
import { loadCurrentSource } from "../../core/loader-current-source.js";
import type { ReadModelStore, RuntimeDocument } from "../../core/read-model.js";
import type { VectorsSummaryOps } from "../../core/vectors-summary-ops.js";
import { verifyLineRangeGroundTruth } from "./summary-pure.js";

export interface VerifiedPassageSource {
  readonly contentHash: string;
  readonly lineHash: string;
  readonly excerpt: string;
}

export type ResolvedPassageContext =
  | { readonly status: "no_match" }
  | {
      readonly status: "ok";
      readonly citation: ContextLayerCitation;
      readonly source: VerifiedPassageSource;
      readonly ignorePaths: readonly IgnorePathEntry[];
    };

export function deletePassageSummaryCache(
  summaryOps: VectorsSummaryOps | null,
  passageId: string,
  readOnly = false,
): void {
  if (readOnly || !summaryOps || summaryOps.isClosed()) return;
  summaryOps.deleteByPassageIds([passageId]);
}

function loadAndVerifyPassageSource(
  libraryRealDir: string,
  relativePath: string,
  startLine: number,
  endLine: number,
  expectedContentHash: string,
): VerifiedPassageSource | null {
  try {
    const current = loadCurrentSource(libraryRealDir, relativePath);
    if (current.hash !== expectedContentHash) return null;
    const truth = verifyLineRangeGroundTruth(current.raw, startLine, endLine);
    if (!truth.ok) return null;
    current.assertUnchanged();
    return { contentHash: current.hash, lineHash: truth.lineHash, excerpt: truth.excerpt };
  } catch {
    return null;
  }
}

/**
 * 核对原段存在性、文档挂载/排除边界、读权限及磁盘原文真身（含失效残余缓存清理）。
 */
export function resolveVerifiedPassageContext(params: {
  readonly passageId: string;
  readonly store: ReadModelStore;
  readonly summaryOps: VectorsSummaryOps | null;
  readonly libraryRealDir: string;
  readonly readOnly?: boolean;
  readonly isVisible: (doc: RuntimeDocument, ignorePaths: readonly IgnorePathEntry[]) => boolean;
}): ResolvedPassageContext {
  const { passageId, store, summaryOps, libraryRealDir, readOnly = false, isVisible } = params;
  const passage = store.passages?.getById(passageId) ?? null;
  if (!passage) return { status: "no_match" };

  const runtimeDoc = store.getDocumentById(passage.document_id);
  if (!runtimeDoc) {
    deletePassageSummaryCache(summaryOps, passageId, readOnly);
    return { status: "no_match" };
  }

  const ignorePaths = store.getOntology().ignore_paths;
  const isExcluded =
    runtimeDoc.document.mount_status !== "mounted" ||
    runtimeDoc.document.excluded_by_blacklist ||
    isBlacklistedRelPath(runtimeDoc.document.relative_path, ignorePaths);
  if (isExcluded || !isVisible(runtimeDoc, ignorePaths)) {
    if (isExcluded) deletePassageSummaryCache(summaryOps, passageId, readOnly);
    return { status: "no_match" };
  }

  const expectedHash = runtimeDoc.document.content_hash ?? runtimeDoc.document.acknowledged_hash;
  const source = loadAndVerifyPassageSource(
    libraryRealDir,
    runtimeDoc.document.relative_path,
    passage.start_line,
    passage.end_line,
    expectedHash,
  );
  if (!source) {
    deletePassageSummaryCache(summaryOps, passageId, readOnly);
    return { status: "no_match" };
  }

  return {
    status: "ok",
    citation: {
      document_id: runtimeDoc.document.id,
      relative_path: runtimeDoc.document.relative_path,
      start_line: passage.start_line,
      end_line: passage.end_line,
      passage_hash: passage.passage_hash,
    },
    source,
    ignorePaths,
  };
}
