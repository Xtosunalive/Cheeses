import {
  type AuthContext,
  type BatchConfirmConceptsResponse,
  type BatchPendingKeysRequest,
  type BatchRejectConceptsResponse,
  CheesesError,
  type StashPendingConceptRequest,
  type StashPendingConceptResponse,
  assertWriteRole,
} from "@cheeses/shared";
import type { CommandService } from "../../core/command.js";
import { canActorSeeAuthor } from "../../core/member-source-dirs.js";
import type { ReadModelStore } from "../../core/read-model.js";

function assertPendingKeysOwnedByActor(
  store: ReadModelStore,
  pendingKeys: readonly string[],
  auth: AuthContext,
): void {
  for (const key of pendingKeys) {
    const pending = store.getPendingConcept(key);
    if (pending && !canActorSeeAuthor(auth, pending.owner_user_id)) {
      throw new CheesesError(403, "ROLE_FORBIDDEN", "无权操作他人私有文档衍生的待确认候选。");
    }
  }
}

export async function stashPendingConceptAction(
  store: ReadModelStore,
  command: CommandService,
  input: StashPendingConceptRequest,
  auth: AuthContext,
): Promise<StashPendingConceptResponse> {
  assertWriteRole(auth);
  const doc = store.getDocumentById(input.evidence.document_id);
  if (doc && !canActorSeeAuthor(auth, doc.document.author_user_id)) {
    throw new CheesesError(403, "ROLE_FORBIDDEN", "无权在他人的原始文档上创建待确认候选。");
  }
  return command.stashPendingConcept(input, auth);
}

export async function batchConfirmPendingConceptsAction(
  store: ReadModelStore,
  command: CommandService,
  input: BatchPendingKeysRequest,
  auth: AuthContext,
): Promise<BatchConfirmConceptsResponse> {
  assertWriteRole(auth);
  assertPendingKeysOwnedByActor(store, input.pending_keys, auth);
  return command.batchConfirmPendingConcepts(input, auth);
}

export async function batchRejectPendingConceptsAction(
  store: ReadModelStore,
  command: CommandService,
  input: BatchPendingKeysRequest,
  auth: AuthContext,
): Promise<BatchRejectConceptsResponse> {
  assertWriteRole(auth);
  assertPendingKeysOwnedByActor(store, input.pending_keys, auth);
  return command.batchRejectPendingConcepts(input, auth);
}
