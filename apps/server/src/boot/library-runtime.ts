import fs from "node:fs";
import type { AuthMode } from "@cheeses/shared";
import { AuditChainManager } from "../core/audit-chain.js";
import { AuthStack } from "../core/auth-stack.js";
import { recoverIncompleteRestoreIfNeeded } from "../core/backup-fs.js";
import { CollabSqliteEngine } from "../core/collab-sqlite-ops.js";
import { CommandService } from "../core/command.js";
import { LocalSecurityManager } from "../core/local-security.js";
import { PassageLinksStore } from "../core/passage-links-store.js";
import type { ReadModelStore } from "../core/read-model.js";
import { SqliteFtsReadModelStore } from "../core/sqlite-store.js";
import {
  AiService,
  DiscoveryJobRunner,
  DiscoveryPipeline,
  WikiDrafter,
} from "../domains/ai/index.js";
import { BackupService } from "../domains/backup/index.js";
import { type DiscovererPort, RemarkWikilinkDiscoverer } from "../domains/discovery/index.js";
import { DocumentService, LibraryWatcher } from "../domains/documents/index.js";
import {
  ActivityService,
  ChangeProposalService,
  TalosGovernanceGate,
  TriageQueueService,
  createAssistStack,
} from "../domains/governance/index.js";
import { McpService, McpTokenRegistry } from "../domains/mcp/index.js";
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
import {
  PassageAnchorRelocator,
  PassageIssuesService,
  PassageLinksService,
  PassageRetrievalService,
} from "../domains/passages/index.js";
import { SearchService } from "../domains/search/index.js";
import {
  AuditChainService,
  ChangesCursorService,
  SecuritySettingsService,
  SystemService,
} from "../domains/system/index.js";
import { BootstrapOwnerManager } from "./bootstrap-owner.js";
import { type ServerConfig, loadServerConfig } from "./config.js";

export interface LibraryRuntimeOptions {
  readonly store?: ReadModelStore;
  readonly discoverer?: DiscovererPort;
  readonly watcherEnabled?: boolean;
  readonly config?: ServerConfig;
  readonly authMode?: AuthMode;
  readonly collab?: CollabSqliteEngine;
  readonly bootstrapToken?: string;
  readonly getLibraryId?: () => string;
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
  readonly passageLinksStore: PassageLinksStore;
  readonly passageRetrieval: PassageRetrievalService;
  readonly passageLinks: PassageLinksService;
  readonly passageAnchorRelocator: PassageAnchorRelocator;
  readonly passageIssues: PassageIssuesService;
}

export interface LibraryRuntime {
  readonly libraryRealDir: string;
  readonly services: ServerServices;
}

function createServiceProxy<T extends object>(getTarget: () => T): T {
  return new Proxy({} as T, {
    get(_target, prop) {
      const real = getTarget();
      const value = Reflect.get(real, prop, real);
      return typeof value === "function" ? value.bind(real) : value;
    },
    set(_target, prop, value) {
      const real = getTarget();
      return Reflect.set(real, prop, value, real);
    },
    has(_target, prop) {
      return Reflect.has(getTarget(), prop);
    },
    ownKeys() {
      return Reflect.ownKeys(getTarget());
    },
    getOwnPropertyDescriptor(_target, prop) {
      return Reflect.getOwnPropertyDescriptor(getTarget(), prop);
    },
    getPrototypeOf() {
      return Reflect.getPrototypeOf(getTarget());
    },
  });
}

const SWAPPABLE_SERVICE_KEYS: readonly (keyof ServerServices)[] = [
  "config",
  "collab",
  "auditChain",
  "bootstrapOwner",
  "authStack",
  "store",
  "command",
  "discoverer",
  "documents",
  "ontology",
  "conceptTypes",
  "aliasGlossary",
  "domains",
  "accessPolicy",
  "proposals",
  "activity",
  "triageQueue",
  "governanceProposals",
  "assist",
  "assistAdoption",
  "talosGate",
  "system",
  "changesCursor",
  "security",
  "ai",
  "discoveryPipeline",
  "discoveryJobRunner",
  "wikiDrafter",
  "search",
  "watcher",
  "localSecurity",
  "mcp",
  "org",
  "backup",
  "auditChainService",
  "passageLinksStore",
  "passageRetrieval",
  "passageLinks",
  "passageAnchorRelocator",
  "passageIssues",
];

/**
 * 为每个单库服务构建可热替换 Proxy 包装：Hono 路由仅在启动时挂载一次，切换知识库时原子换绑底层实例。
 */
export function createSwappableServices(getServices: () => ServerServices): ServerServices {
  const result = {} as Record<keyof ServerServices, unknown>;
  for (const key of SWAPPABLE_SERVICE_KEYS) {
    result[key] = createServiceProxy(() => getServices()[key] as object);
  }
  return result as unknown as ServerServices;
}

export function createLibraryRuntime(
  rawLibraryDir: string,
  options: LibraryRuntimeOptions = {},
): LibraryRuntime {
  const libraryRealDir = fs.realpathSync(rawLibraryDir);
  recoverIncompleteRestoreIfNeeded(libraryRealDir);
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
  const discoveryPipeline = new DiscoveryPipeline({
    store,
    piiGuard: ai.piiGuard,
    security: localSecurity,
  });
  discoveryPipeline.setAuditRetentionResolver(() => localSecurity.getAuditRetentionDays());
  const discoveryJobRunner = new DiscoveryJobRunner({
    store,
    piiGuard: ai.piiGuard,
    security: localSecurity,
  });
  discoveryJobRunner.setAuditRetentionResolver(() => localSecurity.getAuditRetentionDays());
  discoveryPipeline.setSharedSingleFlightProbe(() => discoveryJobRunner.assertNoActiveJob());
  discoveryJobRunner.setSharedSyncRunProbe(() => discoveryPipeline.assertNoSyncRun());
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
  const search = new SearchService(store);
  const mcp = new McpService({ store, libraryRealDir, localSecurity, collab, auditChain });
  mcp.attachTokenRegistry(new McpTokenRegistry({ collab, auditChain, localSecurity }));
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
  const passageLinksStore = new PassageLinksStore(libraryRealDir, () => store.passages, auditChain);
  const passageRetrieval = new PassageRetrievalService(
    store,
    options.getLibraryId ?? (() => "default"),
  );
  const passageLinks = new PassageLinksService(store, passageLinksStore);
  const passageAnchorRelocator = new PassageAnchorRelocator(store, passageLinksStore);
  const passageIssues = new PassageIssuesService(store, passageLinksStore, (md) =>
    ai.piiGuard.findLineHits(md),
  );
  documents.setAfterScanHook(async () => {
    passageLinksStore.reconcileProjection();
    await passageAnchorRelocator.relocateAffectedLinks();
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
      search,
      watcher,
      localSecurity,
      mcp,
      org,
      backup,
      auditChainService,
      passageLinksStore,
      passageRetrieval,
      passageLinks,
      passageAnchorRelocator,
      passageIssues,
    },
  };
}
