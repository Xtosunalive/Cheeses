/**
 * Pure in-memory projections facade (concept cards list, 3-way grouping & 1-hop graph).
 * Implementations live in `projection-concept-list.ts`, `projection-graph.ts`,
 * `projection-groups.ts`, and `projection-pending-cards.ts`.
 */
export {
  listConceptsProjection,
  listPendingConceptsProjection,
} from "./projection-concept-list.js";
export { graphProjection } from "./projection-graph.js";
