import { LOCAL_OWNER_AUTH_CONTEXT, type UserAuthContext } from "@cheeses/shared";
import type { EvidenceGroupStore } from "../core/collab-evidence-group-ops.js";
import type { CollabSqliteEngine } from "../core/collab-sqlite-ops.js";
import { isDocumentVisibleToActor } from "../core/document-visibility.js";
import type { LocalSecurityManager } from "../core/local-security.js";
import { classifyEgress } from "../core/policy.js";
import type { ReadModelStore } from "../core/read-model.js";
import {
  type AiService,
  computeDiscoveryModelFingerprint,
  computePiiPolicyHash,
  resolveEffectiveModelConfig,
} from "../domains/ai/index.js";
import { verifyEvidenceConsent } from "../domains/documents/evidence-consent-service.js";
import type { DiscoverySupplementDeps } from "../domains/documents/evidence-discovery-supplement.js";
import type { EvidenceRecallDeps } from "../domains/documents/evidence-recall.js";
import { documentInAuthorizedScope } from "../domains/documents/evidence-scope-check.js";
import { parsePassageQuery, recallAndMergePassages } from "../domains/passages/index.js";

/**
 * v3.7 W5 内置发现历史补料的取材接线（自 evidence-organize-wiring 拆出的同层模块，
 * 守职责单一与文件行数红线）：补料服务的全部运行态依赖装配——显式读者委派、短句检索
 * 前置谓词（显式项目 + 读者可见 + AI 使用权 + 整篇 skip）、许可/模型整体核对与授权绑定
 * 快照（代次、失效计数、库代次、模型与隐私策略指纹）。boot 组合层专用；不改补料服务
 * 公共 API，也绝不读取全局活动库（ADR-119）。
 */

export interface SupplementBuildScope {
  readonly store: ReadModelStore;
  readonly collab: CollabSqliteEngine;
  readonly libraryId: string;
  readonly libraryRealDir: string;
  readonly groupStore: EvidenceGroupStore;
  readonly recallDeps: EvidenceRecallDeps;
  readonly consentDeps: Parameters<typeof verifyEvidenceConsent>[0];
  readonly piiWholeDocSkip: (documentId: string) => boolean;
}

/** 补料装配依赖工厂（boot 组合根调用；返回值直接注入 createDiscoverySupplementService）。 */
export function buildSupplementDeps(
  wiringDeps: {
    readonly localSecurity: LocalSecurityManager;
    readonly ai: AiService;
    readonly isLocalOnlyMode: () => boolean;
  },
  scope: SupplementBuildScope,
): DiscoverySupplementDeps {
  const scopeAll = { ...scope, consentDeps: scope.consentDeps };
  const resolveReader = (): UserAuthContext | null => {
    // 显式读者委派：Owner 账号存在时委派之；local-only 沿用本机本人；皆不可得即拒绝。
    const primaryOwner = scope.collab.getPrimaryOwnerUserId();
    if (primaryOwner != null && primaryOwner !== "") {
      return {
        kind: "user",
        account_id: primaryOwner,
        user_id: primaryOwner,
        system_role: "owner",
        steward_domain_ids: [],
      };
    }
    return wiringDeps.isLocalOnlyMode() ? LOCAL_OWNER_AUTH_CONTEXT : null;
  };
  const searchProse = async (input: {
    readonly reader: UserAuthContext;
    readonly project: string;
    readonly excludeDocumentId: string;
    readonly sentences: readonly string[];
  }) => {
    // 短句检索：复用既有原段检索内核，前置谓词按显式项目、读者可见性、AI 使用权与
    // 非当前文档过滤（禁止补料模块逐文件扫全库）。
    const ignorePaths = scopeAll.store.getOntology().ignore_paths;
    const hits: Array<{ documentId: string; startLine: number; endLine: number }> = [];
    const seen = new Set<string>();
    for (const sentence of input.sentences) {
      const query = { q: sentence, limit: 10, tutorial_mode: false };
      const parsed = parsePassageQuery(sentence, false);
      const { scored } = await recallAndMergePassages({
        documentsById: scopeAll.recallDeps.documentsById,
        aliasGlossary: scopeAll.recallDeps.aliasGlossary,
        passagesEngine: scopeAll.recallDeps.passagesEngine,
        query,
        parsed,
        pageEnd: 10,
        candidatePredicate: (row, doc) => {
          if (row.document_id === input.excludeDocumentId) return false;
          if (!isDocumentVisibleToActor(doc, input.reader, ignorePaths)) return false;
          if (scopeAll.piiWholeDocSkip(row.document_id)) return false;
          const project = row.anchors.project_scope ?? "";
          return project === input.project && documentInAuthorizedScope(scopeAll.consentDeps, doc);
        },
      });
      for (const item of scored) {
        const key = `${item.record.document_id}#${item.record.start_line}-${item.record.end_line}`;
        if (seen.has(key)) continue;
        seen.add(key);
        hits.push({
          documentId: item.record.document_id,
          startLine: item.record.start_line,
          endLine: item.record.end_line,
        });
      }
    }
    return hits;
  };
  return {
    store: scopeAll.store,
    collab: scopeAll.collab,
    libraryId: scopeAll.libraryId,
    libraryRealDir: scopeAll.libraryRealDir,
    groupStore: scopeAll.groupStore,
    resolveReader,
    // 许可整体核对：模型已配 + 去向/端点/模型摘要与持续许可一致（硬性失配持久写停）。
    verifyConsentActive: () => {
      const { slot, apiKey } = resolveEffectiveModelConfig(
        "discovery",
        wiringDeps.localSecurity.getAiModelsConfig(),
      );
      if (!slot.enabled) return false;
      const egress = classifyEgress(slot.base_url);
      if (egress === "cloud_api" && (!apiKey || apiKey.length === 0)) return false;
      return verifyEvidenceConsent(scopeAll.consentDeps, {
        destination: egress,
        endpoint: slot.base_url,
        modelDigest: computeDiscoveryModelFingerprint(slot),
      }).ok;
    },
    inAiScope: (documentId) => {
      const doc = scopeAll.store.getDocumentById(documentId);
      if (doc == null) return false;
      if (scopeAll.piiWholeDocSkip(documentId)) return false;
      return documentInAuthorizedScope(scopeAll.consentDeps, doc);
    },
    guardText: (text) => {
      const decision = wiringDeps.ai.piiGuard.guardIgnoringLoopback(text);
      return { action: decision.action, text: decision.text, hit_summary: decision.hit_summary };
    },
    // 授权绑定快照与核对：代次、失效计数、库代次与模型/隐私策略指纹（resolve 快照、
    // recheck 逐项核对——同值撤销重开（ABA）、换模型、切库一律失效，出站块绝不复活）。
    consentGeneration: () => wiringDeps.localSecurity.getEvidenceOrganizeConsent()?.generation ?? 0,
    invalidationCounter: () => wiringDeps.localSecurity.getEvidenceInvalidationCounter(),
    consentEpoch: () => wiringDeps.localSecurity.getEvidenceConsentEpoch(),
    policyFingerprint: () => {
      const { slot } = resolveEffectiveModelConfig(
        "discovery",
        wiringDeps.localSecurity.getAiModelsConfig(),
      );
      return `${slot.base_url}|${computeDiscoveryModelFingerprint(slot)}|${computePiiPolicyHash(
        wiringDeps.localSecurity.getPiiConfig(),
      )}`;
    },
    searchProse,
  };
}
