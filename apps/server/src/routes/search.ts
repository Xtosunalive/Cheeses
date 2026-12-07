import { API_PATHS, SearchQuerySchema } from "@cheeses/shared";
import { Hono } from "hono";
import type { SearchService } from "../domains/search/service.js";
import { type AppEnv, parseQuery } from "./helpers.js";

/**
 * GET /api/search — global floating ⌘K aggregate search (contract 07 §2.2, AC-R5-03).
 * Read-only FTS5 query; empty/missing `q` is rejected as 422 by SearchQuerySchema.
 */
export function createSearchRoutes(search: SearchService) {
  return new Hono<AppEnv>().get(API_PATHS.SEARCH, (c) => {
    const query = parseQuery(c, SearchQuerySchema);
    const result = search.search(query, c.get("auth"));
    return c.json(result, 200);
  });
}
