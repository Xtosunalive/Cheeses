import { createPassageEventDateResolver } from "../core/collab-evidence-event-ops.js";
import { createEvidenceGroupStore } from "../core/collab-evidence-group-ops.js";
import type { CollabSqliteEngine } from "../core/collab-sqlite-ops.js";
import type { LocalSecurityManager } from "../core/local-security.js";
import type { ReadModelStore } from "../core/read-model.js";
import {
  type AiService,
  callChatCompletion,
  computeDiscoveryModelFingerprint,
  computePiiPolicyHash,
  resolveAiTimeoutMs,
} from "../domains/ai/index.js";
import {
  type DiscoveryHistorySupplement,
  type SupplementLineMapping,
  createDiscoverySupplementService,
} from "../domains/documents/evidence-discovery-supplement.js";
import { documentInAuthorizedScope } from "../domains/documents/evidence-scope-check.js";
import {
  EvidenceConsentService,
  EvidenceOrganizeRunner,
  computeEvidenceGroupPromptVer,
  createEvidenceRangeVerifier,
  createEvidenceRecallDeps,
  createPrincipalResolver,
  createWholeDocPiiSkipGate,
} from "../domains/documents/index.js";
import { buildSupplementDeps } from "./evidence-supplement-wiring.js";

/**
 * v3.7 W3 自动整理装配（ADR-122 / AC-R13-07；boot 组合层专用薄模块）：
 * - 许可服务与作业执行器按运行态一次性装配（绑定库 ID 与该库句柄，不读全局活动库）；
 * - 实扫变化经回调进入排队：排队即核许可与范围（未许可/未配模型零排队）；
 * - 队列仅在内存（重启不偷跑）；与概念发现共享单飞（双向互斥，探针由组合根接线）；
 * - 模型调用复用 callChatCompletion；范围文本回读核验哈希并经既有 PII 脱敏器遮蔽；
 * - v3.7 W5：内置发现历史补料服务在此接线——装配细节（显式读者委派、短句检索谓词、
 *   许可与授权绑定快照）拆至同层 `evidence-supplement-wiring.ts`，本文件保持编排薄壳
 *   （ai 域绝不反向 import documents 域，Rule 5c）；
 * - 依赖延迟到首用（空句柄纯单测装配运行态时不触库）。
 */

export interface EvidenceOrganizeWiring {
  /** 实扫变化入口（evidence-organize 回调调用）。 */
  onScanChangedDocIds(changedDocIds: readonly string[]): void;
  readonly consent: EvidenceConsentService;
  readonly runner: EvidenceOrganizeRunner;
  /** v3.7 W5：内置发现历史补料服务（resolve + recheck + 资格指纹 + 回行核验）。 */
  readonly historySupplement: {
    resolve: (input: {
      readonly documentId: string;
      readonly chunkText: string;
      readonly chunkStartLine: number;
    }) => Promise<DiscoveryHistorySupplement | null>;
    recheck: (supplement: DiscoveryHistorySupplement) => Promise<DiscoveryHistorySupplement | null>;
    historyWatermarkFor: (documentId: string) => string | null;
    verifyLineMapping: (supplement: DiscoveryHistorySupplement) => SupplementLineMapping | null;
  };
}

export function createEvidenceOrganizeWiring(deps: {
  readonly store: ReadModelStore;
  readonly collab: CollabSqliteEngine;
  readonly libraryRealDir: string;
  readonly libraryId: string;
  readonly localSecurity: LocalSecurityManager;
  readonly ai: AiService;
  readonly assertDiscoveryIdle: () => void;
  readonly isLocalOnlyMode: () => boolean;
}): EvidenceOrganizeWiring {
  const { store, collab, libraryRealDir, libraryId, localSecurity, ai } = deps;
  let wired: {
    readonly consent: EvidenceConsentService;
    readonly runner: EvidenceOrganizeRunner;
    readonly historySupplement: EvidenceOrganizeWiring["historySupplement"];
  } | null = null;

  function ensureWired() {
    if (wired) return wired;
    // W4：事件候选「批内正文日期分先后」解析器（passages 投影只读；无引擎时日期未知，
    // 初始批内更正一律待核对）。
    const groupStore = createEvidenceGroupStore({
      collab,
      libraryId,
      resolveEventDate: createPassageEventDateResolver(store.passages),
    });
    const consentDeps = {
      security: localSecurity,
      store,
      collab,
      resolvePrincipal: createPrincipalResolver(collab),
      isLocalOnlyMode: deps.isLocalOnlyMode,
    };
    // fix6：整篇文档级 skip_document 门（最新完整文件原文 + 真实 PiiGuard、失败关闭）。
    // 缓存键含失效计数：PII 策略切换后旧 skip 判定不复活。
    const piiWholeDocSkip = createWholeDocPiiSkipGate({
      store,
      libraryRealDir,
      piiGuard: ai.piiGuard,
      security: localSecurity,
    });
    const recallDeps = createEvidenceRecallDeps({
      store,
      libraryRealDir,
      groupStore,
      // fix5（P0）：召回载**真实原句**（不再显示脱敏）——skip_document/redact 规则须见
      // 原文；出站守卫按当前策略实际脱敏，原文仅存内存不落盘不入日志。
      // fix6：召回前置过滤并入**整篇 skip_document 判定**（最新完整原文、失败关闭），
      // 命中文档任何段不进入候选（范围/权限谓词保持既有行为，不重写检索内核）。
      inAuthorizedScope: (documentId) => {
        const doc = store.getDocumentById(documentId);
        if (doc == null) return false;
        if (piiWholeDocSkip(documentId)) return false;
        return documentInAuthorizedScope(consentDeps, doc);
      },
    });
    const verifyMemberSource = createEvidenceRangeVerifier({
      store,
      libraryRealDir,
      groupStore,
    });
    const consent = new EvidenceConsentService(consentDeps);
    const runner = new EvidenceOrganizeRunner({
      store,
      security: localSecurity,
      groupStore,
      libraryId,
      consentDeps,
      recallDeps,
      verifyMemberSource,
      piiWholeDocSkip,
      buildAnalysisDeps: (slot, apiKey) => ({
        groupStore,
        slot,
        apiKey,
        modelFingerprint: computeDiscoveryModelFingerprint(slot),
        piiPolicyHash: computePiiPolicyHash(localSecurity.getPiiConfig()),
        promptVer: computeEvidenceGroupPromptVer(),
        timeoutMs: resolveAiTimeoutMs(),
        // 运行态 slot 即 resolveEffectiveModelConfig 的完整槽位；适配层仅需端点与模型字段。
        // fix5：私密开关（端点错误体可能含用户原句——错误固定文案、日志不记响应全文）。
        callLlm: (args) =>
          callChatCompletion({
            ...args,
            quietErrors: true,
            slot: {
              ...args.slot,
              task: "discovery",
              api_key_var: "",
              api_key_configured: true,
              enabled: true,
            },
          }),
        recheckBeforeSend: () => {},
        recheckBeforePersist: () => {},
        verifyMemberRange: verifyMemberSource,
        isVisible: recallDeps.isVisible,
        guardText: (text) => {
          // fix5（P0）：证据管线守卫**忽略回环豁免**（本机模型也要有同意与策略执行），
          // 逐成员整篇判定用真实原句；出站 redact 结果即实际发送文本。
          const decision = ai.piiGuard.guardIgnoringLoopback(text);
          return {
            action: decision.action,
            text: decision.text,
            hit_summary: decision.hit_summary,
          };
        },
      }),
      assertDiscoveryIdle: deps.assertDiscoveryIdle,
    });

    // v3.7 W5：补料服务装配（依赖工厂见 evidence-supplement-wiring.ts）。
    const supplementService = createDiscoverySupplementService(
      buildSupplementDeps(deps, {
        store,
        collab,
        libraryId,
        libraryRealDir,
        groupStore,
        recallDeps,
        consentDeps,
        piiWholeDocSkip,
      }),
    );
    wired = { consent, runner, historySupplement: supplementService };
    return wired;
  }

  return {
    onScanChangedDocIds(changedDocIds) {
      if (changedDocIds.length > 0) {
        ensureWired().runner.enqueueFromScan(changedDocIds);
      }
    },
    get consent() {
      return ensureWired().consent;
    },
    get runner() {
      return ensureWired().runner;
    },
    get historySupplement() {
      return ensureWired().historySupplement;
    },
  };
}
