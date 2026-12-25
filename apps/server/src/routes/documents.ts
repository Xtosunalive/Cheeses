import {
  API_PATHS,
  DocumentReferencesQuerySchema,
  DocumentsTreeQuerySchema,
  PatchDocumentAuthorRequestSchema,
} from "@cheeses/shared";
import { Hono } from "hono";
import type { DocumentReferencesService } from "../domains/documents/document-references.js";
import type { DocumentService } from "../domains/documents/service.js";
import { type AppEnv, parseJsonBody, parseQuery } from "./helpers.js";
import { requireLocalOwner } from "./middleware/auth.js";

/**
 * Documents routes (ADR-039, M5 / M36): documents tree, per-document detail,
 * bidirectional natural references (`GET /api/documents/:id/references`), author,
 * and acknowledge.
 */
export function createDocumentRoutes(
  documents: DocumentService,
  documentReferences: DocumentReferencesService,
) {
  return new Hono<AppEnv>()
    .get(API_PATHS.DOCUMENTS_TREE, (c) => {
      const query = parseQuery(c, DocumentsTreeQuerySchema);
      const result = documents.documentsTree(query, c.get("auth"));
      return c.json(result, 200);
    })
    .get(API_PATHS.DOCUMENT_BY_ID, (c) => {
      const id = c.req.param("id");
      const result = documents.getDocumentDetail(id, c.get("auth"), c.req.header("if-match"));
      return c.json(result, 200);
    })
    .get(API_PATHS.DOCUMENT_REFERENCES, (c) => {
      const id = c.req.param("id");
      const query = parseQuery(c, DocumentReferencesQuerySchema);
      const result = documentReferences.queryReferences(id, query, c.get("auth"));
      return c.json(result, 200);
    })
    .patch(API_PATHS.DOCUMENT_AUTHOR, async (c) => {
      const id = c.req.param("id");
      const body = await parseJsonBody(c, PatchDocumentAuthorRequestSchema);
      const result = await documents.updateDocumentAuthor(id, body, c.get("auth"));
      return c.json(result, 200);
    })
    .post(API_PATHS.DOCUMENT_ACKNOWLEDGE, async (c) => {
      const auth = requireLocalOwner(c.get("auth"));
      const id = c.req.param("id");
      const result = await documents.acknowledgeDocument(id, auth);
      return c.json(result, 200);
    });
}
