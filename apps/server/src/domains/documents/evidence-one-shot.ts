import {
  type AuthContext,
  CheesesError,
  type EvidenceOrganizeConsent,
  type EvidenceOrganizeDestination,
  LOCAL_OWNER_AUTH_CONTEXT,
} from "@cheeses/shared";
import { resolveActivePrincipalByAccountId } from "../../core/auth-principal.js";
import type { CollabSqliteEngine } from "../../core/collab-sqlite-ops.js";
import type { LocalSecurityManager } from "../../core/local-security.js";
import { normalizeMemberSourceDirPrefix } from "../../core/member-source-dirs.js";
import { classifyEgress } from "../../core/policy.js";
import type { ReadModelStore } from "../../core/read-model.js";
import { computeDiscoveryModelFingerprint, resolveEffectiveModelConfig } from "../ai/index.js";

/**
 * v3.7 W3 单次明确补跑的一次性内存授权与许可范围谓词（自许可服务拆出以守单文件
 * 红线；ADR-122 / UI-R9-02「本次明确授权内补跑，不能据此开启以后自动运行」）：
 * - **不落盘、不建持久许可**：Owner 显式指定去向与范围；云端取当前白名单为上限
 *   （显式子集不得扩大）；本机显式目录前缀非空（绝不提供默认全库范围）；
 * - `consentStamp` 捕获创建时的许可状态（代次+启用态）：撤销/重开/代次变化后持有
 *   旧戳的旧批一律丢弃（发送前与落库前都核对，绝不取持续许可代替本对象）；
 * - 授权人必须为**实际 Owner**（`requireLocalOwner` 放行的普通成员在此被拒；
 *   undefined actor 拒绝；真实账号经 auth-principal 重新解析并核停用）。
 */

/** 已解析授权人事实（后台重查注入；null = 账号不存在或已停用）。 */
export interface ResolvedOwnerFact {
  readonly user_id: string;
  readonly system_role: string;
}

export interface EvidenceConsentDeps {
  readonly security: LocalSecurityManager;
  readonly store: ReadModelStore;
  readonly collab: CollabSqliteEngine;
  /** 后台账号重解析（组合根注入 resolveActivePrincipalByAccountId 口径；停用返回 null）。 */
  readonly resolvePrincipal: (accountId: string) => ResolvedOwnerFact | null;
  /** 当前认证模式（local_only 下 LOCAL_OWNER 即有效本人）。 */
  readonly isLocalOnlyMode: () => boolean;
  readonly now?: () => string;
}

/** 一次性内存授权（单次明确补跑；不落盘、不建持久许可）。 */
export interface OneShotAuthorization {
  readonly destination: EvidenceOrganizeDestination;
  /** 创建时的实际端点（含大小写路径；发送/落库前与当前模型逐字比对）。 */
  readonly endpoint: string;
  /** 创建时的模型摘要（切换模型即旧批丢弃，含本机↔云端去向互换）。 */
  readonly modelDigest: string;
  readonly localDirPrefixes: readonly string[];
  readonly cloudDirPrefixes: readonly string[];
  readonly cloudDocIds: readonly string[];
  /** 创建时的云端白名单快照串（任何变化即旧批丢弃，即便改回）。 */
  readonly cloudScopeStamp: string;
  readonly grantedBy: string;
  readonly grantedAccount: string;
  /** 创建时的许可状态戳（generation+启用态；变化即旧批丢弃）。 */
  readonly consentStamp: string;
  /**
   * fix4：创建时本库单次许可失效计数（撤销/启用/模型更新/白名单保存/切库/运行态
   * 关闭均 ++；进程内存单调递增）——排队、发送、落库前核对，不等即旧批丢弃。
   */
  readonly invalidationStamp: number;
}

/** 许可状态戳（generation+启用态）；单次补跑旧批按它丢弃。 */
export function currentConsentStamp(deps: EvidenceConsentDeps): string {
  const record = deps.security.getEvidenceOrganizeConsent();
  return `${record?.generation ?? 0}:${record?.enabled === false ? "revoked" : "active"}`;
}

/** 纯谓词：单个文档是否仍在授权范围内（范围外候选跳过该文档，绝不据此作废整库许可）。 */
export function docInConsentScope(
  record: EvidenceOrganizeConsent,
  doc: { readonly documentId: string; readonly relativePath: string },
): boolean {
  if (record.destination === "local_loopback") {
    return record.local_dir_prefixes.some((prefix) =>
      doc.relativePath.startsWith(normalizeMemberSourceDirPrefix(prefix)),
    );
  }
  return (
    record.cloud_dir_prefixes.some((prefix) => doc.relativePath.startsWith(prefix)) ||
    record.cloud_doc_ids.includes(doc.documentId)
  );
}

/** 纯谓词：文档是否落在一次性授权范围内。 */
export function docInOneShotAuthorizationScope(
  authorization: OneShotAuthorization,
  doc: { readonly documentId: string; readonly relativePath: string },
): boolean {
  if (authorization.destination === "local_loopback") {
    return authorization.localDirPrefixes.some((prefix) => doc.relativePath.startsWith(prefix));
  }
  return (
    authorization.cloudDirPrefixes.some((prefix) => doc.relativePath.startsWith(prefix)) ||
    authorization.cloudDocIds.includes(doc.documentId)
  );
}

/** 实际 Owner 校验：真实账号模式按库账簿重新解析并要求 system_role=owner；undefined 拒绝。 */
export function requireActualOwner(
  deps: EvidenceConsentDeps,
  auth: AuthContext,
): ResolvedOwnerFact & { readonly accountId: string } {
  if (auth === undefined || auth === null || auth.kind !== "user") {
    throw new CheesesError(403, "ROLE_FORBIDDEN", "自动整理许可仅限本人（Owner）操作。");
  }
  const accountId = auth.account_id;
  if (accountId === LOCAL_OWNER_AUTH_CONTEXT.account_id && deps.isLocalOnlyMode()) {
    return { user_id: auth.user_id, system_role: auth.system_role, accountId };
  }
  const resolved = deps.resolvePrincipal(accountId);
  if (!resolved || resolved.user_id !== auth.user_id || resolved.system_role !== "owner") {
    throw new CheesesError(403, "ROLE_FORBIDDEN", "自动整理许可仅限本库实际所有者（Owner）操作。");
  }
  return { ...resolved, accountId };
}

/** 组合根注入的账号重解析缺省实现（真实账簿口径；local-only 下账号不存在返回 null）。 */
export function createPrincipalResolver(collab: CollabSqliteEngine) {
  return (accountId: string): ResolvedOwnerFact | null => {
    const resolved = resolveActivePrincipalByAccountId(collab.db, accountId, () => []);
    if (!resolved) return null;
    return { user_id: resolved.user.user_id, system_role: resolved.account.system_role };
  };
}

/**
 * 创建一次性内存授权：模型已配、去向与实际一致、云端密钥在位（复用实际模型完整性
 * 检查）；本机显式前缀非空；云端取当前白名单为上限（空范围拒绝，子集不得扩大）。
 */
export function createOneShotAuthorization(
  deps: EvidenceConsentDeps,
  auth: AuthContext,
  input: { destination: EvidenceOrganizeDestination; local_dir_prefixes?: readonly string[] },
): OneShotAuthorization {
  const owner = requireActualOwner(deps, auth);
  const { slot, apiKey } = resolveEffectiveModelConfig(
    "discovery",
    deps.security.getAiModelsConfig(),
  );
  if (!slot.enabled) {
    throw new CheesesError(
      422,
      "VALIDATION_ERROR",
      "尚未配置发现模型，请先在「设置 → 模型」完成配置后再补跑。",
    );
  }
  const egress = classifyEgress(slot.base_url);
  if (egress !== input.destination) {
    throw new CheesesError(
      422,
      "VALIDATION_ERROR",
      "请求的去向与当前模型实际去向不一致；请按当前去向发起补跑。",
    );
  }
  if (input.destination === "cloud_api" && (!apiKey || apiKey.length === 0)) {
    throw new CheesesError(
      422,
      "VALIDATION_ERROR",
      "云端模型缺少密钥，不能补跑；请先在「设置 → 模型」补全密钥。",
    );
  }
  const endpoint = slot.base_url;
  const modelDigest = computeDiscoveryModelFingerprint(slot);
  const { access_policy: scopeNow } = deps.store.getAccessPolicyState();
  const cloudScopeStamp = `${[...scopeNow.ai_processing.allowed_dir_prefixes].sort().join("|")}|${[
    ...scopeNow.ai_processing.allowed_doc_ids,
  ]
    .sort()
    .join("|")}`;
  if (input.destination === "local_loopback") {
    const prefixes = [
      ...new Set((input.local_dir_prefixes ?? []).map(normalizeMemberSourceDirPrefix)),
    ].filter((prefix) => prefix.length > 0);
    if (prefixes.length === 0) {
      throw new CheesesError(
        422,
        "VALIDATION_ERROR",
        "补跑范围不能为空：请显式指定本机目录（不提供默认全库范围）。",
      );
    }
    return {
      destination: egress,
      endpoint,
      modelDigest,
      localDirPrefixes: prefixes,
      cloudDirPrefixes: [],
      cloudDocIds: [],
      cloudScopeStamp,
      grantedBy: owner.user_id,
      grantedAccount: owner.accountId,
      consentStamp: currentConsentStamp(deps),
      invalidationStamp: deps.security.getEvidenceInvalidationCounter(),
    };
  }
  // 云端：当前白名单为上限（显式子集不得扩大；空白名单拒绝）。
  const { access_policy: snapshot } = deps.store.getAccessPolicyState();
  const dirPrefixes = [...snapshot.ai_processing.allowed_dir_prefixes];
  const docIds = [...snapshot.ai_processing.allowed_doc_ids];
  if (dirPrefixes.length === 0 && docIds.length === 0) {
    throw new CheesesError(
      422,
      "VALIDATION_ERROR",
      "云端允许范围为空，不能补跑；请先在「语义编译 → 允许范围」加入目录。",
    );
  }
  return {
    destination: egress,
    endpoint,
    modelDigest,
    localDirPrefixes: [],
    cloudDirPrefixes: dirPrefixes,
    cloudDocIds: docIds,
    cloudScopeStamp,
    grantedBy: owner.user_id,
    grantedAccount: owner.accountId,
    consentStamp: currentConsentStamp(deps),
    invalidationStamp: deps.security.getEvidenceInvalidationCounter(),
  };
}
