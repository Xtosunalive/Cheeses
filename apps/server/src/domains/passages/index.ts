import type { ReadModelStore } from "../../core/read-model.js";
import { PassageIssuesService, type PiiLineScanner } from "./issues-service.js";
import { slicePassageContent } from "./ranking.js";
import { type PassageLinkTargetLookup, PassageRelatedRecordsService } from "./related-records.js";
import {
  PassageRetrievalService,
  type VectorRecallProvider,
  type VectorRecallResult,
} from "./retrieval.js";

export {
  PassageIssuesService,
  PassageRelatedRecordsService,
  PassageRetrievalService,
  slicePassageContent,
  type VectorRecallProvider,
  type VectorRecallResult,
};
// v3.7 W3 证据召回复用既有原段检索内核（UI-R24-01：短句调用既有原段检索，不另建通道）。
export { recallAndMergePassages } from "./passage-recall.js";
export { parsePassageQuery } from "./query-terms.js";

export function createPassagesStack(
  store: ReadModelStore,
  getLibraryId: () => string,
  scanPiiLines: PiiLineScanner,
  resolveReadableTargets?: PassageLinkTargetLookup,
  vectorProvider?: VectorRecallProvider,
) {
  return {
    passageRetrieval: new PassageRetrievalService(store, getLibraryId, vectorProvider),
    passageFollowups: new PassageRelatedRecordsService(store, resolveReadableTargets),
    passageIssues: new PassageIssuesService(store, scanPiiLines),
  };
}
