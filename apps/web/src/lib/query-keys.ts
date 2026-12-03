import type { ListConceptsQuery, RelationType } from "@cheeses/shared";

export interface DocumentsTreeQueryKey {
  source_root?: string;
  dir_path?: string | null;
  drifted_only?: boolean;
  include_blacklisted?: boolean;
  q?: string;
}

export const queryKeys = {
  systemStatus: ["system-status"] as const,
  settings: ["settings"] as const,
  concepts: (query?: Partial<ListConceptsQuery>) => ["concepts", query ?? {}] as const,
  conceptDetail: (id: string) => ["concept-detail", id] as const,
  conceptWakeup: (id: string) => ["concept-wakeup", id] as const,
  pendingConceptDetail: (pendingKey: string) => ["pending-concept-detail", pendingKey] as const,
  /** GET /api/documents/tree：键含 dir_path / drifted_only / include_blacklisted 全量筛选。 */
  documentsTree: (query?: DocumentsTreeQueryKey) => ["documents-tree", query ?? {}] as const,
  documentDetail: (id: string) => ["document-detail", id] as const,
  graph: (query?: { center_id?: string; relation_type?: RelationType }) =>
    ["graph", query ?? {}] as const,
};
