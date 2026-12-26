import {
  type AccessPolicy,
  type AuthContext,
  CheesesError,
  DEFAULT_DOMAIN_ID,
  type GetAccessPolicyResponse,
  type OntologyFile,
  type UpdateAccessPolicyRequest,
  type UpdateAccessPolicyResponse,
  assertWriteRole,
} from "@cheeses/shared";
import type { CommandService } from "../../core/command.js";
import { loadOntologyFile } from "../../core/loader-truth.js";
import {
  normalizePassageExposurePrefixes,
  resolvePassageExposurePolicy,
} from "../../core/passage-exposure.js";
import type { ReadModelStore } from "../../core/read-model.js";

/**
 * v1.3 独立访问策略服务（ADR-073，契约 07 §2.1/§2.2 `GET|PATCH /api/settings/access-policy`；v3.10 ADR-132 废止 `ai_processing` 写入）：
 * - GET：返回生效态 `access_policy`（旧库经内存保守派生）+ `migrated_from_legacy` 标记；
 * - PATCH：`LocalOwner + Zod .strict() + Command` 关卡——VAL-07 校验（`mcp_exposure.
 *   allowed_domain_ids` 仅允许已存在的**非默认自定义域**；`passage_exposure` 前缀校验）→
 *   原子写 `ontology.yaml`（保留旧库已有 `ai_processing` 不作改写；同一原子写内完成旧库
 *   `domain.ai_accessible` 升级清理，不递增 ontology_version——契约 06 §四不把策略修改列为 +1 触发项）
 *   → 同事务重算 `documents.ai_batch_allowed` 与 `concepts.mcp_accessible` 两张派生门禁列。
 * 部分更新语义：提供的子块内**逐字段合并**（未提供的子块与字段保持不变）。
 */
export class AccessPolicyService {
  private readonly store: ReadModelStore;
  private readonly command: CommandService;

  constructor(store: ReadModelStore, command: CommandService) {
    this.store = store;
    this.command = command;
  }

  /** `GET /api/settings/access-policy`：生效态策略 + 旧库派生标记 + 当前本体版本。 */
  getAccessPolicy(): GetAccessPolicyResponse {
    const state = this.store.getAccessPolicyState();
    return {
      access_policy: state.access_policy,
      migrated_from_legacy: state.migrated_from_legacy,
      ontology_version: this.store.getMeta().currentOntologyVersion,
    };
  }

  /**
   * `PATCH /api/settings/access-policy`：VAL-07 校验 + 原子升级写盘 + 同事务派生门禁列重算。
   */
  async updateAccessPolicy(
    input: UpdateAccessPolicyRequest,
    auth: AuthContext,
  ): Promise<UpdateAccessPolicyResponse> {
    assertLocalOwner(auth);
    const nextOntology = await this.command.enqueue(async () => {
      const loaded = loadOntologyFile(this.command.libraryRealDir);
      const current: OntologyFile = loaded.exists ? loaded.file : this.store.getOntology();
      const currentPolicy = this.store.getAccessPolicyState().access_policy;

      let nextPassageExposure = currentPolicy.passage_exposure;
      if (input.passage_exposure !== undefined) {
        const prev = resolvePassageExposurePolicy(currentPolicy);
        nextPassageExposure = {
          enabled: input.passage_exposure.enabled ?? prev.enabled,
          allowed_dir_prefixes:
            input.passage_exposure.allowed_dir_prefixes !== undefined
              ? normalizePassageExposurePrefixes(input.passage_exposure.allowed_dir_prefixes)
              : [...prev.allowed_dir_prefixes],
        };
      }

      const merged: AccessPolicy = {
        ai_processing: currentPolicy.ai_processing,
        mcp_exposure: {
          allowed_domain_ids:
            input.mcp_exposure?.allowed_domain_ids !== undefined
              ? dedupeValues(input.mcp_exposure.allowed_domain_ids)
              : currentPolicy.mcp_exposure.allowed_domain_ids,
        },
        ...(nextPassageExposure !== undefined ? { passage_exposure: nextPassageExposure } : {}),
      };

      // VAL-07：MCP 开放域仅允许已存在的非默认自定义域
      const domainById = new Map(
        this.store.getOntology().domains.map((domain) => [domain.id, domain]),
      );
      for (const domainId of merged.mcp_exposure.allowed_domain_ids) {
        const domain = domainById.get(domainId);
        if (!domain) {
          throw new CheesesError(
            422,
            "VALIDATION_ERROR",
            "MCP 开放范围引用了不存在的知识域，请刷新后重试。",
            {
              details: [
                {
                  rule: "VAL-07",
                  field: "mcp_exposure.allowed_domain_ids",
                  message: `未知知识域 "${domainId}"`,
                },
              ],
              remediation: "仅可勾选「设置 → 知识域」中已存在的自定义知识域。",
            },
          );
        }
        if (domainId === DEFAULT_DOMAIN_ID) {
          throw new CheesesError(
            422,
            "VALIDATION_ERROR",
            "默认知识域不可对 MCP 开放（默认域不再承担安全防火墙，也不得充当暴露面）。",
            {
              details: [
                {
                  rule: "VAL-07",
                  field: "mcp_exposure.allowed_domain_ids",
                  message: "默认域禁止开放",
                },
              ],
              remediation: "请仅勾选自定义知识域。",
            },
          );
        }
      }

      // 经 Command 升级原语原子写盘：旧库缺 access_policy 时同一原子写内升级 v1.3 格式
      // （写入 access_policy + 剔除全部 domain.ai_accessible），不递增 ontology_version。
      const next: OntologyFile = { ...current, access_policy: merged };
      return this.command.persistOntologyUnlocked(next);
    });

    // 同事务重算两张派生门禁列（enricher 现读生效态策略全量回写）
    for (const record of [...this.store.conceptsById.values()]) {
      this.store.setRuntimeConcept(record);
    }
    for (const runtimeDoc of [...this.store.documentsById.values()]) {
      this.store.setRuntimeDocument(runtimeDoc);
    }

    return {
      access_policy: nextOntology.access_policy ?? {
        ai_processing: { allowed_dir_prefixes: [], allowed_doc_ids: [] },
        mcp_exposure: { allowed_domain_ids: [] },
      },
      ontology_version: this.store.getMeta().currentOntologyVersion,
    };
  }
}

function assertLocalOwner(auth: AuthContext): void {
  assertWriteRole(auth);
}

function dedupeValues(raw: readonly string[]): string[] {
  return [...new Set(raw)];
}
