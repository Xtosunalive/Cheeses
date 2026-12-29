import { apiClient } from "@/lib/api-client";
import { queryKeys } from "@/lib/query-keys";
import { useQuery } from "@tanstack/react-query";

export function useConceptListBasics(conceptName: string | undefined, editMode = false) {
  const conceptListQuery = useQuery({
    queryKey: queryKeys.concepts({ status: "all" }),
    queryFn: () => apiClient.listConcepts({ status: "all" }),
    enabled: editMode || Boolean(conceptName),
  });
  const duplicateNameCount = conceptName
    ? Math.max(
        1,
        (conceptListQuery.data?.items ?? []).filter((item) => item.name === conceptName).length,
      )
    : 1;
  return { conceptListQuery, duplicateNameCount };
}
