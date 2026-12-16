import type { AuditChainManager } from "../core/audit-chain.js";
import type { CollabSqliteEngine } from "../core/collab-sqlite-ops.js";
import type { CommandService } from "../core/command.js";
import type { LocalSecurityManager } from "../core/local-security.js";
import type { ReadModelStore } from "../core/read-model.js";
import type { AiService } from "../domains/ai/index.js";
import { BackupService } from "../domains/backup/index.js";
import {
  DocumentLinkIndex,
  DocumentReferencesService,
  type DocumentService,
  refreshDocumentLinkIndex,
} from "../domains/documents/index.js";
import { McpService, McpTokenRegistry } from "../domains/mcp/index.js";
import { createPassagesStack } from "../domains/passages/index.js";
import { SearchService } from "../domains/search/index.js";
import { AuditChainService } from "../domains/system/index.js";

/**
 * 当前活动库的只读查询、文档引用索引、MCP、原段与备份读服务装配（M36 D22）。
 */
export function createLibraryReadServices(deps: {
  readonly libraryRealDir: string;
  readonly store: ReadModelStore;
  readonly command: CommandService;
  readonly collab: CollabSqliteEngine;
  readonly auditChain: AuditChainManager;
  readonly localSecurity: LocalSecurityManager;
  readonly ai: AiService;
  readonly documents: DocumentService;
  readonly getLibraryId: () => string;
}) {
  const {
    libraryRealDir,
    store,
    command,
    collab,
    auditChain,
    localSecurity,
    ai,
    documents,
    getLibraryId,
  } = deps;

  const search = new SearchService(store, getLibraryId, (text) => ai.piiGuard.maskForDisplay(text));
  const mcp = new McpService({ store, libraryRealDir, localSecurity, collab, auditChain });
  mcp.attachTokenRegistry(new McpTokenRegistry({ collab, auditChain, localSecurity }));

  const documentLinkIndex = new DocumentLinkIndex();
  const documentReferences = new DocumentReferencesService(
    store,
    documentLinkIndex,
    getLibraryId,
    libraryRealDir,
  );
  documents.setDocumentLinksResolver((docId, actor) =>
    documentReferences.getResolvedLinksForDocument(docId, actor),
  );
  documents.setAfterScanHook(() => {
    refreshDocumentLinkIndex(documentLinkIndex, store, { libraryRealDir });
  });

  const resolveReadableTargets = (
    sourceDocId: string,
    startLine: number,
    endLine: number,
    actor?: Parameters<DocumentReferencesService["getResolvedLinksForDocument"]>[1],
  ): ReadonlyMap<string, string> => {
    const links = documentReferences.getResolvedLinksForDocument(sourceDocId, actor);
    const targets = new Map<string, string>();
    for (const link of links) {
      if (
        link.status === "resolved" &&
        link.target_document_id &&
        link.line >= startLine &&
        link.line <= endLine
      ) {
        if (!targets.has(link.target_document_id)) {
          targets.set(
            link.target_document_id,
            link.target_title || link.target_relative_path || link.raw_target,
          );
        }
      }
    }
    return targets;
  };

  const passagesStack = createPassagesStack(
    store,
    getLibraryId,
    (md) => ai.piiGuard.findLineHits(md),
    resolveReadableTargets,
  );

  const backup = new BackupService({
    libraryRealDir,
    command,
    collab,
    store,
    onAfterRestore: () => {
      refreshDocumentLinkIndex(documentLinkIndex, store, { libraryRealDir });
    },
  });
  const auditChainService = new AuditChainService(auditChain);

  return {
    search,
    mcp,
    backup,
    auditChainService,
    documentLinkIndex,
    documentReferences,
    ...passagesStack,
  };
}
