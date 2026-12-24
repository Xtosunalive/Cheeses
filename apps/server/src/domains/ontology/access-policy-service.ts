import {
  type AiPreferences,
  type AuthContext,
  CheesesError,
  DEFAULT_AI_PREFERENCES,
  DEFAULT_DOMAIN_ID,
  type GetAccessPolicyResponse,
  type OntologyFile,
  type UpdateAccessPolicyRequest,
  type UpdateAccessPolicyResponse,
  type UpdateAiPreferencesRequest,
  type UpdateAiPreferencesResponse,
  assertWriteRole,
  detectUnsafeRelPathReason,
} from "@cheeses/shared";
import type { CommandService } from "../../core/command.js";
import { stripIgnorePathSlashes } from "../../core/ignore-paths.js";
import { loadOntologyFile } from "../../core/loader-truth.js";
import type { ReadModelStore } from "../../core/read-model.js";
import { validateLinkedDirPrefixes } from "../../core/validator-domain.js";

/**
 * v1.3 独立访问策略服务（ADR-073，契约 07 §2.1/§2.2 `GET|PATCH /api/settings/access-policy`）：
 * - GET：返回生效态 `access_policy`（旧库经内存保守派生）+ `migrated_from_legacy` 标记；
 * - PATCH：`LocalOwner + Zod .strict() + Command` 5 道关卡——VAL-07 校验（`ai_processing.
 *   allowed_dir_prefixes` 禁 `..` 穿越/绝对路径/系统硬排除目录/隐藏段；`mcp_exposure.
 *   allowed_domain_ids` 仅允许已存在的**非默认自定义域**）→ 原子写 `ontology.yaml`
 *   （同一原子写内完成旧库 `domain.ai_accessible` 升级清理，不递增 ontology_version——
 *   契约 06 §四不把策略修改列为 +1 触发项）→ 同事务重算 `documents.ai_batch_allowed`
 *   与 `concepts.mcp_accessible` 两张派生门禁列。
 * 部分更新语义：提供的子块内**逐字段合并**（未提供的子块与字段保持不变）。
 */
export class AccessPolicyService {
  private readonly store: ReadModelStore;
  private readonly command: CommandService;
  /** v3.7 W3：策略保存后回调（组合根注入；云端白名单扩大即持久作废自动整理许可）。 */
  private onPolicyChanged:
    | ((policy: {
        allowed_dir_prefixes: readonly string[];
        allowed_doc_ids: readonly string[];
      }) => void)
    | null = null;

  constructor(store: ReadModelStore, command: CommandService) {
    this.store = store;
    this.command = command;
  }

  /** 组合根注入范围变化回调（可选；不注入时无副作用）。 */
  setOnAccessPolicyChanged(
    callback: (policy: {
      allowed_dir_prefixes: readonly string[];
      allowed_doc_ids: readonly string[];
    }) => void,
  ): void {
    this.onPolicyChanged = callback;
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

      const merged = {
        ai_processing: {
          allowed_dir_prefixes:
            input.ai_processing?.allowed_dir_prefixes !== undefined
              ? normalizePrefixList(input.ai_processing.allowed_dir_prefixes)
              : currentPolicy.ai_processing.allowed_dir_prefixes,
          allowed_doc_ids:
            input.ai_processing?.allowed_doc_ids !== undefined
              ? dedupeValues(input.ai_processing.allowed_doc_ids)
              : currentPolicy.ai_processing.allowed_doc_ids,
        },
        mcp_exposure: {
          allowed_domain_ids:
            input.mcp_exposure?.allowed_domain_ids !== undefined
              ? dedupeValues(input.mcp_exposure.allowed_domain_ids)
              : currentPolicy.mcp_exposure.allowed_domain_ids,
        },
      };

      // VAL-07：目录前缀安全校验（.. 穿越 / 绝对路径 / 系统硬排除 / 隐藏段一律 422）
      validateLinkedDirPrefixes(merged.ai_processing.allowed_dir_prefixes);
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
      // VAL-07：显式单文档白名单必须引用真实存在的已登记文档
      for (const docId of merged.ai_processing.allowed_doc_ids) {
        if (!this.store.documentsById.has(docId)) {
          throw new CheesesError(
            422,
            "VALIDATION_ERROR",
            "允许范围引用了不存在的文档，请刷新文档树后重试。",
            {
              details: [
                {
                  rule: "VAL-07",
                  field: "ai_processing.allowed_doc_ids",
                  message: `未知文档引用 "${docId}"`,
                },
              ],
              remediation: "请从「文档库」重新选择有效文档后再保存。",
            },
          );
        }
      }

      // 经 Command 升级原语原子写盘：旧库缺 access_policy 时同一原子写内升级 v1.3 格式
      // （写入 access_policy + 剔除全部 domain.ai_accessible），不递增 ontology_version。
      const next: OntologyFile = { ...current, access_policy: merged };
      const result = this.command.persistOntologyUnlocked(next);
      // v3.7 W3（ADR-122）：云端允许范围保存即核对持续许可——扩大（新增条目）立即
      // 持久作废（恢复旧范围也不复活，须重新允许）。回调由组合根注入，本体域零耦合。
      this.onPolicyChanged?.({
        allowed_dir_prefixes: merged.ai_processing.allowed_dir_prefixes,
        allowed_doc_ids: merged.ai_processing.allowed_doc_ids,
      });
      return result;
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

  async updateAiPreferences(
    input: UpdateAiPreferencesRequest,
    auth: AuthContext,
  ): Promise<UpdateAiPreferencesResponse> {
    assertLocalOwner(auth);
    const next = await this.command.enqueue(async () => {
      const loaded = loadOntologyFile(this.command.libraryRealDir);
      const current: OntologyFile = loaded.exists ? loaded.file : this.store.getOntology();
      const merged: AiPreferences = {
        ...DEFAULT_AI_PREFERENCES,
        ...current.ai_preferences,
        ...(input.enable_synonym_clustering !== undefined
          ? { enable_synonym_clustering: input.enable_synonym_clustering }
          : {}),
        ...(input.enable_relation_candidates !== undefined
          ? { enable_relation_candidates: input.enable_relation_candidates }
          : {}),
        ...(input.discovery_prompt_prefix !== undefined
          ? { discovery_prompt_prefix: input.discovery_prompt_prefix }
          : {}),
        ...(input.wiki_prompt_prefix !== undefined
          ? { wiki_prompt_prefix: input.wiki_prompt_prefix }
          : {}),
      };
      const updated: OntologyFile = { ...current, ai_preferences: merged };
      await this.command.persistOntologyUnlocked(updated);
      return merged;
    });
    return { ai_preferences: next };
  }
}

function assertLocalOwner(auth: AuthContext): void {
  assertWriteRole(auth);
}

/**
 * VAL-07 允许目录前缀规范化：先在**原始串**上拦绝对路径（`/...`、盘符形态）与
 * 规范化后空串（422），再剥首尾斜杠、统一 NFC、去重——绝对路径判定必须在剥斜杠
 * 之前完成，防止 `/etc/passwd` 被规范化洗白成库内相对目录。
 */
function normalizePrefixList(raw: readonly string[]): string[] {
  for (const item of raw) {
    const unsafeReason = detectUnsafeRelPathReason(item);
    if (
      unsafeReason !== null ||
      item.startsWith("/") ||
      /^[A-Za-z]:/.test(item.trim()) ||
      item.includes("\0")
    ) {
      throw new CheesesError(
        422,
        "VALIDATION_ERROR",
        `允许范围目录前缀「${item}」非法（${unsafeReason ?? "禁止使用绝对路径"}），请使用库内相对目录。`,
        {
          details: [
            {
              rule: "VAL-07",
              field: "ai_processing.allowed_dir_prefixes",
              message: `非法前缀 "${item}"`,
            },
          ],
          remediation: "请填写知识库内的普通相对目录（如 notes 或 面试）。",
        },
      );
    }
  }
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of raw) {
    const normalized = stripIgnorePathSlashes(item);
    if (normalized.length === 0) {
      throw new CheesesError(
        422,
        "VALIDATION_ERROR",
        "允许范围目录前缀不能为空（存在仅斜杠/空白形态的无效条目）。",
        {
          details: [
            {
              rule: "VAL-07",
              field: "ai_processing.allowed_dir_prefixes",
              message: `无效前缀 "${item}"`,
            },
          ],
          remediation: "请移除空白条目后保存。",
        },
      );
    }
    if (seen.has(normalized)) {
      continue;
    }
    seen.add(normalized);
    out.push(normalized);
  }
  return out;
}

function dedupeValues(raw: readonly string[]): string[] {
  return [...new Set(raw)];
}
