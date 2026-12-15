import type { ReadModelStore } from "../../core/read-model.js";
import { PassageIssuesService, type PiiLineScanner } from "./issues-service.js";
import { type PassageLinkTargetLookup, PassageRelatedRecordsService } from "./related-records.js";
import { PassageRetrievalService } from "./retrieval.js";

export { PassageIssuesService, PassageRelatedRecordsService, PassageRetrievalService };

export function createPassagesStack(
  store: ReadModelStore,
  getLibraryId: () => string,
  scanPiiLines: PiiLineScanner,
  resolveReadableTargets?: PassageLinkTargetLookup,
) {
  return {
    passageRetrieval: new PassageRetrievalService(store, getLibraryId),
    passageFollowups: new PassageRelatedRecordsService(store, resolveReadableTargets),
    passageIssues: new PassageIssuesService(store, scanPiiLines),
  };
}
