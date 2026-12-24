import crypto from "node:crypto";
import type { StoredAiModelsConfig, SummaryConsent } from "@cheeses/shared";
import type { LocalSecurityManager } from "./local-security.js";

/**
 * v3.8 W3（ADR-122 / ADR-128）：后台增量摘要持续许可的文件存取与模型变更联动
 * （镜像 `core/local-security-evidence.ts`，复用 `LocalSecurityManager.persistFile` 0600 原子通道）。
 */
export class SummaryConsentFileStore {
  constructor(private readonly security: LocalSecurityManager) {}

  getEpoch(): number {
    return this.security.getSecurityFile().summary_consent_epoch ?? 0;
  }

  bumpEpoch(): number {
    const next = this.getEpoch() + 1;
    this.security.persistFile({ ...this.security.getSecurityFile(), summary_consent_epoch: next });
    return next;
  }

  getConsent(): SummaryConsent | null {
    return this.security.getSecurityFile().summary_auto_generate ?? null;
  }

  setConsent(record: SummaryConsent | null): void {
    const current = this.security.getSecurityFile();
    if (record === null) {
      const { summary_auto_generate: _removed, ...rest } = current;
      void _removed;
      this.security.persistFile(rest);
      return;
    }
    this.security.persistFile({ ...current, summary_auto_generate: record });
  }

  disable(): void {
    const record = this.getConsent();
    if (record?.enabled) this.setConsent({ ...record, enabled: false });
  }

  invalidateOnCloudScopeChange(current: {
    readonly allowed_dir_prefixes: readonly string[];
    readonly allowed_doc_ids: readonly string[];
  }): void {
    const consent = this.getConsent();
    if (!consent?.enabled || consent.destination !== "cloud_api") return;
    const grantedPrefixes = [...consent.cloud_dir_prefixes].sort().join("|");
    const grantedDocs = [...consent.cloud_doc_ids].sort().join("|");
    const currentPrefixes = [...current.allowed_dir_prefixes].sort().join("|");
    const currentDocs = [...current.allowed_doc_ids].sort().join("|");
    if (grantedPrefixes !== currentPrefixes || grantedDocs !== currentDocs) {
      this.disable();
    }
  }

  invalidateConsentOnModelChange(nextAiModels: StoredAiModelsConfig): void {
    const consent = this.getConsent();
    if (!consent?.enabled) return;
    const override = nextAiModels.overrides?.summary;
    const effective =
      override && (override.base_url.trim().length > 0 || override.model.trim().length > 0)
        ? override
        : nextAiModels.default_model;
    const baseUrl = (effective?.base_url ?? "").trim();
    const model = (effective?.model ?? "").trim();
    const digest = crypto
      .createHash("sha256")
      .update(`${baseUrl.toLowerCase()}|${model}`)
      .digest("hex")
      .slice(0, 16);
    const destination = isLoopbackBaseUrl(baseUrl) ? "local_loopback" : "cloud_api";
    if (
      consent.endpoint !== baseUrl ||
      consent.model_digest !== digest ||
      consent.destination !== destination
    ) {
      this.disable();
    }
  }
}

/** 与 core/policy.classifyEgress 同口径的极简回环判定（core 内联，避免跨层导入）。 */
function isLoopbackBaseUrl(baseUrl: string): boolean {
  try {
    const hostname = new URL(baseUrl).hostname.toLowerCase();
    return hostname === "127.0.0.1" || hostname === "localhost" || hostname === "::1";
  } catch {
    return false;
  }
}
