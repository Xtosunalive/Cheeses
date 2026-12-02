import {
  API_PATHS,
  ListDocumentsQuerySchema,
  RegisterDocumentRequestSchema,
} from "@cheeses/shared";
import { Hono } from "hono";
import type { DocumentService } from "../domains/documents/service.js";
import { type AppEnv, parseJsonBody, parseQuery } from "./helpers.js";

export function createDocumentRoutes(documents: DocumentService) {
  return new Hono<AppEnv>()
    .get(API_PATHS.DOCUMENTS, (c) => {
      const query = parseQuery(c, ListDocumentsQuerySchema);
      const result = documents.listDocuments(query);
      return c.json(result, 200);
    })
    .post(API_PATHS.DOCUMENTS_REGISTER, async (c) => {
      const body = await parseJsonBody(c, RegisterDocumentRequestSchema);
      const result = await documents.registerAndScanDocument(body.relative_path);
      return c.json(result, 200);
    })
    .get(API_PATHS.DOCUMENT_BY_ID, (c) => {
      const id = c.req.param("id");
      const result = documents.getDocumentDetail(id);
      return c.json(result, 200);
    })
    .post(API_PATHS.DOCUMENT_ACKNOWLEDGE, async (c) => {
      const id = c.req.param("id");
      const result = await documents.acknowledgeDocument(id);
      return c.json(result, 200);
    });
}
