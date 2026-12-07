import {
  type AuthContext,
  CheesesError,
  type PutDomainStewardsRequest,
  type PutDomainStewardsResponse,
  isOwnerAuth,
} from "@cheeses/shared";
import type { CollabSqliteEngine } from "../../core/collab-sqlite-ops.js";
import type { CommandService } from "../../core/command.js";
import { loadOntologyFile } from "../../core/loader-truth.js";
import type { ReadModelStore } from "../../core/read-model.js";

/**
 * `PUT /api/domains/:id/stewards`（ADR-090）：
 * - 仅 `Owner` 可指派域维护者（`403 ROLE_FORBIDDEN`）；
 * - 校验 `steward_user_ids[]` 全部对应 `collab.sqlite#org_users` 中的 `active` 用户（`422`）；
 * - 经 `Command.runExclusive` 原子写入 `ontology/ontology.yaml` 并递增 `ontology_version`。
 */
export async function updateDomainStewardsCore(
  store: ReadModelStore,
  command: CommandService,
  collab: CollabSqliteEngine | undefined,
  domainId: string,
  input: PutDomainStewardsRequest,
  auth: AuthContext,
): Promise<PutDomainStewardsResponse> {
  if (auth.kind !== "user") {
    throw new CheesesError(401, "UNAUTHORIZED", "未登录或会话已失效，请重新登录。");
  }
  if (!isOwnerAuth(auth)) {
    throw new CheesesError(403, "ROLE_FORBIDDEN", "仅系统所有者（Owner）可指派域维护者。");
  }

  const uniqueStewardIds = [
    ...new Set(input.steward_user_ids.map((id) => id.trim()).filter(Boolean)),
  ];
  if (collab && uniqueStewardIds.length > 0) {
    const stmt = collab.db.prepare(
      "SELECT user_id FROM org_users WHERE user_id = ? AND status = 'active'",
    );
    const invalidIds = uniqueStewardIds.filter(
      (userId) => !(stmt.get(userId) as { user_id: string } | undefined),
    );
    if (invalidIds.length > 0) {
      throw new CheesesError(
        422,
        "VALIDATION_ERROR",
        `存在无效或已停用的用户 ID：${invalidIds.join(", ")}。`,
        {
          details: invalidIds.map((id) => ({
            field: "steward_user_ids",
            message: `用户 "${id}" 不存在或已停用`,
          })),
        },
      );
    }
  }

  return command.runExclusive(async () => {
    const loaded = loadOntologyFile(command.libraryRealDir);
    const current = loaded.exists ? loaded.file : store.getOntology();
    const existing = current.domains.find((d) => d.id === domainId);
    if (!existing) {
      throw new CheesesError(404, "NOT_FOUND", "未找到对应的知识域，请刷新后重试。");
    }

    const updatedDomain = {
      ...existing,
      steward_user_ids: uniqueStewardIds,
    };
    const nextVersion = current.ontology_version + 1;
    await command.persistOntologyUnlocked({
      ...current,
      ontology_version: nextVersion,
      domains: current.domains.map((d) => (d.id === domainId ? updatedDomain : d)),
    });

    return {
      domain: updatedDomain,
      ontology_version: nextVersion,
    };
  }, auth);
}
