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
