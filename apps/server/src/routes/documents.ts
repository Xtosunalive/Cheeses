import {
  API_PATHS,
  DocumentEvidencePackQuerySchema,
  DocumentReferencesQuerySchema,
  DocumentsTreeQuerySchema,
  PatchDocumentAuthorRequestSchema,
} from "@cheeses/shared";
import { Hono } from "hono";
import type { DocumentReferencesService } from "../domains/documents/document-references.js";
import type { EvidenceKnowledgePackService } from "../domains/documents/evidence-knowledge-pack.js";
import type { DocumentService } from "../domains/documents/service.js";
import { type AppEnv, parseJsonBody, parseQuery } from "./helpers.js";
import { requireLocalOwner } from "./middleware/auth.js";

/**
 * Documents routes (ADR-039, M5 / M36 / v3.7 W5): documents tree, per-document detail,
 * bidirectional natural references (`GET /api/documents/:id/references`), author,
 * acknowledge, and the reader-scoped read-only evidence knowledge pack (对照原文).
 */
export function createDocumentRoutes(
  documents: DocumentService,
  documentReferences: DocumentReferencesService,
  evidencePack: EvidenceKnowledgePackService,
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
    .get(API_PATHS.DOCUMENT_EVIDENCE_PACK, (c) => {
      // 按读者动态投影（作者隔离 + 实时回源核验在服务内）；零组返回空包，前端呈现真空态。
      const id = c.req.param("id");
      const query = parseQuery(c, DocumentEvidencePackQuerySchema);
      const auth = c.get("auth");
      const pack = evidencePack.getPack(auth, id, {
        startLine: query.start_line,
        endLine: query.end_line,
      });
      // 读者与文档核验已在 getPack 完成；「整理失败」仅本人可见（UI-R9-01）。
      return c.json({ pack, organize_failed: evidencePack.isOrganizeFailed(auth, id) }, 200);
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
