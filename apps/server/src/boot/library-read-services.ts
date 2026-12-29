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
import { createSummaryServices } from "./summary-services.js";
import { createVectorServices } from "./vector-services.js";

function createResolveReadableTargets(documentReferences: DocumentReferencesService) {
  return (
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
        link.line <= endLine &&
        !targets.has(link.target_document_id)
      ) {
        targets.set(
          link.target_document_id,
          link.target_title || link.target_relative_path || link.raw_target,
        );
      }
    }
    return targets;
  };
}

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
  /** 运行态创建时一次性绑定的目标库 ID（ADR-119）：恢复起点只认它，不读全局。 */
  readonly libraryId: string;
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
    libraryId,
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
  // v3.7 W2（UI-R24-01）：实扫引用刷新入有序隔离回调列表第一位，历史采集第二位；
  // 派生刷新只走 setAfterScanHook（只刷引用，零采集），回调失败由 DocumentService 隔离记录。
  documents.addAfterScanCallback({
    name: "document-links",
    run: () => {
      refreshDocumentLinkIndex(documentLinkIndex, store, { libraryRealDir });
    },
  });

  const resolveReadableTargets = createResolveReadableTargets(documentReferences);

  const { vectors, embeddingQueue, vectorRecallProvider } = createVectorServices({
    libraryRealDir,
    store,
    localSecurity,
    ai,
    documents,
  });

  const summaryServices = createSummaryServices({
    libraryRealDir,
    vectors,
    store,
    localSecurity,
    piiGuard: ai.piiGuard,
    ai,
    libraryId,
  });
  documents.addAfterScanCallback({
    name: "summary-orphans",
    run: () => {
      summaryServices.summaryOnDemand.pruneOrphanSummaries();
    },
  });

  const passagesStack = createPassagesStack(
    store,
    getLibraryId,
    (md) => ai.piiGuard.findLineHits(md),
    resolveReadableTargets,
    vectorRecallProvider,
  );

  mcp.attachPassageServices({
    passageRetrieval: passagesStack.passageRetrieval,
    summaryProjection: summaryServices.summaryProjection,
  });

  const backup = new BackupService({
    libraryRealDir,
    command,
    collab,
    store,
    libraryId,
    onAfterRestore: () => {
      refreshDocumentLinkIndex(documentLinkIndex, store, { libraryRealDir });
      embeddingQueue.clearAllEmbeddings();
      if (!summaryServices.summaryOps.isClosed()) {
        summaryServices.summaryOps.deleteAllSummaries();
      }
    },
  });
  const auditChainService = new AuditChainService(auditChain, store);

  return {
    vectors,
    embeddingQueue,
    summaryProjection: summaryServices.summaryProjection,
    summaryOnDemand: summaryServices.summaryOnDemand,
    search,
    mcp,
    backup,
    auditChainService,
    documentLinkIndex,
    documentReferences,
    ...passagesStack,
  };
}
