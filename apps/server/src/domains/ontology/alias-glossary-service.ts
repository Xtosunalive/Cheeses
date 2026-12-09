import {
  type AliasGlossaryEntry,
  type AliasGlossaryEntryUpdateRequest,
  type AliasGlossaryEntryUpsertRequest,
  type AliasGlossaryResponse,
  type AliasGlossaryWriteResponse,
  type AuthContext,
  CheesesError,
  isOwnerAuth,
} from "@cheeses/shared";
import { persistAliasGlossaryUnlocked } from "../../core/command-ontology.js";
import type { CommandService } from "../../core/command.js";
import type { ReadModelStore } from "../../core/read-model.js";

/**
 * v3.1 M25 全局别名词典服务门面（VAL-17，契约 07；镜像 concept-types-service.ts 门面模式）：
 * `ontology.yaml#alias_glossary[]` 为 C 档系统配置——仅 `Owner` 可增删改（路由中间件先拦，
 * 服务内 belt-and-braces 复检，非 Owner 一律 403）。写一律经 core 自足原语
 * `persistAliasGlossaryUnlocked`（runExclusive 串行队列 + VAL-17 全表复检 +
 * `ontology_version` 递增 + 哈希审计链），服务层零自写队列逻辑。`canonical` 全表唯一
 * 且不可变（PUT 仅改 aliases/description）；读取对全部已认证身份开放。
 */
export class AliasGlossaryService {
  private readonly store: ReadModelStore;
  private readonly command: CommandService;

  constructor(store: ReadModelStore, command: CommandService) {
    this.store = store;
    this.command = command;
  }

  /** `GET /api/ontology/alias-glossary`：全量词典 + 当前本体版本（任意已认证身份可读）。 */
  listAliasGlossary(): AliasGlossaryResponse {
    return {
      items: this.store.getOntology().alias_glossary,
      ontology_version: this.store.getMeta().currentOntologyVersion,
    };
  }

  /** `POST /api/ontology/alias-glossary`：新增表项（canonical 已注册 422，VAL-17 语义）。 */
  async upsertAliasGlossaryEntry(
    input: AliasGlossaryEntryUpsertRequest,
    auth: AuthContext,
  ): Promise<AliasGlossaryWriteResponse> {
    assertOwner(auth);
    const canonical = input.canonical.trim();
    return persistAliasGlossaryUnlocked(this.command, this.store, auth, {
      actionId: "alias_glossary.create",
      targetCanonical: canonical,
      mutate: (current) => {
        if (current.alias_glossary.some((entry) => entry.canonical === canonical)) {
          throw duplicateCanonicalError(canonical);
        }
        const entry: AliasGlossaryEntry = {
          canonical,
          aliases: [...input.aliases],
          ...(input.description !== undefined ? { description: input.description } : {}),
        };
        return { ...current, alias_glossary: [...current.alias_glossary, entry] };
      },
    });
  }

  /** `PUT /api/ontology/alias-glossary/:canonical`：canonical 不可变，仅改 aliases/description（缺 canonical 404）。 */
  async updateAliasGlossaryEntry(
    canonicalRaw: string,
    input: AliasGlossaryEntryUpdateRequest,
    auth: AuthContext,
  ): Promise<AliasGlossaryWriteResponse> {
    assertOwner(auth);
    const canonical = canonicalRaw.trim();
    return persistAliasGlossaryUnlocked(this.command, this.store, auth, {
      actionId: "alias_glossary.update",
      targetCanonical: canonical,
      mutate: (current) => {
        if (!current.alias_glossary.some((entry) => entry.canonical === canonical)) {
          throw entryNotFoundError(canonical);
        }
        return {
          ...current,
          alias_glossary: current.alias_glossary.map((entry) =>
            entry.canonical === canonical
              ? {
                  canonical: entry.canonical,
                  aliases: [...input.aliases],
                  ...(input.description !== undefined ? { description: input.description } : {}),
                }
              : entry,
          ),
        };
      },
    });
  }

  /** `DELETE /api/ontology/alias-glossary/:canonical`：移除表项（缺 canonical 404）。 */
  async removeAliasGlossaryEntry(
    canonicalRaw: string,
    auth: AuthContext,
  ): Promise<AliasGlossaryWriteResponse> {
    assertOwner(auth);
    const canonical = canonicalRaw.trim();
    return persistAliasGlossaryUnlocked(this.command, this.store, auth, {
      actionId: "alias_glossary.delete",
      targetCanonical: canonical,
      mutate: (current) => {
        if (!current.alias_glossary.some((entry) => entry.canonical === canonical)) {
          throw entryNotFoundError(canonical);
        }
        return {
          ...current,
          alias_glossary: current.alias_glossary.filter((entry) => entry.canonical !== canonical),
        };
      },
    });
  }
}

/** C 档 Owner 复检（belt-and-braces；路由中间件已先拦一次）。 */
function assertOwner(auth: AuthContext): void {
  if (!isOwnerAuth(auth)) {
    throw new CheesesError(403, "ROLE_FORBIDDEN", "该操作仅限系统所有者（Owner）执行。");
  }
}

function duplicateCanonicalError(canonical: string): CheesesError {
  return new CheesesError(
    422,
    "VALIDATION_ERROR",
    `词条「${canonical}」已存在（仅大小写/空白差异也算同一个词）——如需调整请直接编辑该词条。`,
    {
      details: [
        {
          rule: "VAL-17",
          field: "alias_glossary.canonical",
          message: `词条「${canonical}」已存在`,
        },
      ],
      remediation: `请编辑「${canonical}」词条添加别名，或换一个写法。`,
    },
  );
}

function entryNotFoundError(canonical: string): CheesesError {
  return new CheesesError(404, "NOT_FOUND", `未找到别名词典规范词 "${canonical}"，请刷新后重试。`);
}
