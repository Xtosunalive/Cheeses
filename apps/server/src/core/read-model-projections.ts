/**
 * Pure in-memory projections facade (concept cards list, 3-way grouping & 1-hop graph).
 * Implementations live in `projection-concept-list.ts`, `projection-graph.ts`,
 * `projection-groups.ts`, `projection-pending-cards.ts`, and `projection-group-summaries.ts`.
 */
export {
  listConceptsProjection,
  listPendingConceptsProjection,
  relationsForConcept,
  resolveConceptEffectiveDomainIds,
} from "./projection-concept-list.js";
export { graphProjection } from "./projection-graph.js";
export { summarizeConceptGroupCounts } from "./projection-group-summaries.js";
