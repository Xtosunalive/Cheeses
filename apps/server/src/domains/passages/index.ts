import type { PassageLinksStore } from "../../core/passage-links-store.js";
import type { ReadModelStore } from "../../core/read-model.js";
import { PassageAnchorRelocator } from "./anchor-relocator.js";
import { PassageFollowupsService } from "./followups-service.js";
import { PassageIssuesService, type PiiLineScanner } from "./issues-service.js";
import { PassageLinksService } from "./links-service.js";
import { PassageRetrievalService } from "./retrieval.js";

export {
  PassageAnchorRelocator,
  PassageFollowupsService,
  PassageIssuesService,
  PassageLinksService,
  PassageRetrievalService,
};

export function createPassagesStack(
  store: ReadModelStore,
  linksStore: PassageLinksStore,
  getLibraryId: () => string,
  scanPiiLines: PiiLineScanner,
) {
  return {
    passageRetrieval: new PassageRetrievalService(store, getLibraryId),
    passageFollowups: new PassageFollowupsService(store, linksStore),
    passageLinks: new PassageLinksService(store, linksStore),
    passageAnchorRelocator: new PassageAnchorRelocator(store, linksStore),
    passageIssues: new PassageIssuesService(store, linksStore, scanPiiLines),
  };
}
