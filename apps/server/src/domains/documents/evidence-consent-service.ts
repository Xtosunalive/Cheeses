import {
  type AuthContext,
  CheesesError,
  type EvidenceOrganizeConsent,
  type EvidenceOrganizeDestination,
  type EvidenceOrganizeStatus,
} from "@cheeses/shared";
import type { LocalSecurityManager } from "../../core/local-security.js";
import { normalizeMemberSourceDirPrefix } from "../../core/member-source-dirs.js";
import { classifyEgress } from "../../core/policy.js";
import type { ReadModelStore } from "../../core/read-model.js";
import { computeDiscoveryModelFingerprint, resolveEffectiveModelConfig } from "../ai/index.js";
import {
  type EvidenceConsentDeps,
  type OneShotAuthorization,
  createOneShotAuthorization as createOneShotAuthorizationFn,
  requireActualOwner,
} from "./evidence-one-shot.js";
import { createPrincipalResolver } from "./evidence-one-shot.js";

/**
 * v3.7 W3（ADR-122 / AC-R13-07 / UI-R13-01 后端真身）：自动整理新笔记持续许可服务。
 * - 许可存 `.cheeses/local-security.json` 可选字段（缺失默认关），沿用 0600 原子更新；
 *   不加表/文件/迁移，不存 ontology 或任何公开注册表；
 * - 授权人必须为**实际 Owner**；后台按 auth-principal 重新解析账号与 user id 并核
 *   停用（undefined actor 一律不通行）；`disabled_local_only` 沿用既有有效本人；
 * - 许可绑定：库实例、本人、目的地（实际端点含大小写路径 + 模型摘要）、许可代次与
 *   库运行态代次（切库即失效）；本机独立规范目录前缀；云端授权快照（保存时任何
 *   变动——扩大或收缩——即持久作废）；
 * - 无模型、缺密钥、空范围、单次授权、仅白名单、本机回环均**不等于**持续许可；
 * - 单次补跑走一次性内存授权（真身 `evidence-one-shot.ts`），绝不取持续许可代替；
 *   授权账号/模型/范围失配即持久写停，排队与在途任务按代次与状态戳一律失效。
 */

/** 许可失效且属硬性失配（模型/去向/账号/切库/范围变动）：持久写停，旧任务一律失效。 */
function persistInvalidation(deps: EvidenceConsentDeps, record: EvidenceOrganizeConsent): void {
  deps.security.setEvidenceOrganizeConsent({ ...record, enabled: false });
}

/** 后台重查入口（送模前/重试前/排队/落库前共用）：通过返回 ok，否则给出脱敏原因。 */
export function verifyEvidenceConsent(
  deps: EvidenceConsentDeps,
  input: {
    readonly destination: EvidenceOrganizeDestination;
    readonly endpoint: string;
    readonly modelDigest: string;
  },
): { ok: boolean; reason: string } {
  const record = deps.security.getEvidenceOrganizeConsent();
  if (!record || !record.enabled) {
    return {
      ok: false,
      reason: record && !record.enabled ? "已撤销自动整理许可" : "未开启自动整理",
    };
  }
  // 切库（含 A→B→A）：运行态代次前移即失效，持久写停。
  if (record.epoch !== deps.security.getEvidenceConsentEpoch()) {
    persistInvalidation(deps, record);
    return { ok: false, reason: "切换知识库后原许可已失效，须重新允许" };
  }
  // 去向与模型摘要（实际端点含大小写路径）逐字核对；失配持久写停（换模型持久作废）。
  if (record.destination !== input.destination) {
    persistInvalidation(deps, record);
    return { ok: false, reason: "模型去向已变化，原许可失效，须重新允许" };
  }
  if (record.endpoint !== input.endpoint || record.model_digest !== input.modelDigest) {
    persistInvalidation(deps, record);
    return { ok: false, reason: "模型配置已更新，原许可失效，须重新允许" };
  }
  // 授权账号后台重解析：真实账号必须仍为活跃 Owner 且 user_id 一致；local-only 沿用本人。
  if (record.granted_account !== "local-owner") {
    const resolved = deps.resolvePrincipal(record.granted_account);
    if (!resolved || resolved.user_id !== record.granted_by || resolved.system_role !== "owner") {
      persistInvalidation(deps, record);
      return { ok: false, reason: "授权账号已停用或归属变化，原许可失效" };
    }
  }
  // 云端允许范围保存即核对：授权快照与当前快照不一致（扩大或收缩）→ 失效须重新允许；
  // 单个候选范围外只跳过该候选（docInConsentScope），绝不据此作废整库许可。
  if (record.destination === "cloud_api") {
    const { access_policy: current } = deps.store.getAccessPolicyState();
    const grantedPrefixes = [...record.cloud_dir_prefixes].sort().join("|");
    const grantedDocs = [...record.cloud_doc_ids].sort().join("|");
    const currentPrefixes = [...current.ai_processing.allowed_dir_prefixes].sort().join("|");
    const currentDocs = [...current.ai_processing.allowed_doc_ids].sort().join("|");
    if (grantedPrefixes !== currentPrefixes || grantedDocs !== currentDocs) {
      persistInvalidation(deps, record);
      return { ok: false, reason: "允许范围已变动（扩大或收缩），原许可失效，须重新允许" };
    }
  }
  return { ok: true, reason: "" };
}

function toStatusView(
  deps: EvidenceConsentDeps,
  record: EvidenceOrganizeConsent | null,
  verify: { ok: boolean; reason: string } | null,
): EvidenceOrganizeStatus {
  const epoch = deps.security.getEvidenceConsentEpoch();
  if (!record) {
    return {
      enabled: false,
      valid: false,
      status_reason: "未开启自动整理",
      destination: null,
      endpoint: null,
      model_digest: null,
      generation: null,
      granted_at: null,
      epoch,
      consent_epoch: epoch,
      local_dir_prefixes: [],
      cloud_dir_prefixes: [],
      cloud_doc_ids_count: 0,
      granted_by: null,
    };
  }
  return {
    enabled: record.enabled,
    valid: verify?.ok ?? false,
    status_reason: record.enabled ? (verify?.reason ?? "") : "已撤销自动整理许可",
    destination: record.destination,
    endpoint: record.endpoint,
    model_digest: record.model_digest,
    generation: record.generation,
    granted_at: record.granted_at,
    epoch: record.epoch,
    consent_epoch: epoch,
    local_dir_prefixes: [...record.local_dir_prefixes],
    cloud_dir_prefixes: [...record.cloud_dir_prefixes],
    cloud_doc_ids_count: record.cloud_doc_ids.length,
    granted_by: record.granted_by,
  };
}

export class EvidenceConsentService {
  constructor(private readonly deps: EvidenceConsentDeps) {}

  /** 脱敏状态回执（设置页；随查询做实时核对并按需持久写停）。 */
  getStatus(): EvidenceOrganizeStatus {
    const record = this.deps.security.getEvidenceOrganizeConsent();
    let verify: { ok: boolean; reason: string } | null = null;
    if (record?.enabled) {
      const slot = resolveEffectiveModelConfig("discovery", this.deps.security.getAiModelsConfig());
      const loopback = classifyEgress(slot.slot.base_url) === "local_loopback";
      // 本机回环模型无密钥属正常形态；云端缺密钥才判不完整。
      const keyOk = loopback || (slot.apiKey?.length ?? 0) > 0;
      if (slot.slot.enabled && keyOk) {
        verify = verifyEvidenceConsent(this.deps, {
          destination: classifyEgress(slot.slot.base_url),
          endpoint: slot.slot.base_url,
          modelDigest: computeDiscoveryModelFingerprint(slot.slot),
        });
      } else if (!slot.slot.enabled) {
        verify = { ok: false, reason: "发现模型未配置" };
      } else {
        verify = { ok: false, reason: "发现模型密钥缺失" };
      }
    }
    return toStatusView(this.deps, record, verify);
  }

  /**
   * 本人显式开启：实际 Owner + 已配模型 + 去向一致 + 非空范围；空范围、未配模型、
   * 单次授权、仅白名单、本机回环直通均不构成持续许可。
   */
  enable(
    auth: AuthContext,
    input: { destination: EvidenceOrganizeDestination; local_dir_prefixes?: readonly string[] },
  ): EvidenceOrganizeStatus {
    const owner = requireActualOwner(this.deps, auth);
    // fix4：启用推进失效计数（在途单次授权旧批丢弃）。
    this.deps.security.bumpEvidenceInvalidation();
    const accountId = owner.accountId;
    const { slot, apiKey } = resolveEffectiveModelConfig(
      "discovery",
      this.deps.security.getAiModelsConfig(),
    );
    if (!slot.enabled) {
      throw new CheesesError(
        422,
        "VALIDATION_ERROR",
        "尚未配置发现模型，请先在「设置 → 模型」完成配置后再开启自动整理。",
      );
    }
    const egress = classifyEgress(slot.base_url);
    if (egress !== input.destination) {
      throw new CheesesError(
        422,
        "VALIDATION_ERROR",
        "请求的去向与当前模型实际去向不一致；请先调整模型配置，再按当前去向重新允许。",
      );
    }
    // 云端缺密钥不能开启（复用实际模型完整性检查）。
    if (input.destination === "cloud_api" && (!apiKey || apiKey.length === 0)) {
      throw new CheesesError(
        422,
        "VALIDATION_ERROR",
        "云端模型缺少密钥，不能开启自动整理；请先在「设置 → 模型」补全密钥。",
      );
    }
    const now = this.deps.now?.() ?? new Date().toISOString();
    const prev = this.deps.security.getEvidenceOrganizeConsent();
    if (input.destination === "local_loopback") {
      const prefixes = [
        ...new Set((input.local_dir_prefixes ?? []).map(normalizeMemberSourceDirPrefix)),
      ].filter((prefix) => prefix.length > 0);
      if (prefixes.length === 0) {
        throw new CheesesError(422, "VALIDATION_ERROR", "本机范围不能为空，请先选择本机目录。");
      }
      this.deps.security.setEvidenceOrganizeConsent({
        enabled: true,
        destination: egress,
        endpoint: slot.base_url,
        model_digest: computeDiscoveryModelFingerprint(slot),
        granted_at: now,
        generation: (prev?.generation ?? 0) + 1,
        epoch: this.deps.security.getEvidenceConsentEpoch(),
        granted_by: owner.user_id,
        granted_account: accountId,
        local_dir_prefixes: prefixes,
        cloud_dir_prefixes: [],
        cloud_doc_ids: [],
      });
      return this.getStatus();
    }
    // 云端：取当前允许范围快照（空范围不能开；保存时任何变动即持久作废）。
    const { access_policy: snapshot } = this.deps.store.getAccessPolicyState();
    const dirPrefixes = [...snapshot.ai_processing.allowed_dir_prefixes];
    const docIds = [...snapshot.ai_processing.allowed_doc_ids];
    if (dirPrefixes.length === 0 && docIds.length === 0) {
      throw new CheesesError(
        422,
        "VALIDATION_ERROR",
        "云端允许范围为空，不能开启自动整理；请先在「语义编译 → 允许范围」加入目录。",
      );
    }
    this.deps.security.setEvidenceOrganizeConsent({
      enabled: true,
      destination: egress,
      endpoint: slot.base_url,
      model_digest: computeDiscoveryModelFingerprint(slot),
      granted_at: now,
      generation: (prev?.generation ?? 0) + 1,
      epoch: this.deps.security.getEvidenceConsentEpoch(),
      granted_by: owner.user_id,
      granted_account: accountId,
      local_dir_prefixes: [],
      cloud_dir_prefixes: dirPrefixes,
      cloud_doc_ids: docIds,
    });
    return this.getStatus();
  }

  /**
   * 本人显式撤销：保留原记录仅置 enabled=false 并**代次前移**（任何撤销——含从未
   * 开启/已撤销再撤销——都使命状状态变化，单次补跑旧批按 consentStamp 丢弃；
   * fix3 `disableNew` 负例回归覆盖；重开生成更新代次）。
   */
  disable(auth: AuthContext): EvidenceOrganizeStatus {
    requireActualOwner(this.deps, auth);
    // fix4：撤销推进失效计数（无记录/已撤销也 ++，单次授权旧批一律丢弃）。
    this.deps.security.bumpEvidenceInvalidation();
    const prev = this.deps.security.getEvidenceOrganizeConsent();
    const nextGeneration = (prev?.generation ?? 0) + 1;
    if (prev) {
      this.deps.security.setEvidenceOrganizeConsent({
        ...prev,
        enabled: false,
        generation: nextGeneration,
      });
      return this.getStatus();
    }
    // 无持续许可：写墓碑（去向取当前模型实际去向；代次前移使命状状态变化）。
    const { slot } = resolveEffectiveModelConfig(
      "discovery",
      this.deps.security.getAiModelsConfig(),
    );
    this.deps.security.setEvidenceOrganizeConsent({
      enabled: false,
      destination: classifyEgress(slot.base_url),
      endpoint: slot.base_url,
      model_digest: computeDiscoveryModelFingerprint(slot),
      granted_at: this.deps.now?.() ?? new Date().toISOString(),
      generation: nextGeneration,
      epoch: this.deps.security.getEvidenceConsentEpoch(),
      granted_by: "local-owner",
      granted_account: "local-owner",
      local_dir_prefixes: [],
      cloud_dir_prefixes: [],
      cloud_doc_ids: [],
    });
    return this.getStatus();
  }

  /** 后台/重查用：当前许可代次（未开启为 0）；排队与在途任务按代次核对。 */
  currentGeneration(): number {
    return this.deps.security.getEvidenceOrganizeConsent()?.generation ?? 0;
  }

  /**
   * 单次明确补跑的一次性内存授权（真实 Owner + 显式范围；不落盘、不建持久许可，
   * 撤销/代次变化后旧批丢弃——真身 `evidence-one-shot.ts`，本方法仅委托）。
   */
  createOneShotAuthorization(
    auth: AuthContext,
    input: { destination: EvidenceOrganizeDestination; local_dir_prefixes?: readonly string[] },
  ): OneShotAuthorization {
    return createOneShotAuthorizationFn(this.deps, auth, input);
  }
}

export { createPrincipalResolver, currentConsentStamp } from "./evidence-one-shot.js";
export type { EvidenceConsentDeps, OneShotAuthorization } from "./evidence-one-shot.js";
