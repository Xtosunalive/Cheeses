import crypto from "node:crypto";
import type { EvidenceOrganizeConsent, StoredAiModelsConfig } from "@cheeses/shared";
import type { LocalSecurityManager } from "./local-security.js";

/**
 * v3.7 W3（ADR-122）：自动整理持续许可的文件存取与模型变更联动（自
 * `core/local-security.ts` 拆出以守单文件 400 行红线）。
 * - 仍走 LocalSecurityManager 的 `persistFile` 原子 0600 通道（缓存一致，零新文件）；
 * - 许可记录缺失即默认关；`updateAiModels` 后调用 {@link invalidateConsentOnModelChange}
 *   —— 有效发现模型的端点（含大小写路径）、模型摘要或去向任一变化即持久作废
 *   （A→B→A 回设旧模型也不复活，须重新允许）。
 */

export class EvidenceConsentFileStore {
  constructor(private readonly security: LocalSecurityManager) {}

  /** 当前库运行态代次（缺省 0；切库时由组合根前移，初始启动不前移）。 */
  getEpoch(): number {
    return this.security.getSecurityFile().evidence_consent_epoch ?? 0;
  }

  /** 切库后运行态代次前移并持久化（A→B→A 回到原库同样前移，旧许可一律失效）。 */
  bumpEpoch(): number {
    const next = this.getEpoch() + 1;
    this.security.persistFile({ ...this.security.getSecurityFile(), evidence_consent_epoch: next });
    return next;
  }

  /** 读取持续许可记录（未开启返回 null；撤销保留记录仅 enabled=false）。 */
  getConsent(): EvidenceOrganizeConsent | null {
    return this.security.getSecurityFile().evidence_auto_organize ?? null;
  }

  /** 原子写入/清除持续许可（null 即整字段移除；写入经 shared Schema 自校验 0600 落盘）。 */
  setConsent(record: EvidenceOrganizeConsent | null): void {
    const current = this.security.getSecurityFile();
    if (record === null) {
      const { evidence_auto_organize: _removed, ...rest } = current;
      void _removed;
      this.security.persistFile(rest);
      return;
    }
    this.security.persistFile({ ...current, evidence_auto_organize: record });
  }

  /** 持久写停（保留原记录仅 enabled=false，供审计与设置回执原因）。 */
  disable(): void {
    const record = this.getConsent();
    if (record?.enabled) this.setConsent({ ...record, enabled: false });
  }

  /**
   * 云端允许范围保存即核对：**收缩或扩大**任一变化（与授权快照不一致）→ 持久作废
   * （恢复旧快照范围也不复活，须重新允许；复现负例：甲乙 → 乙 → 甲乙 仍失效）。
   */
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

  /**
   * 模型配置更新后的许可联动：与授权时的端点/模型摘要/去向比对，任一变化即持久作废。
   * 解析口径与 `resolveEffectiveModelConfig` 一致（discovery 覆盖优先，其次默认模型）。
   */
  invalidateConsentOnModelChange(nextAiModels: StoredAiModelsConfig): void {
    const consent = this.getConsent();
    if (!consent?.enabled) return;
    const override = nextAiModels.overrides?.discovery;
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
