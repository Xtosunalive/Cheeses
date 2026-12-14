import {
  CheesesError,
  type PassageAnchor,
  type PassageLink,
  type PassageLinkRelationType,
  normalizeTerm,
} from "@cheeses/shared";

/**
 * VAL-18～20 原段自愿关联硬校验（v3.6 M36 / 契约 06 §4）：
 * - `VAL-18`：按 `normalizeTerm` 规范化双端锚点坐标去重、禁止同段自连、创建者/Owner 权限校验；
 * - `VAL-19`：同篇硬约束重定位（严禁跨篇改绑）；
 * - `VAL-20`：由 `PassageLinksStore` 单写队列 + `X-Cheeses-Library-Id` 错库 `409` + L1 审计保证。
 */

function normalizeAnchorCoordinate(anchor: PassageAnchor): string {
  const blockKey = anchor.block_id ? normalizeTerm(anchor.block_id) : "";
  const exactKey = normalizeTerm(anchor.selector.exact);
  return `${anchor.document_id}::${blockKey}::${exactKey}`;
}

export function assertNoDuplicateOrSelfLink(
  existingLinks: readonly PassageLink[],
  relationType: PassageLinkRelationType,
  source: PassageAnchor,
  target: PassageAnchor,
): void {
  const srcKey = normalizeAnchorCoordinate(source);
  const tgtKey = normalizeAnchorCoordinate(target);

  if (srcKey === tgtKey) {
    throw new CheesesError(422, "VALIDATION_ERROR", "不能将同一原段关联到自身。", {
      remediation: "请选择不同的来源原段与目标原段建立关联。",
    });
  }

  const duplicate = existingLinks.find(
    (item) =>
      item.relation_type === relationType &&
      normalizeAnchorCoordinate(item.source) === srcKey &&
      normalizeAnchorCoordinate(item.target) === tgtKey,
  );
  if (duplicate) {
    throw new CheesesError(409, "CONFLICT_DISK_MODIFIED", "相同双端锚点与关系的关联已存在。", {
      remediation: "请勿重复创建相同关联，或先撤销旧关联后再重建。",
    });
  }
}

export function assertLinkMutationAllowed(
  link: PassageLink,
  actorUserId: string,
  actorSystemRole: string,
): void {
  if (actorSystemRole === "owner" || link.created_by === actorUserId) {
    return;
  }
  throw new CheesesError(
    403,
    "ROLE_FORBIDDEN",
    "仅关联创建者或知识库 Owner 可撤销或重指认该关联。",
    {
      remediation: "请联系关联创建者或知识库 Owner 操作。",
    },
  );
}

export function assertSameDocumentRebind(
  existingAnchor: PassageAnchor,
  nextAnchor: PassageAnchor,
): void {
  if (existingAnchor.document_id !== nextAnchor.document_id) {
    throw new CheesesError(
      422,
      "VALIDATION_ERROR",
      "原段重定位或人工重指认仅限同一文档内进行（VAL-19），禁止跨篇改绑。",
      {
        remediation: "请在同一文档内选择原段，或撤销旧关联后新建跨篇关联。",
      },
    );
  }
}
