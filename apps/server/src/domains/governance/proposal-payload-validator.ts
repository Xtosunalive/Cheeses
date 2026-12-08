import {
  type AuthContext,
  CheesesError,
  ClusterAcceptRequestSchema,
  CreateConceptRequestSchema,
  CreateRelationRequestSchema,
  DedupeAcceptRequestSchema,
  PendingRelationConfirmRequestSchema,
  RelationSuggestionAcceptRequestSchema,
  UpdateConceptRequestSchema,
  WikiApplyRequestSchema,
} from "@cheeses/shared";
import { z } from "zod";
import type { ReadModelStore } from "../../core/read-model.js";
import {
  validateConceptCreateInput,
  validateConceptUpdateInput,
} from "../../core/validator-concept-inputs.js";

const UpdateConceptProposalPayloadSchema = UpdateConceptRequestSchema.partial().strict();
const EmptyProposalPayloadSchema = z.strictObject({});

const PROPOSAL_PAYLOAD_SCHEMAS: Record<string, z.ZodTypeAny> = {
  "concept.create": CreateConceptRequestSchema,
  "concept.update": UpdateConceptProposalPayloadSchema,
  "concept.update_l1": UpdateConceptProposalPayloadSchema,
  "concept.update_l3": UpdateConceptProposalPayloadSchema,
  "concept.wiki_apply": WikiApplyRequestSchema,
  "cluster.accept": ClusterAcceptRequestSchema,
  "relation.create": CreateRelationRequestSchema,
  "relation.delete": EmptyProposalPayloadSchema,
  "relation.confirm_pending": PendingRelationConfirmRequestSchema,
  "relation.reject_pending": EmptyProposalPayloadSchema,
  // v3.0 M23 建库辅助采纳（B 档审批落盘）：载荷即原始采纳请求，审批通过后原样重放 Command。
  "assist.dedupe_accept": DedupeAcceptRequestSchema,
  "assist.relation_accept": RelationSuggestionAcceptRequestSchema,
};

export function assertProposalPending(proposal: import("@cheeses/shared").ChangeProposal): void {
  if (proposal.status === "superseded") {
    throw new CheesesError(409, "PROPOSAL_SUPERSEDED", "该申请已因基线过期失效，无法重复处理。");
  }
  // v2.1 M19（契约 06 §5.6）：超龄挂起申请已被生命周期清扫置 `expired`（终态），沿既有
  // 提案状态校验路径返注册表错误码，不新增错误码。
  if (proposal.status === "expired") {
    throw new CheesesError(
      409,
      "PROPOSAL_INVALID_STATE",
      "该挂起申请已超过最大存活期自动过期，无法再审批或撤回；请基于最新状态重新发起。",
    );
  }
  if ((proposal.status as string) === "approving") {
    throw new CheesesError(
      409,
      "CONFLICT_DISK_MODIFIED",
      "该申请正在被其他审批人处理，请刷新重试。",
    );
  }
  if (proposal.status !== "pending") {
    throw new CheesesError(
      409,
      "CONFLICT_DISK_MODIFIED",
      `申请当前状态为 ${proposal.status}，无法重复操作。`,
    );
  }
}

export function getConceptBaseSnapshotFromCollab(
  collab: import("../../core/collab-sqlite-ops.js").CollabSqliteEngine,
  conceptId: string,
  fileSha256: string,
): import("@cheeses/shared").Concept | null {
  if (!fileSha256) return null;
  const raw = collab.getConceptRevisionBySha(conceptId, fileSha256);
  if (!raw) return null;
  try {
    return JSON.parse(raw) as import("@cheeses/shared").Concept;
  } catch {
    return null;
  }
}

/**
 * 校验 `POST /api/governance/proposals` 的 `action_id` 与 `patch_payload`（Sweep #5 / #6）：
 * 在入库前拦截畸形或越权载荷，避免审批执行阶段才报 500。
 */
export function validateProposalPatchPayload(
  store: ReadModelStore,
  actionId: string,
  targetId: string,
  patchPayload: Record<string, unknown>,
  auth: AuthContext,
): void {
  const schema = PROPOSAL_PAYLOAD_SCHEMAS[actionId];
  if (!schema) {
    throw new CheesesError(422, "VALIDATION_ERROR", `不支持的变更申请动作类型：${actionId}。`, {
      details: [{ field: "action_id", message: `未知 action_id: ${actionId}` }],
    });
  }
  const parsed = schema.safeParse(patchPayload);
  if (!parsed.success) {
    const firstIssue = parsed.error.issues[0];
    throw new CheesesError(
      422,
      "VALIDATION_ERROR",
      `变更载荷校验失败：${firstIssue?.message ?? "字段格式不正确"}。`,
      {
        details: parsed.error.issues.map((issue) => ({
          field: issue.path.length > 0 ? `patch_payload.${issue.path.join(".")}` : "patch_payload",
          message: issue.message,
        })),
      },
    );
  }

  if (actionId === "concept.create") {
    validateConceptCreateInput(
      store,
      parsed.data as z.infer<typeof CreateConceptRequestSchema>,
      auth,
    );
  } else if (
    actionId === "concept.update" ||
    actionId === "concept.update_l1" ||
    actionId === "concept.update_l3"
  ) {
    validateConceptUpdateInput(
      store,
      parsed.data as z.infer<typeof UpdateConceptProposalPayloadSchema>,
      auth,
      store.getConceptById(targetId)?.concept.name,
    );
  }
}
