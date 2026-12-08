import {
  type AuthContext,
  CheesesError,
  type ConceptTypeDef,
  type ConceptTypeUpdateRequest,
  type ConceptTypeUpsertRequest,
  type ConceptTypesResponse,
  type ConceptTypesWriteResponse,
  type OntologyFile,
  isOwnerAuth,
} from "@cheeses/shared";
import type { CommandService } from "../../core/command.js";
import { loadOntologyFile } from "../../core/loader-truth.js";
import type { ReadModelStore } from "../../core/read-model.js";
import { validateConceptTypeDefs } from "../../core/validator.js";

/**
 * v3.0 M24 概念类型注册表服务（VAL-13，契约 06 §一.2）：`ontology.yaml#concept_types[]`
 * 为 C 档系统配置——仅 `Owner` 可增删改（路由中间件先拦，服务内 belt-and-braces 复检，
 * 非 Owner 一律 403）；写经 `command.runExclusive` 串行队列原子落盘并同事务递增
 * `ontology_version`（契约 06 §四：写概念类型为正式语义变更），落盘前跑 VAL-13 全表
 * 复检（key 空白/重复、label 空白一律 422）。删除类型不回写概念页：读侧容忍孤儿 key
 * （`ConceptCard.type` 直通），VAL-13 仅门禁概念写、不回溯存量。
 */
export class ConceptTypesService {
  private readonly store: ReadModelStore;
  private readonly command: CommandService;

  constructor(store: ReadModelStore, command: CommandService) {
    this.store = store;
    this.command = command;
  }

  /** `GET /api/ontology/concept-types`：全量类型注册表 + 当前本体版本（任意已认证身份可读）。 */
  listConceptTypes(): ConceptTypesResponse {
    return {
      items: this.store.getOntology().concept_types,
      ontology_version: this.store.getMeta().currentOntologyVersion,
    };
  }

  /** `POST /api/ontology/concept-types`：注册新类型（key 已注册 422）。 */
  async upsertConceptType(
    input: ConceptTypeUpsertRequest,
    auth: AuthContext,
  ): Promise<ConceptTypesWriteResponse> {
    assertOwner(auth);
    return this.persistConceptTypesUnlocked(auth, "concept_type.create", input.key, (current) => {
      if (current.concept_types.some((def) => def.key === input.key)) {
        throw duplicateKeyError(input.key);
      }
      const def: ConceptTypeDef = {
        key: input.key,
        label: input.label,
        ...(input.description !== undefined ? { description: input.description } : {}),
        suggested_property_keys: [...input.suggested_property_keys],
      };
      return { ...current, concept_types: [...current.concept_types, def] };
    });
  }

  /** `PUT /api/ontology/concept-types/:key`：key 不可变，仅改 label/description/suggested_property_keys（缺 key 404）。 */
  async updateConceptType(
    key: string,
    input: ConceptTypeUpdateRequest,
    auth: AuthContext,
  ): Promise<ConceptTypesWriteResponse> {
    assertOwner(auth);
    const normalizedKey = key.trim();
    return this.persistConceptTypesUnlocked(
      auth,
      "concept_type.update",
      normalizedKey,
      (current) => {
        if (!current.concept_types.some((def) => def.key === normalizedKey)) {
          throw typeNotFoundError(normalizedKey);
        }
        return {
          ...current,
          concept_types: current.concept_types.map((def) =>
            def.key === normalizedKey
              ? {
                  key: def.key,
                  label: input.label,
                  ...(input.description !== undefined ? { description: input.description } : {}),
                  suggested_property_keys: [...input.suggested_property_keys],
                }
              : def,
          ),
        };
      },
    );
  }

  /** `DELETE /api/ontology/concept-types/:key`：移除类型（缺 key 404；被概念引用不拦，读侧容忍孤儿 key）。 */
  async removeConceptType(key: string, auth: AuthContext): Promise<ConceptTypesWriteResponse> {
    assertOwner(auth);
    const normalizedKey = key.trim();
    return this.persistConceptTypesUnlocked(
      auth,
      "concept_type.delete",
      normalizedKey,
      (current) => {
        if (!current.concept_types.some((def) => def.key === normalizedKey)) {
          throw typeNotFoundError(normalizedKey);
        }
        return {
          ...current,
          concept_types: current.concept_types.filter((def) => def.key !== normalizedKey),
        };
      },
    );
  }

  /**
   * 唯一写原语：`runExclusive` 队列内重读真身 → 变更 → VAL-13 全表复检 → 原子落盘
   * （`persistOntologyUnlocked` + `bumpAndPersistOntologyVersionUnlocked`，与 DomainService
   * 同一 bump 约定）→ 返回写后全量注册表（前端免二次拉取）。
   */
  private async persistConceptTypesUnlocked(
    auth: AuthContext,
    actionId: string,
    targetKey: string,
    mutate: (current: OntologyFile) => OntologyFile,
  ): Promise<ConceptTypesWriteResponse> {
    return this.command.runExclusive(
      async () => {
        const loaded = loadOntologyFile(this.command.libraryRealDir);
        const current = loaded.exists ? loaded.file : this.store.getOntology();
        const next = mutate(current);
        // VAL-13 全表复检（既有项幂等通过）：key 空白/重复、label 空白一律 422
        validateConceptTypeDefs(next.concept_types);
        const nextVersion = current.ontology_version + 1;
        await this.command.persistOntologyUnlocked(next);
        await this.command.bumpAndPersistOntologyVersionUnlocked(nextVersion);
        return { items: next.concept_types, ontology_version: nextVersion };
      },
      auth,
      { actionId, riskTier: "L3", targetRef: `ontology.yaml#concept_types/${targetKey}` },
    );
  }
}

/** C 档 Owner 复检（belt-and-braces；路由中间件已先拦一次）。 */
function assertOwner(auth: AuthContext): void {
  if (!isOwnerAuth(auth)) {
    throw new CheesesError(403, "ROLE_FORBIDDEN", "该操作仅限系统所有者（Owner）执行。");
  }
}

function duplicateKeyError(key: string): CheesesError {
  return new CheesesError(422, "VALIDATION_ERROR", `概念类型 key "${key}" 已注册。`, {
    details: [{ rule: "VAL-13", field: "concept_types.key", message: `key "${key}" 必须全表唯一` }],
    remediation: "请改用其他 key，或直接更新既有类型的显示名与推荐属性。",
  });
}

function typeNotFoundError(key: string): CheesesError {
  return new CheesesError(404, "NOT_FOUND", `未找到概念类型 "${key}"，请刷新后重试。`);
}
