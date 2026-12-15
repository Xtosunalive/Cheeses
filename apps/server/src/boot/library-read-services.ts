import type { AuditChainManager } from "../core/audit-chain.js";
import type { CollabSqliteEngine } from "../core/collab-sqlite-ops.js";
import type { CommandService } from "../core/command.js";
import type { LocalSecurityManager } from "../core/local-security.js";
import { PassageLinksStore } from "../core/passage-links-store.js";
import type { ReadModelStore } from "../core/read-model.js";
import type { AiService } from "../domains/ai/index.js";
import { BackupService } from "../domains/backup/index.js";
import type { DocumentService } from "../domains/documents/index.js";
import { McpService, McpTokenRegistry } from "../domains/mcp/index.js";
import { createPassagesStack } from "../domains/passages/index.js";
import { SearchService } from "../domains/search/index.js";
import { AuditChainService } from "../domains/system/index.js";

/**
 * 当前活动库的只读查询、MCP、原段与备份读服务装配（从 `boot/library-runtime.ts` 拆出，零行为变化）。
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

  const passageLinksStore = new PassageLinksStore(libraryRealDir, () => store.passages, auditChain);
  const passagesStack = createPassagesStack(store, passageLinksStore, getLibraryId, (md) =>
    ai.piiGuard.findLineHits(md),
  );
  documents.setAfterScanHook(async () => {
    passageLinksStore.reconcileProjection();
    await passagesStack.passageAnchorRelocator.relocateAffectedLinks();
  });
  const backup = new BackupService({
    libraryRealDir,
    command,
    collab,
    store,
    onAfterRestore: () => passageLinksStore.reconcileProjection(),
  });
  const auditChainService = new AuditChainService(auditChain);

  return {
    search,
    mcp,
    backup,
    auditChainService,
    passageLinksStore,
    ...passagesStack,
  };
}
