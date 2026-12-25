import { CheesesError, type ScanLibraryResponse } from "@cheeses/shared";
import type { CommandService } from "../../core/command.js";
import { realignStoredEvidencePaths } from "../../core/concept-evidence-paths.js";
import { loadSourcesFile } from "../../core/loader-truth.js";
import type { ReadModelStore } from "../../core/read-model.js";
import {
  createVisibleDocShortNamePredicate,
  isHiddenWikilinkPending,
} from "../../core/visible-doc-link-filter.js";
import type { DiscovererPort } from "../discovery/index.js";
import { resolveMissingAndMovedDocuments, scanEligibleDocumentEntries } from "./scan-entries.js";
import { buildScanLibrarySummary, formatSkippedSummaryMessage } from "./scan-summary.js";
import { refreshDiscoveryForAllActiveDocuments, walkEligibleSourceFiles } from "./scanner.js";

/**
 * Full library scan kernel (`POST /api/library/scan` + watcher/boot/blacklist 自动同步内核):
 * 1) Reloads all truth files & concepts (including `invalid`), cascade-cleaning dangling relations via Command
 * 2) Evicts missing documents from `ontology/sources.yaml` via Command (ADR-039)
 * 3) Scans all non-product & non-blacklisted `.md` files, skipping non-md & >10MB; handles same-hash moves
 * 4) Refreshes AST wikilink discovery for all active documents
 */
export async function scanLibraryCore(
  libraryRealDir: string,
  store: ReadModelStore,
  command: CommandService,
  discoverer: DiscovererPort,
): Promise<ScanLibraryResponse> {
  return command.runExclusive(async (ctx) => {
    const previousDocHashes = new Map<string, string>();
    for (const [id, runtimeDoc] of store.documentsById) {
      previousDocHashes.set(id, runtimeDoc.document.content_hash);
    }

    const prevConceptShas = new Map<string, string>();
    for (const [id, rec] of store.conceptsById) {
      prevConceptShas.set(id, rec.file_sha256);
    }

    const rebuildResult = await store.rebuildFromDisk({
      cleanDanglingRelations: (danglingIds) => ctx.cleanDanglingRelations(danglingIds),
    });
    if (rebuildResult.load_error) {
      throw new CheesesError(422, "VALIDATION_ERROR", rebuildResult.load_error);
    }

    if (
      hasExternalConceptChanges(store, prevConceptShas, rebuildResult.auto_removed_concepts.length)
    ) {
      ctx.recordExternalConceptSync(rebuildResult.auto_removed_concepts.length);
    }

    const ignorePaths = store.getOntology().ignore_paths;
    const { eligibleRelPaths, blacklistedRelPaths, skipped } = walkEligibleSourceFiles(
      libraryRealDir,
      ignorePaths,
    );
    const scanNow = new Date().toISOString();
    const sourcesLoaded = loadSourcesFile(libraryRealDir);
    const priorEntriesById = new Map(
      sourcesLoaded.file.documents.map((entry) => [entry.id, entry] as const),
    );

    const moved = resolveMissingAndMovedDocuments({
      libraryRealDir,
      store,
      sourcesDocuments: sourcesLoaded.file.documents,
      eligibleRelPaths,
      blacklistedRelPaths,
      previousDocHashes,
      initialMissingIds: rebuildResult.missing_document_ids,
      scanNow,
    });
    const scanned = scanEligibleDocumentEntries({
      libraryRealDir,
      store,
      eligibleRelPaths,
      handledRelPaths: moved.handledRelPaths,
      priorEntriesById,
      scanNow,
    });

    // Single atomic write of ontology/sources.yaml for the entire scan
    const { removedPaths: autoRemovedDocs } = await ctx.syncSourcesBatch({
      upserts: [...moved.batchUpserts, ...scanned.batchUpserts],
      removeIds: moved.remainingMissingIds,
    });
    // 文档移动 / 改名后同步证据路径快照（#76）：证据以 document_id 关联，路径随现位置保鲜
    await realignStoredEvidencePaths(store, command);

    refreshDiscoveryForAllActiveDocuments(libraryRealDir, store, discoverer);
    pruneOrphanedPendingConcepts(store);
    store.setLastScannedAt(scanNow);

    const skippedLog = formatSkippedSummaryMessage(skipped);
    if (skippedLog) {
      process.stderr.write(skippedLog);
    }

    const isVisibleDocShortName = createVisibleDocShortNamePredicate(
      store.documentsById,
      ignorePaths,
    );
    const visiblePendingConcepts = [...store.pendingConcepts.values()].filter(
      (pending) => !isHiddenWikilinkPending(pending, isVisibleDocShortName),
    );

    return buildScanLibrarySummary({
      scannedDocs: scanned.scannedRelPathSet.size,
      activeDocuments: store.listDocuments().map((d) => d.document),
      conceptRecords: store.conceptsById.values(),
      pendingConcepts: visiblePendingConcepts,
      ignorePaths,
      resolveDoc: (docId) => store.getDocumentById(docId)?.document,
      autoRemovedDocs,
      autoRemovedConcepts: rebuildResult.auto_removed_concepts,
      autoMovedDocs: moved.autoMovedDocs,
      autoCleanedRelations: rebuildResult.auto_cleaned_relations,
    });
  });
}

function hasExternalConceptChanges(
  store: ReadModelStore,
  prevConceptShas: ReadonlyMap<string, string>,
  autoRemovedCount: number,
): boolean {
  if (autoRemovedCount > 0 || store.conceptsById.size !== prevConceptShas.size) {
    return true;
  }
  for (const [id, rec] of store.conceptsById) {
    if (prevConceptShas.get(id) !== rec.file_sha256) {
      return true;
    }
  }
  return false;
}

function pruneOrphanedPendingConcepts(store: ReadModelStore): void {
  const orphanedPendingKeys: string[] = [];
  for (const pending of store.pendingConcepts.values()) {
    if (
      pending.evidence.length > 0 &&
      pending.evidence.every((ev) => !store.getDocumentById(ev.document_id))
    ) {
      orphanedPendingKeys.push(pending.pending_key);
    }
  }
  if (orphanedPendingKeys.length > 0) {
    store.removePendingsWithCascade(orphanedPendingKeys);
  }
}
