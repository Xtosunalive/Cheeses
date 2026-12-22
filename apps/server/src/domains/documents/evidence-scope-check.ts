import { CheesesError, type IgnorePathEntry } from "@cheeses/shared";
import { isDocumentVisibleToActor } from "../../core/document-visibility.js";
import { isBlacklistedRelPath } from "../../core/ignore-paths.js";
import { classifyEgress, evaluatePolicy } from "../../core/policy.js";
import type { RuntimeDocument } from "../../core/read-model.js";
import { computeDiscoveryModelFingerprint, resolveEffectiveModelConfig } from "../ai/index.js";
import type { EvidenceConsentDeps, OneShotAuthorization } from "./evidence-consent-service.js";
import { verifyEvidenceConsent } from "./evidence-consent-service.js";
import {
  currentConsentStamp,
  docInConsentScope,
  docInOneShotAuthorizationScope,
} from "./evidence-one-shot.js";
export type { OneShotAuthorization };
import type { EvidenceStartInput } from "./evidence-recall.js";

/**
 * v3.7 W3 排队/发送前的逐文档许可核对（自许可服务拆出；执行器共用）：
 * - 许可本体（代次/去向/模型摘要/账号存活/库代次/云端范围扩大）经 verifyEvidenceConsent
 *   核对，硬性失配持久写停；
 * - 单个文档范围外：**跳过该文档**（不送模、不作废许可），与授权范围变化独立判断；
 * - 云端另核实时白名单交集（evaluatePolicy ai.batch_compile 口径，黑名单恒拦）；
 * - 本机回环直通**不等于**持续许可，仍须通过本机范围快照核对。
 */

export interface DocumentConsentCheck {
  /** false = 该文档不得送模（许可失效或范围外）。 */
  readonly ok: boolean;
  readonly reason: string;
  readonly slot: { base_url: string; model: string } | null;
  readonly egress: "local_loopback" | "cloud_api" | null;
  /** true = 许可本体已失效（硬性失配，已持久写停）；false = 仅该文档范围外（可跳过）。 */
  readonly consentInvalid: boolean;
}

/**
 * 一次性授权纯谓词与类型 re-export（真身 `evidence-one-shot.ts`）。
 */

/** 当前云端白名单快照串（一次性授权创建时捕获；发送/落库前比对，任何变化即旧批丢弃）。 */
function cloudWhitelistStamp(deps: EvidenceConsentDeps): string {
  const { access_policy: policy } = deps.store.getAccessPolicyState();
  return `${[...policy.ai_processing.allowed_dir_prefixes].sort().join("|")}|${[
    ...policy.ai_processing.allowed_doc_ids,
  ]
    .sort()
    .join("|")}`;
}

export function checkConsentForDocument(
  deps: EvidenceConsentDeps,
  doc: RuntimeDocument,
): DocumentConsentCheck {
  const { slot, apiKey } = resolveEffectiveModelConfig(
    "discovery",
    deps.security.getAiModelsConfig(),
  );
  if (!slot.enabled) {
    return {
      ok: false,
      reason: "EVIDENCE_ORG_NO_MODEL",
      slot: null,
      egress: null,
      consentInvalid: false,
    };
  }
  const egress = classifyEgress(slot.base_url);
  const modelDigest = computeDiscoveryModelFingerprint(slot);
  const consent = verifyEvidenceConsent(deps, {
    destination: egress,
    endpoint: slot.base_url,
    modelDigest,
  });
  if (!consent.ok) {
    return { ok: false, reason: consent.reason, slot, egress, consentInvalid: true };
  }
  const record = deps.security.getEvidenceOrganizeConsent();
  if (
    !record ||
    !docInConsentScope(record, {
      documentId: doc.document.id,
      relativePath: doc.document.relative_path,
    })
  ) {
    return { ok: false, reason: "EVIDENCE_ORG_OUT_OF_SCOPE", slot, egress, consentInvalid: false };
  }
  // 云端缺密钥不能发送（密钥缺失属配置不完整，回零发送）。
  if (egress === "cloud_api" && (!apiKey || apiKey.length === 0)) {
    return {
      ok: false,
      reason: "EVIDENCE_ORG_API_KEY_MISSING",
      slot,
      egress,
      consentInvalid: false,
    };
  }
  if (egress === "cloud_api") {
    const { access_policy: policy } = deps.store.getAccessPolicyState();
    const decision = evaluatePolicy(
      { kind: "local_owner" },
      "ai.batch_compile",
      { kind: "document", document_id: doc.document.id, relative_path: doc.document.relative_path },
      "cloud_api",
      {
        access_policy: policy,
        ignore_path_prefixes: deps.store
          .getOntology()
          .ignore_paths.map((entry) => entry.path_prefix),
      },
    );
    if (decision.decision !== "allow") {
      return {
        ok: false,
        reason: "EVIDENCE_ORG_OUT_OF_REALTIME_SCOPE",
        slot,
        egress,
        consentInvalid: false,
      };
    }
  }
  return { ok: true, reason: "", slot, egress, consentInvalid: false };
}

/**
 * 召回侧成员级授权范围判定（非持久化、零副作用）：许可开启、去向一致、文档在授权
 * 快照内、云端实时白名单放行且密钥在位 → true；否则该文档不进入候选与发送载荷。
 */
export function documentInAuthorizedScope(
  deps: EvidenceConsentDeps,
  doc: RuntimeDocument,
): boolean {
  const { slot, apiKey } = resolveEffectiveModelConfig(
    "discovery",
    deps.security.getAiModelsConfig(),
  );
  if (!slot.enabled) return false;
  const record = deps.security.getEvidenceOrganizeConsent();
  if (!record || !record.enabled) return false;
  const egress = classifyEgress(slot.base_url);
  if (record.destination !== egress) return false;
  if (
    !docInConsentScope(record, {
      documentId: doc.document.id,
      relativePath: doc.document.relative_path,
    })
  ) {
    return false;
  }
  if (egress === "cloud_api") {
    if (!apiKey || apiKey.length === 0) return false;
    const { access_policy: policy } = deps.store.getAccessPolicyState();
    const decision = evaluatePolicy(
      { kind: "local_owner" },
      "ai.batch_compile",
      { kind: "document", document_id: doc.document.id, relative_path: doc.document.relative_path },
      "cloud_api",
      {
        access_policy: policy,
        ignore_path_prefixes: deps.store
          .getOntology()
          .ignore_paths.map((entry) => entry.path_prefix),
      },
    );
    if (decision.decision !== "allow") return false;
  }
  return true;
}

/**
 * fix7 建议1：成员可见性/黑名单核对（挂载、主动排除、ignore_paths 黑名单、作者隔离）
 * ——排队后成员被加入黑名单或隐藏 → 本机与云端去向都在出站前拦截。
 */
function assertMemberVisible(doc: RuntimeDocument, ignorePaths: readonly IgnorePathEntry[]): void {
  if (doc.document.mount_status !== "mounted" || doc.document.excluded_by_blacklist) {
    throw new CheesesError(403, "ROLE_FORBIDDEN", "成员文档已被排除或未挂载，零发送。");
  }
  if (isBlacklistedRelPath(doc.document.relative_path, ignorePaths)) {
    throw new CheesesError(403, "ROLE_FORBIDDEN", "成员文档位于黑名单目录，零发送。");
  }
  if (!isDocumentVisibleToActor(doc, undefined, ignorePaths)) {
    throw new CheesesError(403, "ROLE_FORBIDDEN", "成员文档对当前身份不可见，零发送。");
  }
}

/**
 * 成员级活体核对（发送前含每次重试 / 落库前；执行器经注入调用）：
 * - 持续许可任务：许可代次与**排队时相等**（撤销再开/重新允许 → 代次变化 → 在途旧
 *   任务一律丢弃）；逐成员核许可本体、范围快照与实时白名单；
 * - 单次补跑任务：核对一次性授权状态戳（撤销/重开/代次变化 → 旧批丢弃）与逐成员
 *   授权范围；绝不取持续许可代替；
 * - 逐成员文档核最新有效模型（端点含路径+摘要+云端密钥）、账号存活、同库（写入层
 *   绑定库 ID）；任一成员失配 → 抛错零发送/零落库，编排层丢弃在途旧回答。
 */
export function assertMembersLiveForSend(params: {
  readonly consentDeps: EvidenceConsentDeps;
  readonly getDocumentById: (documentId: string) => RuntimeDocument | null | undefined;
  readonly input: EvidenceStartInput;
  readonly generationAtEnqueue: number;
  readonly oneShot: boolean;
  /**
   * fix5（P0）：排队时的单次失效计数（撤销/启用/模型/白名单/**PII 策略持久变化**均
   * ++）——单次与持续任务一律绑定排队时版本，发送与落库前核对，ABA 改回不复活。
   */
  readonly invalidationAtEnqueue: number;
  /** 单次补跑的一次性内存授权（oneShot 时必填；scope 与状态戳的唯一依据）。 */
  readonly oneShotAuthorization?: OneShotAuthorization;
  /** 逐成员实时源复核（全文/范围哈希+观察序号；重写即拦，失败零发送/零落库）。 */
  readonly verifyMemberSource?: (unit: EvidenceStartInput["units"][number]) => boolean;
  /**
   * fix6：整篇文档级 skip_document 门（新鲜 `loadCurrentSource` 原文 + 真实 PiiGuard、
   * 失败关闭）——命中文档任何段不得出站（发送与落库前逐成员重查真实全文）。
   */
  readonly wholeDocSkip?: (documentId: string) => boolean;
}): void {
  const {
    consentDeps,
    getDocumentById,
    input,
    generationAtEnqueue,
    oneShot,
    invalidationAtEnqueue,
    oneShotAuthorization,
    verifyMemberSource,
    wholeDocSkip,
  } = params;
  // fix5：失效计数核对（单次与持续一律绑定排队时版本；PII 变更含组织目录投影）。
  if (consentDeps.security.getEvidenceInvalidationCounter() !== invalidationAtEnqueue) {
    throw new CheesesError(403, "ROLE_FORBIDDEN", "授权配置或 PII 策略已变化，在途旧任务已丢弃。");
  }
  // fix6：整篇 skip_document 重查（新鲜原文、失败关闭）——命中文档任何段不得出站。
  const memberDocumentIds = new Set(input.units.map((unit) => unit.documentId));
  for (const documentId of memberDocumentIds) {
    if (wholeDocSkip?.(documentId)) {
      throw new CheesesError(
        422,
        "VALIDATION_ERROR",
        "PII 策略命中 skip_document（整篇判定），零发送。",
      );
    }
  }
  if (oneShot) {
    if (!oneShotAuthorization) {
      throw new CheesesError(403, "ROLE_FORBIDDEN", "单次补跑缺少一次性授权，零发送。");
    }
    // fix4：失效计数核对（撤销/启用/模型更新/白名单保存/切库/运行态关闭均 ++；即便
    // 改回也不复活——计数只增不减）。
    if (
      consentDeps.security.getEvidenceInvalidationCounter() !==
      oneShotAuthorization.invalidationStamp
    ) {
      throw new CheesesError(403, "ROLE_FORBIDDEN", "许可配置已变化，单次补跑旧批已丢弃。");
    }
    // 状态戳：撤销/重开/代次变化 → 旧批丢弃（关闭即便无持续许可也使状态变化）。
    if (currentConsentStamp(consentDeps) !== oneShotAuthorization.consentStamp) {
      throw new CheesesError(403, "ROLE_FORBIDDEN", "许可状态已变化，单次补跑旧批已丢弃。");
    }
    // 模型去向与摘要（端点含大小写路径）：cloudSwap（本机排队后切云端模型）在此拦截。
    const { slot, apiKey } = resolveEffectiveModelConfig(
      "discovery",
      consentDeps.security.getAiModelsConfig(),
    );
    const egressNow = classifyEgress(slot.base_url);
    const digestNow = computeDiscoveryModelFingerprint(slot);
    if (
      egressNow !== oneShotAuthorization.destination ||
      slot.base_url !== oneShotAuthorization.endpoint ||
      digestNow !== oneShotAuthorization.modelDigest
    ) {
      throw new CheesesError(403, "ROLE_FORBIDDEN", "模型配置已变化，单次补跑旧批已丢弃。");
    }
    // 白名单快照：排队后清空/增删/恢复 → 任何变化即旧批丢弃（即便改回）。
    if (
      oneShotAuthorization.destination === "cloud_api" &&
      cloudWhitelistStamp(consentDeps) !== oneShotAuthorization.cloudScopeStamp
    ) {
      throw new CheesesError(403, "ROLE_FORBIDDEN", "云端白名单已变化，单次补跑旧批已丢弃。");
    }
    // 授权主体复核：真实账号须仍为活跃 Owner 且同一 user（demote → 旧批丢弃）。
    if (oneShotAuthorization.grantedAccount !== "local-owner") {
      const resolved = consentDeps.resolvePrincipal(oneShotAuthorization.grantedAccount);
      if (
        !resolved ||
        resolved.user_id !== oneShotAuthorization.grantedBy ||
        resolved.system_role !== "owner"
      ) {
        throw new CheesesError(403, "ROLE_FORBIDDEN", "授权主体已变化或降级，单次补跑旧批已丢弃。");
      }
    }
  } else {
    const currentGeneration = consentDeps.security.getEvidenceOrganizeConsent()?.generation ?? 0;
    if (currentGeneration !== generationAtEnqueue) {
      throw new CheesesError(403, "ROLE_FORBIDDEN", "许可代次已变化，在途旧任务已丢弃。");
    }
  }
  const memberDocIds = new Set(input.units.map((unit) => unit.documentId));
  // fix7 建议1：可见性/黑名单并入发送前成员重查（本机与云端一律，出站前拦截）。
  const ignorePaths = consentDeps.store.getOntology().ignore_paths;
  for (const documentId of memberDocIds) {
    const doc = getDocumentById(documentId);
    if (!doc) throw new CheesesError(404, "NOT_FOUND", "成员文档已不存在，零发送。");
    assertMemberVisible(doc, ignorePaths);
    if (oneShot && oneShotAuthorization) {
      // 单次补跑：逐成员按一次性授权范围核对（云端另核实时白名单与密钥）。
      if (
        !docInOneShotAuthorizationScope(oneShotAuthorization, {
          documentId: doc.document.id,
          relativePath: doc.document.relative_path,
        })
      ) {
        throw new CheesesError(403, "ROLE_FORBIDDEN", "成员超出本次补跑授权范围，零发送。");
      }
      const { slot, apiKey } = resolveEffectiveModelConfig(
        "discovery",
        consentDeps.security.getAiModelsConfig(),
      );
      const egress = classifyEgress(slot.base_url);
      if (!slot.enabled || (egress === "cloud_api" && (!apiKey || apiKey.length === 0))) {
        throw new CheesesError(422, "VALIDATION_ERROR", "发现模型不可用（未配或缺密钥），零发送。");
      }
      if (oneShotAuthorization.destination === "cloud_api" || egress === "cloud_api") {
        const { access_policy: policy } = consentDeps.store.getAccessPolicyState();
        const decision = evaluatePolicy(
          { kind: "local_owner" },
          "ai.batch_compile",
          {
            kind: "document",
            document_id: doc.document.id,
            relative_path: doc.document.relative_path,
          },
          "cloud_api",
          {
            access_policy: policy,
            ignore_path_prefixes: consentDeps.store
              .getOntology()
              .ignore_paths.map((entry) => entry.path_prefix),
          },
        );
        if (decision.decision !== "allow") {
          throw new CheesesError(403, "ROLE_FORBIDDEN", "成员超出实时白名单，零发送。");
        }
      }
      continue;
    }
    const check = checkConsentForDocument(consentDeps, doc);
    if (!check.ok && check.consentInvalid) {
      throw new CheesesError(403, "ROLE_FORBIDDEN", `自动整理许可已失效：${check.reason}`);
    }
    if (!check.ok) {
      throw new CheesesError(403, "ROLE_FORBIDDEN", `成员不可发送：${check.reason}`);
    }
  }
  // 逐成员实时源复核：排队/送模期间原文改写或观察序号漂移即拦（在途改写零发送零落库）。
  if (verifyMemberSource) {
    for (const unit of input.units) {
      if (!verifyMemberSource(unit)) {
        throw new CheesesError(
          422,
          "EVIDENCE_RANGE_CHANGED",
          "成员原文已改写或观察序号漂移，实时复核失败，零发送。",
        );
      }
    }
  }
}
