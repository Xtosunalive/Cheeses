import { API_PATHS, type SearchHomeHintsResponse } from "@cheeses/shared";
import { requestJson } from "./api-client-core";

export const searchHomeApiClient = {
  getSearchHomeHints(): Promise<SearchHomeHintsResponse> {
    return requestJson<SearchHomeHintsResponse>(API_PATHS.SEARCH_HOME_HINTS);
  },
};
