import type { ListConceptsQuery, RelationType } from "@cheeses/shared";

export const queryKeys = {
  systemStatus: ["system-status"] as const,
  concepts: (query?: Partial<ListConceptsQuery>) => ["concepts", query ?? {}] as const,
  conceptDetail: (id: string) => ["concept-detail", id] as const,
  conceptWakeup: (id: string) => ["concept-wakeup", id] as const,
  pendingConceptDetail: (pendingKey: string) => ["pending-concept-detail", pendingKey] as const,
  documents: (query?: { drifted_only?: boolean; q?: string }) =>
    ["documents", query ?? {}] as const,
  documentDetail: (id: string) => ["document-detail", id] as const,
  graph: (query?: { center_id?: string; relation_type?: RelationType }) =>
    ["graph", query ?? {}] as const,
};
