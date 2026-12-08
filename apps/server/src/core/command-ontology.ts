import {
  type AliasGlossaryWriteResponse,
  type AuthContext,
  CheesesError,
  type OntologyFile,
  isOwnerAuth,
} from "@cheeses/shared";
import type { CommandService } from "./command.js";
import { loadOntologyFile } from "./loader-truth.js";
import type { ReadModelStore } from "./read-model.js";
import { validateAliasGlossaryDefs } from "./validator-alias-glossary.js";

/**
 * v3.1 M25 别名词典 core 写原语（ADR-104 / VAL-17，契约 06 §一.2 / 契约 07）：
 * `ontology.yaml#alias_glossary[]` 为 C 档系统配置——仅 `Owner` 可增删改（本原语内置
 * belt-and-braces Owner 复检，非 Owner 一律 403；路由中间件另拦一次归 Wave 2）。
 * 自足于 domain 层：Wave 2 的 `domains/ontology` 服务门面直接以 (command, store, auth, opts)
 * 调用本函数。`actionId` 仅为审计链标签（command 层既有约定：无按 actionId 去重，
 * 每次调用都执行并以幂等 mutate 保证重复提交结果稳定）。
 */

export interface AliasGlossaryPersistOptions {
  /** 审计链动作标签（如 `alias_glossary.create / update / delete`）。 */
  readonly actionId: string;
  /** 本动作定位的规范词（审计 targetRef 用，不参与校验）。 */
  readonly targetCanonical: string;
  /**
   * 在串行队列内对重读真身做的纯函数变更；抛错即整单失败（真身与版本零变化）。
   */
  readonly mutate: (current: OntologyFile) => OntologyFile;
}

/**
 * 唯一别名词典写原语：`runExclusive` 队列（L3 + 哈希审计链）内重读真身 → mutate →
 * VAL-17 全表复检 → `persistOntologyUnlocked` + `bumpAndPersistOntologyVersionUnlocked`
 * （写别名词典为正式语义变更，契约 06 §四：`ontology_version` 同步递增）→ 返回写后
 * 全量词典（前端免二次拉取）。失败零副作用：校验不过 422 时真身与版本均零变化。
 */
export async function persistAliasGlossaryUnlocked(
  command: CommandService,
  store: ReadModelStore,
  auth: AuthContext,
  opts: AliasGlossaryPersistOptions,
): Promise<AliasGlossaryWriteResponse> {
  if (!isOwnerAuth(auth)) {
    throw new CheesesError(403, "ROLE_FORBIDDEN", "该操作仅限系统所有者（Owner）执行。");
  }
  return command.runExclusive(
    async () => {
      const loaded = loadOntologyFile(command.libraryRealDir);
      const current = loaded.exists ? loaded.file : store.getOntology();
      const next = opts.mutate(current);
      // VAL-17 全表复检（canonical 唯一/别名撞名/条内去重/全表上限，非法一律 422）
      validateAliasGlossaryDefs(next.alias_glossary);
      const nextVersion = current.ontology_version + 1;
      await command.persistOntologyUnlocked(next);
      await command.bumpAndPersistOntologyVersionUnlocked(nextVersion);
      return { items: next.alias_glossary, ontology_version: nextVersion };
    },
    auth,
    {
      actionId: opts.actionId,
      riskTier: "L3",
      targetRef: `ontology.yaml#alias_glossary/${opts.targetCanonical}`,
    },
  );
}
