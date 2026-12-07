import { API_PATHS, GraphQuerySchema } from "@cheeses/shared";
import { Hono } from "hono";
import type { OntologyService } from "../domains/ontology/service.js";
import { type AppEnv, parseQuery } from "./helpers.js";

export function createGraphRoutes(ontology: OntologyService) {
  return new Hono<AppEnv>().get(API_PATHS.GRAPH, (c) => {
    const query = parseQuery(c, GraphQuerySchema);
    const result = ontology.getGraph(query, c.get("auth"));
    return c.json(result, 200);
  });
}
