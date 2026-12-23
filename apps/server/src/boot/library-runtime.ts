import fs from "node:fs";
import type { AuthMode } from "@cheeses/shared";
import { AuditChainManager } from "../core/audit-chain.js";
import { AuthStack } from "../core/auth-stack.js";
import { recoverIncompleteRestoreIfNeeded } from "../core/backup-fs.js";
import { CollabSqliteEngine } from "../core/collab-sqlite-ops.js";
import { CommandService } from "../core/command.js";
import { LocalSecurityManager } from "../core/local-security.js";
import type { ReadModelStore } from "../core/read-model.js";
import { SqliteFtsReadModelStore } from "../core/sqlite-store.js";
import { AiService, WikiDrafter } from "../domains/ai/index.js";
import type { DiscoveryJobRunner, DiscoveryPipeline } from "../domains/ai/index.js";
import type { BackupService } from "../domains/backup/index.js";
import { type DiscovererPort, RemarkWikilinkDiscoverer } from "../domains/discovery/index.js";
import {
  type DiscoveryHistorySupplement,
  type DocumentLinkIndex,
  type DocumentReferencesService,
  DocumentService,
  type EvidenceConsentService,
  type EvidenceKnowledgePackService,
  type EvidenceOrganizeRunner,
  type EvidenceReadBack,
  LibraryWatcher,
  type SupplementLineMapping,
} from "../domains/documents/index.js";
import {
  ActivityService,
  ChangeProposalService,
  TalosGovernanceGate,
  TriageQueueService,
  createAssistStack,
} from "../domains/governance/index.js";
import type { McpService } from "../domains/mcp/index.js";
import {
  AccessPolicyService,
  AliasGlossaryService,
  ConceptTypesService,
  DomainService,
  OntologyService,
  ProposalService,
  createConceptUpdatedAtResolver,
  createOntologyProjectionEnricher,
} from "../domains/ontology/index.js";
import { OrgService } from "../domains/org/index.js";
import type {
  PassageIssuesService,
  PassageRelatedRecordsService,
  PassageRetrievalService,
} from "../domains/passages/index.js";
import type { SearchService } from "../domains/search/index.js";
import {
  type AuditChainService,
  ChangesCursorService,
  SecuritySettingsService,
  SystemService,
} from "../domains/system/index.js";
import { bridgeHistorySupplement, wireDiscoverySingleFlight } from "./ai-discovery-wiring.js";
import { BootstrapOwnerManager } from "./bootstrap-owner.js";
import { type ServerConfig, loadServerConfig } from "./config.js";
import { createLibraryReadServices } from "./library-read-services.js";

export interface LibraryRuntimeOptions {
  readonly store?: ReadModelStore;
  readonly discoverer?: DiscovererPort;
  readonly watcherEnabled?: boolean;
  readonly config?: ServerConfig;
  readonly authMode?: AuthMode;
  readonly collab?: CollabSqliteEngine;
  readonly bootstrapToken?: string;
  readonly getLibraryId?: () => string;
  /**
   * v3.7（ADR-119）：本运行态一次性绑定的目标库 ID。历史证据采集、恢复起点等权威写入
   * 只认该绑定值（创建时求值一次），绝不读全局活动库；切库时由组合根显式传目标 ID。
   */
  readonly libraryId?: string;
}

export interface ServerServices {
  readonly config: ServerConfig;
  readonly collab: CollabSqliteEngine;
  readonly auditChain: AuditChainManager;
  readonly bootstrapOwner: BootstrapOwnerManager;
  readonly authStack: AuthStack;
  readonly store: ReadModelStore;
  readonly command: CommandService;
  readonly discoverer: DiscovererPort;
  readonly documents: DocumentService;
  readonly ontology: OntologyService;
  readonly conceptTypes: ConceptTypesService;
  readonly aliasGlossary: AliasGlossaryService;
  readonly domains: DomainService;
  readonly accessPolicy: AccessPolicyService;
  readonly proposals: ProposalService;
  readonly activity: ActivityService;
  readonly triageQueue: TriageQueueService;
  readonly governanceProposals: ChangeProposalService;
  readonly assist: ReturnType<typeof createAssistStack>["assist"];
  readonly assistAdoption: ReturnType<typeof createAssistStack>["assistAdoption"];
  readonly talosGate: TalosGovernanceGate;
  readonly system: SystemService;
  readonly changesCursor: ChangesCursorService;
  readonly security: SecuritySettingsService;
  readonly ai: AiService;
  readonly discoveryPipeline: DiscoveryPipeline;
  readonly discoveryJobRunner: DiscoveryJobRunner;
  readonly wikiDrafter: WikiDrafter;
  readonly search: SearchService;
  readonly watcher: LibraryWatcher;
  readonly localSecurity: LocalSecurityManager;
  readonly mcp: McpService;
  readonly org: OrgService;
  readonly backup: BackupService;
  readonly auditChainService: AuditChainService;
  readonly documentLinkIndex: DocumentLinkIndex;
  readonly documentReferences: DocumentReferencesService;
  /** v3.7 本机「对照原文」读入口（运行态装配，无 HTTP；ADR-118/120）。 */
  readonly evidenceReadBack: { readBack: EvidenceReadBack };
  /** v3.7 W5（knowledge.pack）：按读者动态构造的「对照原文」只读知识包服务。 */
  readonly evidencePack: EvidenceKnowledgePackService;
  /** v3.7 W5（UI-R9-03）：内置发现历史补料服务（直接与后台发现共用同一实例）。 */
  readonly evidenceHistorySupplement: {
    readonly resolve: (input: {
      readonly documentId: string;
      readonly chunkText: string;
      readonly chunkStartLine: number;
    }) => Promise<DiscoveryHistorySupplement | null>;
    readonly recheck: (
      supplement: DiscoveryHistorySupplement,
    ) => Promise<DiscoveryHistorySupplement | null>;
    readonly historyWatermarkFor: (documentId: string) => string | null;
    readonly verifyLineMapping: (
      supplement: DiscoveryHistorySupplement,
    ) => SupplementLineMapping | null;
  };
  /** v3.7 W3 自动整理持续许可服务（设置路由真身；ADR-122）。 */
  readonly evidenceConsent: EvidenceConsentService;
  /** v3.7 W3 证据整理作业执行器（与概念发现双向互斥；实扫变化排队）。 */
  readonly evidenceOrganizeRunner: EvidenceOrganizeRunner;
  readonly passageRetrieval: PassageRetrievalService;
  readonly passageFollowups: PassageRelatedRecordsService;
  readonly passageIssues: PassageIssuesService;
}

export interface LibraryRuntime {
  readonly libraryRealDir: string;
  readonly services: ServerServices;
}

/** 兼容导出：热替换 Proxy 构建已拆至 `boot/swappable-services.ts`。 */
export { createSwappableServices } from "./swappable-services.js";

export function createLibraryRuntime(
  rawLibraryDir: string,
  options: LibraryRuntimeOptions = {},
): LibraryRuntime {
  const libraryRealDir = fs.realpathSync(rawLibraryDir);
  recoverIncompleteRestoreIfNeeded(libraryRealDir);
  // ADR-119：绑定库 ID 在运行态创建时求值一次（切库时组合根显式传目标 ID），
  // 此后历史证据等权威写入只认该绑定值，不读全局活动库。
  const boundLibraryId = options.libraryId ?? options.getLibraryId?.() ?? "default";
  const config =
    options.config ??
    loadServerConfig({
      CHEESES_LIBRARY_DIR: libraryRealDir,
      CHEESES_AUTH_MODE: options.authMode ?? "disabled_local_only",
      CHEESES_TRUSTED_HOSTS: process.env.CHEESES_TRUSTED_HOSTS,
      CHEESES_TRUSTED_ORIGINS: process.env.CHEESES_TRUSTED_ORIGINS,
    });
  const collab = options.collab ?? CollabSqliteEngine.open(libraryRealDir);
  const auditChain = new AuditChainManager(libraryRealDir, collab);
  auditChain.reconcileOnBoot();
  const bootstrapOwner = new BootstrapOwnerManager(
    options.bootstrapToken ?? process.env.CHEESES_BOOTSTRAP_TOKEN,
  );
  const store =
    options.store ??
    new SqliteFtsReadModelStore(libraryRealDir, {
      getDefaultOwnerUserId: () => collab.getPrimaryOwnerUserId(),
    });
  const localSecurity = new LocalSecurityManager(libraryRealDir);
  const resolvedConfig: ServerConfig = config.sessionSecret
    ? config
    : { ...config, sessionSecret: localSecurity.getOrCreateSessionSecret() };
  const authStack = new AuthStack({
    config: resolvedConfig,
    collab,
    bootstrapOwner,
    getStewardDomainIds: (userId) =>
      store
        .getOntology()
        .domains.filter((d) => (d.steward_user_ids ?? []).includes(userId))
        .map((d) => d.id),
  });
  const command = new CommandService(libraryRealDir, store, collab, auditChain);
  const ai = new AiService(store, localSecurity);
  store.setProjectionEnricher(
    createOntologyProjectionEnricher(store, (text) => ai.piiGuard.inspectForTagging(text)),
  );
  store.setSnippetSanitizer?.((text) => ai.piiGuard.maskForDisplay(text));
  store.setConceptUpdatedAtResolver?.(
    createConceptUpdatedAtResolver({ collab, store, libraryRealDir }),
  );
  const discoverer = options.discoverer ?? new RemarkWikilinkDiscoverer();
  const documents = new DocumentService(
    libraryRealDir,
    store,
    command,
    discoverer,
    collab,
    auditChain,
  );
  const ontology = new OntologyService(store, command, collab);
  const conceptTypes = new ConceptTypesService(store, command);
  const aliasGlossary = new AliasGlossaryService(store, command);
  const domains = new DomainService(store, command, collab);
  const accessPolicy = new AccessPolicyService(store, command);
  // 概念发现与证据整理的单飞接线（含双向互斥；真身 boot/ai-discovery-wiring.ts）。
  const discoveryWiring = wireDiscoverySingleFlight({
    store,
    piiGuard: ai.piiGuard,
    security: localSecurity,
  });
  const discoveryPipeline = discoveryWiring.pipeline;
  const discoveryJobRunner = discoveryWiring.jobRunner;
  const wikiDrafter = new WikiDrafter({ store, piiGuard: ai.piiGuard, security: localSecurity });
  wikiDrafter.setAuditRetentionResolver(() => localSecurity.getAuditRetentionDays());
  const proposals = new ProposalService(store, command);
  const activity = new ActivityService(store, collab);
  const triageQueue = new TriageQueueService(store, collab, auditChain);
  const governanceProposals = new ChangeProposalService(store, command, collab, auditChain);
  const { assist, assistAdoption } = createAssistStack(
    store,
    collab,
    command,
    governanceProposals,
    libraryRealDir,
  );
  const talosGate = new TalosGovernanceGate(store, governanceProposals);
  const changesCursor = new ChangesCursorService(collab);
  const watcher = new LibraryWatcher({
    libraryRealDir,
    command,
    getIgnorePaths: () => store.getOntology().ignore_paths,
    runSync: (trigger) => documents.runSyncedScan(trigger),
    enabled: options.watcherEnabled ?? true,
  });
  documents.setWatcherControl(watcher);
  const system = new SystemService(
    store,
    command,
    documents,
    () => watcher.isEnabled(),
    () => localSecurity.getAuditRetentionDays(),
  );
  const security = new SecuritySettingsService(localSecurity, store);
  if (store instanceof SqliteFtsReadModelStore) {
    store.setSelfHealHandler(async () => void (await system.runSyncedRebuild()));
  }
  const org = new OrgService({
    collab,
    auditChain,
    localSecurity,
    onUsersDisabled: async (disabledUserIds) => {
      if (disabledUserIds.length === 0) return;
      const disabledSet = new Set(disabledUserIds);
      const ontologyFile = store.getOntology();
      const hasDangling = ontologyFile.domains.some((d) =>
        (d.steward_user_ids ?? []).some((id) => disabledSet.has(id)),
      );
      if (!hasDangling) return;
      await command.runExclusive(async () => {
        const latest = store.getOntology();
        const nextDomains = latest.domains.map((d) => ({
          ...d,
          steward_user_ids: (d.steward_user_ids ?? []).filter((id) => !disabledSet.has(id)),
        }));
        await command.persistOntologyUnlocked({ ...latest, domains: nextDomains });
      });
    },
  });
  const readServices = createLibraryReadServices({
    libraryRealDir,
    store,
    command,
    collab,
    auditChain,
    localSecurity,
    ai,
    documents,
    getLibraryId: options.getLibraryId ?? (() => "default"),
    libraryId: boundLibraryId,
    assertDiscoveryIdle: () => {
      // 双向互斥：概念发现批量作业与同步单篇管线任一运行中，证据整理作业都不取件。
      discoveryJobRunner.assertNoActiveJob();
      discoveryPipeline.assertNoSyncRun();
    },
    isLocalOnlyMode: () => resolvedConfig.authMode === "disabled_local_only",
  });
  // 双向互斥另一半：证据整理作业运行中时概念发现批量/同步被拒（组合根注入探针）。
  discoveryWiring.setEvidenceOrganizeProbe(() =>
    readServices.evidenceOrganizeRunner.assertNoActiveJob(),
  );
  // v3.7 W5（UI-R9-03 / AC-R9-15）：直接与后台发现共用同一历史补料服务（懒桥接）。
  bridgeHistorySupplement(discoveryWiring, () => readServices.evidenceHistorySupplement);
  // v3.7 W3（ADR-122）：云端白名单保存即核对持续许可——扩大（新增条目）立即持久作废
  // （恢复旧范围也不复活）；回调经许可文件存取（local-security-evidence）落地。
  // fix4：白名单保存无论持续许可存在与否都推进单次失效计数（ABA 防线）。
  accessPolicy.setOnAccessPolicyChanged((current) => {
    localSecurity.bumpEvidenceInvalidation();
    localSecurity.evidenceFiles.invalidateOnCloudScopeChange(current);
  });

  return {
    libraryRealDir,
    services: {
      config: resolvedConfig,
      collab,
      auditChain,
      bootstrapOwner,
      authStack,
      store,
      command,
      discoverer,
      documents,
      ontology,
      conceptTypes,
      aliasGlossary,
      domains,
      accessPolicy,
      proposals,
      activity,
      triageQueue,
      governanceProposals,
      assist,
      assistAdoption,
      talosGate,
      system,
      changesCursor,
      security,
      ai,
      discoveryPipeline,
      discoveryJobRunner,
      wikiDrafter,
      watcher,
      localSecurity,
      org,
      ...readServices,
    },
  };
}
