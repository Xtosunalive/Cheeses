import {
  type AuthContext,
  CheesesError,
  type PatchDocumentAuthorRequest,
  type PatchDocumentAuthorResponse,
} from "@cheeses/shared";
import type { CollabSqliteEngine } from "../../core/collab-sqlite-ops.js";
import type { CommandService } from "../../core/command.js";
import { resolveDocumentAuthorFromDirs } from "../../core/member-source-dirs.js";
import type { ReadModelStore } from "../../core/read-model.js";

/**
 * `PATCH /api/documents/:id/author`（ADR-094）：
 * - 落入 `ontology.yaml#member_source_dirs[]` 的文档由目录规则锁定，禁止单文档修改（`409 AUTHOR_LOCKED_BY_MEMBER_DIR`）；
 * - 未归目录的历史/公共无主文档：
 *   - `Owner` 可指派为任意有效 `active` 用户或 `null`；
 *   - 非 `Owner`（如 `Contributor`）仅允许认领无主文档（`author_user_id === null`）为本人，否则 `403 ROLE_FORBIDDEN`。
 */
export async function updateDocumentAuthorCore(
  store: ReadModelStore,
  command: CommandService,
  collab: CollabSqliteEngine | undefined,
  id: string,
  input: PatchDocumentAuthorRequest,
  auth: AuthContext,
): Promise<PatchDocumentAuthorResponse> {
  if (auth.kind !== "user") {
    throw new CheesesError(401, "UNAUTHORIZED", "未登录或会话已失效，请重新登录。");
  }

  const runtimeDoc = store.getDocumentById(id);
  if (!runtimeDoc) {
    throw new CheesesError(404, "NOT_FOUND", "未找到对应的原始文档。");
  }

  const ontology = store.getOntology();
  const derived = resolveDocumentAuthorFromDirs(
    runtimeDoc.document.relative_path,
    ontology.member_source_dirs,
    runtimeDoc.document.author_user_id,
  );
  if (runtimeDoc.document.author_locked || derived.author_locked) {
    throw new CheesesError(
      409,
      "AUTHOR_LOCKED_BY_MEMBER_DIR",
      "该文档位于成员私有目录下，归属作者已由目录规则锁定，无法手动更改。",
    );
  }

  if (auth.system_role === "owner") {
    if (input.author_user_id !== null && collab) {
      const row = collab.db
        .prepare("SELECT user_id FROM org_users WHERE user_id = ? AND status = 'active'")
        .get(input.author_user_id) as { user_id: string } | undefined;
      if (!row) {
        throw new CheesesError(422, "VALIDATION_ERROR", "指定的作者用户不存在或已停用。", {
          details: [{ field: "author_user_id", message: "用户不存在或已停用" }],
        });
      }
    }
    const updated = await command.updateSourceDocumentAuthor(id, input.author_user_id, auth);
    return { document: updated };
  }

  // 非 Owner：仅允许认领当前无主（null/undefined）文档为本人
  const currentAuthor = runtimeDoc.document.author_user_id ?? null;
  if (currentAuthor !== null || input.author_user_id !== auth.user_id) {
    throw new CheesesError(
      403,
      "ROLE_FORBIDDEN",
      "仅系统所有者或文档认领人本人（认领无主文档）可修改文档作者归属。",
    );
  }

  const updated = await command.updateSourceDocumentAuthor(id, auth.user_id, auth);
  return { document: updated };
}
