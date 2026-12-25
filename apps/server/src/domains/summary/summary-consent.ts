import crypto from "node:crypto";
import {
  type AccessPolicy,
  type AuthContext,
  CheesesError,
  type EnableSummaryConsentRequest,
  type SummaryConsent,
  SummaryConsentSchema,
  type SummaryConsentView,
  SummaryConsentViewSchema,
  assertWriteRole,
} from "@cheeses/shared";
import { isBlacklistedRelPath, matchesIgnorePath } from "../../core/ignore-paths.js";
import type { SummaryConsentFileStore } from "../../core/local-security-summary.js";
import type { LocalSecurityManager } from "../../core/local-security.js";
import { normalizeMemberSourceDirPrefix } from "../../core/member-source-dirs.js";
import { classifyEgress, evaluatePolicy } from "../../core/policy.js";
import type { ReadModelStore, RuntimeDocument } from "../../core/read-model.js";
import { resolveEffectiveModelConfig } from "../ai/index.js";

export interface SummaryConsentDeps {
  readonly store: ReadModelStore;
  readonly localSecurity: LocalSecurityManager;
  readonly consentStore: SummaryConsentFileStore;
  readonly readOnly?: boolean;
  readonly onInvalidated?: () => void;
}

export interface DocumentSummaryAuthResult {
  readonly allowed: boolean;
  readonly reason: string | null;
  readonly modelId: string;
  readonly destination: "local_loopback" | "cloud_api" | null;
}

function computeSummaryModelDigest(baseUrl: string, model: string): string {
  return crypto
    .createHash("sha256")
    .update(`${baseUrl.trim().toLowerCase()}|${model.trim()}`)
    .digest("hex")
    .slice(0, 16);
}

function sameSortedList(a: readonly string[], b: readonly string[]): boolean {
  if (a.length !== b.length) return false;
  const sortedA = [...a].sort();
  const sortedB = [...b].sort();
  return sortedA.every((val, idx) => val === sortedB[idx]);
}

function cloudScopeDrifted(record: SummaryConsent, accessPolicy: AccessPolicy): boolean {
  return (
    !sameSortedList(record.cloud_dir_prefixes, accessPolicy.ai_processing.allowed_dir_prefixes) ||
    !sameSortedList(record.cloud_doc_ids, accessPolicy.ai_processing.allowed_doc_ids)
  );
}

export class SummaryConsentService {
  constructor(private readonly deps: SummaryConsentDeps) {}

  resolveModel() {
    return resolveEffectiveModelConfig("summary", this.deps.localSecurity.getAiModelsConfig());
  }

  getView(): SummaryConsentView {
    const { slot } = this.resolveModel();
    const activeDestination = slot.enabled ? classifyEgress(slot.base_url) : null;
    const activeModel = slot.enabled ? slot.model : null;
    const record = this.deps.consentStore.getConsent();

    if (!record) {
      return SummaryConsentViewSchema.parse({
        enabled: false,
        destination: null,
        endpoint: null,
        model_digest: null,
        granted_at: null,
        local_dir_prefixes: [],
        cloud_dir_prefixes: [],
        cloud_doc_ids: [],
        model_configured: slot.enabled,
        active_destination: activeDestination,
        active_model: activeModel,
        invalidation_reason: null,
      });
    }

    const drift = this.detectDrift(record, slot.enabled, slot.base_url, slot.model);
    if (!this.deps.readOnly && record.enabled && drift !== null) {
      if (drift.kind === "epoch") {
        // 切库代次变更仅作废许可、保留缓存（重开后经内容哈希核验可复用）
        this.deps.consentStore.setConsent({ ...record, enabled: false });
      } else {
        this.deps.consentStore.disable();
        this.deps.onInvalidated?.();
      }
    }
    const effectiveEnabled = record.enabled && drift === null;

    return SummaryConsentViewSchema.parse({
      enabled: effectiveEnabled,
      destination: record.destination,
      endpoint: record.endpoint,
      model_digest: record.model_digest,
      granted_at: record.granted_at,
      local_dir_prefixes: [...record.local_dir_prefixes],
      cloud_dir_prefixes: [...record.cloud_dir_prefixes],
      cloud_doc_ids: [...record.cloud_doc_ids],
      model_configured: slot.enabled,
      active_destination: activeDestination,
      active_model: activeModel,
      invalidation_reason: effectiveEnabled ? null : (drift?.reason ?? null),
    });
  }

  getActiveConsent(): SummaryConsent | null {
    if (!this.getView().enabled) return null;
    const record = this.deps.consentStore.getConsent();
    return record?.enabled ? record : null;
  }

  enable(auth: AuthContext, input?: EnableSummaryConsentRequest): SummaryConsentView {
    assertWriteRole(auth);
    if (auth.system_role !== "owner") {
      throw new CheesesError(403, "ROLE_FORBIDDEN", "仅知识库所有者可开启后台增量摘要许可。");
    }
    const { slot } = this.resolveModel();
    if (!slot.enabled) {
      throw new CheesesError(
        422,
        "VALIDATION_ERROR",
        "尚未配置摘要模型（summary），请先完成模型配置后再开启后台增量摘要。",
      );
    }

    const destination = classifyEgress(slot.base_url);
    const prev = this.deps.consentStore.getConsent();
    let localDirPrefixes: string[] = [];
    let cloudDirPrefixes: string[] = [];
    let cloudDocIds: string[] = [];

    if (destination === "local_loopback") {
      localDirPrefixes = [
        ...new Set((input?.local_dir_prefixes ?? []).map(normalizeMemberSourceDirPrefix)),
      ];
    } else {
      const { access_policy } = this.deps.store.getAccessPolicyState();
      cloudDirPrefixes = [...access_policy.ai_processing.allowed_dir_prefixes];
      cloudDocIds = [...access_policy.ai_processing.allowed_doc_ids];
      if (cloudDirPrefixes.length === 0 && cloudDocIds.length === 0) {
        throw new CheesesError(
          422,
          "VALIDATION_ERROR",
          "云端允许范围为空，无法开启云端增量摘要；请先在「语义编译 → 允许范围」添加目录或文档。",
        );
      }
    }

    const record = SummaryConsentSchema.parse({
      enabled: true,
      destination,
      endpoint: slot.base_url,
      model_digest: computeSummaryModelDigest(slot.base_url, slot.model),
      granted_at: new Date().toISOString(),
      generation: (prev?.generation ?? 0) + 1,
      epoch: this.deps.consentStore.getEpoch(),
      granted_by: auth.user_id,
      granted_account: auth.account_id,
      local_dir_prefixes: localDirPrefixes,
      cloud_dir_prefixes: cloudDirPrefixes,
      cloud_doc_ids: cloudDocIds,
    });
    this.deps.consentStore.setConsent(record);
    return this.getView();
  }

  disable(): SummaryConsentView {
    this.deps.consentStore.disable();
    this.deps.onInvalidated?.();
    return this.getView();
  }

  isDocumentAuthorized(doc: RuntimeDocument): DocumentSummaryAuthResult {
    const view = this.getView();
    const { slot } = this.resolveModel();
    const modelId = slot.model;
    const deny = (reason: string, dest = view.active_destination): DocumentSummaryAuthResult => ({
      allowed: false,
      reason,
      modelId,
      destination: dest,
    });

    if (!view.enabled || !slot.enabled) {
      return deny(view.invalidation_reason ?? "consent_disabled");
    }
    const ignorePaths = this.deps.store.getOntology().ignore_paths;
    if (
      doc.document.mount_status !== "mounted" ||
      doc.document.excluded_by_blacklist ||
      isBlacklistedRelPath(doc.document.relative_path, ignorePaths)
    ) {
      return deny("document_excluded_or_unmounted");
    }

    const consent = this.deps.consentStore.getConsent();
    if (!consent?.enabled) return deny("consent_disabled");

    if (consent.destination === "cloud_api") {
      const { access_policy } = this.deps.store.getAccessPolicyState();
      const target = {
        kind: "document" as const,
        document_id: doc.document.id,
        relative_path: doc.document.relative_path,
      };
      const decision = evaluatePolicy(
        { kind: "local_owner" },
        "ai.batch_compile",
        target,
        "cloud_api",
        {
          access_policy,
          ignore_path_prefixes: ignorePaths.map((entry) => entry.path_prefix),
        },
      );
      const inSnapshot =
        consent.cloud_dir_prefixes.some((p) => matchesIgnorePath(doc.document.relative_path, p)) ||
        consent.cloud_doc_ids.includes(doc.document.id);
      if (decision.decision !== "allow" || !inSnapshot) {
        return deny("cloud_scope_denied", "cloud_api");
      }
      return { allowed: true, reason: null, modelId, destination: "cloud_api" };
    }

    if (consent.local_dir_prefixes.length > 0) {
      const inLocal = consent.local_dir_prefixes.some((p) =>
        matchesIgnorePath(doc.document.relative_path, p),
      );
      if (!inLocal) return deny("local_scope_denied", "local_loopback");
    }
    return { allowed: true, reason: null, modelId, destination: "local_loopback" };
  }

  private detectDrift(
    record: SummaryConsent,
    modelEnabled: boolean,
    baseUrl: string,
    model: string,
  ): { readonly kind: "epoch" | "drift"; readonly reason: string } | null {
    if (!modelEnabled) {
      return { kind: "drift", reason: "摘要模型未配置或已关闭，原增量摘要许可已自动停用。" };
    }
    const activeDest = classifyEgress(baseUrl);
    const activeDigest = computeSummaryModelDigest(baseUrl, model);
    if (
      record.destination !== activeDest ||
      record.endpoint !== baseUrl ||
      record.model_digest !== activeDigest
    ) {
      return {
        kind: "drift",
        reason: "摘要模型或端点配置已变更，原增量摘要许可已失效，须重新确认。",
      };
    }
    if (record.destination === "cloud_api") {
      const { access_policy } = this.deps.store.getAccessPolicyState();
      if (cloudScopeDrifted(record, access_policy)) {
        return { kind: "drift", reason: "云端允许范围已变更，原增量摘要许可已失效，须重新确认。" };
      }
    }
    if (record.epoch !== this.deps.consentStore.getEpoch()) {
      return { kind: "epoch", reason: "切换知识库后原增量摘要许可已失效，须重新确认。" };
    }
    return null;
  }
}
