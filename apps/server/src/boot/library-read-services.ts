import type { AuditChainManager } from "../core/audit-chain.js";
import { createPassageEventDateResolver } from "../core/collab-evidence-event-ops.js";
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
  captureEvidenceForScan,
  createEvidenceKnowledgePackService,
  createEvidenceReadBack,
  refreshDocumentLinkIndex,
} from "../domains/documents/index.js";
import { McpService, McpTokenRegistry } from "../domains/mcp/index.js";
import { createPassagesStack } from "../domains/passages/index.js";
import { SearchService } from "../domains/search/index.js";
import { AuditChainService } from "../domains/system/index.js";
import { createEvidenceOrganizeWiring } from "./evidence-organize-wiring.js";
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
  /** 运行态创建时一次性绑定的目标库 ID（ADR-119）：历史采集与恢复起点只认它，不读全局。 */
  readonly libraryId: string;
  /** v3.7 W3：概念发现单飞探针（证据整理作业与其双向互斥；缺省空探针仅供既有测试）。 */
  readonly assertDiscoveryIdle?: () => void;
  /** v3.7 W3：当前认证是否 local-only（local_only 沿用既有有效本人；缺省按真实账号模式）。 */
  readonly isLocalOnlyMode?: () => boolean;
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
    assertDiscoveryIdle,
    isLocalOnlyMode,
  } = deps;
  /** 本次实扫历史采集登记的变更文档（evidence-organize 回调消费后清空）。 */
  let lastChangedDocIds: readonly string[] = [];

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
  documents.addAfterScanCallback({
    name: "evidence-capture",
    run: () => {
      const summary = captureEvidenceForScan({ collab, store, libraryRealDir, libraryId });
      lastChangedDocIds = summary.changedDocIds;
    },
  });

  // v3.7 W3（ADR-122 / AC-R13-07）：自动整理排队回调——按本次实扫变化起点排队；
  // 排队即核许可与范围，未许可/未配模型零排队；队列在内存，重启不偷跑。
  // 装配细节下沉至 boot/evidence-organize-wiring.ts（本函数保持编排薄壳）。
  const evidenceWiring = createEvidenceOrganizeWiring({
    store,
    collab,
    libraryRealDir,
    libraryId,
    localSecurity,
    ai,
    assertDiscoveryIdle: assertDiscoveryIdle ?? (() => {}),
    isLocalOnlyMode: isLocalOnlyMode ?? (() => false),
  });
  documents.addAfterScanCallback({
    name: "evidence-organize",
    run: () => {
      if (lastChangedDocIds.length > 0) {
        evidenceWiring.onScanChangedDocIds(lastChangedDocIds);
        lastChangedDocIds = [];
      }
    },
  });
  // 本机「对照原文」读入口：运行态装配，复用既有 PII 脱敏器，无新增 HTTP（ADR-118/120）。
  const evidenceReadBack = {
    readBack: createEvidenceReadBack({
      store,
      collab,
      libraryId,
      libraryRealDir,
      maskText: (text) => ai.piiGuard.maskForDisplay(text),
    }),
  };

  // v3.7 W5（knowledge.pack / UI-R21-01 / UI-R22-01）：按读者动态构造的只读知识包
  // （两处「对照原文」共用；逐请求投影，零组零存储写入；沿用 passages 事件日期解析）。
  const evidencePack = createEvidenceKnowledgePackService({
    store,
    collab,
    libraryId,
    libraryRealDir,
    maskText: (text) => ai.piiGuard.maskForDisplay(text),
    resolveEventDate: createPassageEventDateResolver(store.passages),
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
    ai,
    documents,
    evidencePack,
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
      embeddingQueue.pruneToActiveDocuments();
      summaryServices.summaryQueue.pruneToActiveDocuments();
    },
  });
  const auditChainService = new AuditChainService(auditChain);

  return {
    vectors,
    embeddingQueue,
    summaryConsentStore: summaryServices.summaryConsentStore,
    summaryConsent: summaryServices.summaryConsent,
    summaryQueue: summaryServices.summaryQueue,
    summaryProjection: summaryServices.summaryProjection,
    search,
    mcp,
    backup,
    auditChainService,
    documentLinkIndex,
    documentReferences,
    evidenceReadBack,
    evidencePack,
    get evidenceConsent() {
      return evidenceWiring.consent;
    },
    get evidenceOrganizeRunner() {
      return evidenceWiring.runner;
    },
    ...passagesStack,
  };
}
