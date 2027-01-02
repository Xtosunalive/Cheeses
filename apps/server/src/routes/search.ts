import { API_PATHS, SearchQuerySchema } from "@cheeses/shared";
import { Hono } from "hono";
import type { SearchService } from "../domains/search/service.js";
import { type AppEnv, parseQuery } from "./helpers.js";

/**
 * GET /api/search & GET /api/search/home-hints — global floating ⌘K aggregate search
 * and home-screen sample hints (contract 07 §2.2, AC-R5-03, AC-R21-09).
 * Read-only FTS5 query; empty/missing `q` is rejected as 422 by SearchQuerySchema.
 */
export function createSearchRoutes(search: SearchService) {
  return new Hono<AppEnv>()
    .get(API_PATHS.SEARCH, (c) => {
      const query = parseQuery(c, SearchQuerySchema);
      const result = search.search(query, c.get("auth"));
      return c.json(result, 200);
    })
    .get(API_PATHS.SEARCH_HOME_HINTS, (c) => {
      const result = search.getHomeHints(c.get("auth"));
      return c.json(result, 200);
    });
}
