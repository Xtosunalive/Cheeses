import crypto from "node:crypto";
import {
  type StoredAiModelsConfig,
  type SummaryConsent,
  resolveAiModelSlotFromEnv,
} from "@cheeses/shared";
import type { LocalSecurityManager } from "./local-security.js";
import { classifyEgress } from "./policy.js";

function resolveSummaryModelCandidate(
  nextAiModels: StoredAiModelsConfig,
  env: NodeJS.ProcessEnv = process.env,
): { readonly enabled: boolean; readonly baseUrl: string; readonly model: string } {
  const override = nextAiModels.overrides?.summary;
  if (override && (override.base_url.trim().length > 0 || override.model.trim().length > 0)) {
    const baseUrl = override.base_url.trim();
    const model = override.model.trim();
    return { enabled: baseUrl.length > 0 && model.length > 0, baseUrl, model };
  }
  const def = nextAiModels.default_model;
  if (def && def.base_url.trim().length > 0 && def.model.trim().length > 0) {
    return { enabled: true, baseUrl: def.base_url.trim(), model: def.model.trim() };
  }
  const envSlot = resolveAiModelSlotFromEnv("summary", env);
  return { enabled: envSlot.enabled, baseUrl: envSlot.base_url, model: envSlot.model };
}

/**
 * v3.8 W3（ADR-122 / ADR-128）：后台增量摘要持续许可的文件存取与模型变更联动
 * （镜像 `core/local-security-evidence.ts`，复用 `LocalSecurityManager.persistFile` 0600 原子通道）。
 */
export class SummaryConsentFileStore {
  private onDisabled?: () => void;

  constructor(
    private readonly security: LocalSecurityManager,
    onDisabled?: () => void,
  ) {
    this.onDisabled = onDisabled;
  }

  setOnDisabled(cb: () => void): void {
    this.onDisabled = cb;
  }

  getEpoch(): number {
    return this.security.getSecurityFile().summary_consent_epoch ?? 0;
  }

  bumpEpoch(): number {
    const current = this.security.getSecurityFile();
    const next = (current.summary_consent_epoch ?? 0) + 1;
    const record = current.summary_auto_generate;
    // 切库代次变更仅作废许可（要求重新确认），保留 passage_summaries 缓存以供重新开启后按内容哈希复用
    const nextFile = record?.enabled
      ? {
          ...current,
          summary_consent_epoch: next,
          summary_auto_generate: { ...record, enabled: false },
        }
      : { ...current, summary_consent_epoch: next };
    this.security.persistFile(nextFile);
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
    if (record?.enabled) {
      this.setConsent({ ...record, enabled: false });
      this.onDisabled?.();
    }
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
    const { enabled, baseUrl, model } = resolveSummaryModelCandidate(nextAiModels);
    if (!enabled) {
      this.disable();
      return;
    }
    const digest = crypto
      .createHash("sha256")
      .update(`${baseUrl.toLowerCase()}|${model}`)
      .digest("hex")
      .slice(0, 16);
    const destination = classifyEgress(baseUrl);
    if (
      consent.endpoint !== baseUrl ||
      consent.model_digest !== digest ||
      consent.destination !== destination
    ) {
      this.disable();
    }
  }
}
