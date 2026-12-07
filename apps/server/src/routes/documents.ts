import {
  API_PATHS,
  DocumentsTreeQuerySchema,
  PatchDocumentAuthorRequestSchema,
} from "@cheeses/shared";
import { Hono } from "hono";
import type { DocumentService } from "../domains/documents/service.js";
import { type AppEnv, parseJsonBody, parseQuery } from "./helpers.js";
import { requireLocalOwner } from "./middleware/auth.js";

/**
 * Documents routes (ADR-039, M5): the legacy flat document list and the manual register
 * endpoint are REMOVED (zero compatibility layer, replaced by the documents tree query +
 * watcher auto sync). Only the tree query, per-document detail, and acknowledge remain.
 */
export function createDocumentRoutes(documents: DocumentService) {
  return new Hono<AppEnv>()
    .get(API_PATHS.DOCUMENTS_TREE, (c) => {
      const query = parseQuery(c, DocumentsTreeQuerySchema);
      const result = documents.documentsTree(query, c.get("auth"));
      return c.json(result, 200);
    })
    .get(API_PATHS.DOCUMENT_BY_ID, (c) => {
      const id = c.req.param("id");
      const result = documents.getDocumentDetail(id, c.get("auth"));
      return c.json(result, 200);
    })
    .patch(API_PATHS.DOCUMENT_AUTHOR, async (c) => {
      const auth = requireLocalOwner(c.get("auth"));
      const id = c.req.param("id");
      const body = await parseJsonBody(c, PatchDocumentAuthorRequestSchema);
      const result = await documents.updateDocumentAuthor(id, body, auth);
      return c.json(result, 200);
    })
    .post(API_PATHS.DOCUMENT_ACKNOWLEDGE, async (c) => {
      const auth = requireLocalOwner(c.get("auth"));
      const id = c.req.param("id");
      const result = await documents.acknowledgeDocument(id, auth);
      return c.json(result, 200);
    });
}
