import { useAuthorDisplay } from "@/lib/author-display";
import { formatLocalDateTime } from "@/lib/format-time";
import type { ChangeProposal } from "@cheeses/shared";
import { Button, Card, Empty, Tag, Typography, theme } from "antd";
import { ClipboardCheck } from "lucide-react";
import {
  PROPOSAL_STATUS_META,
  formatActionLabel,
  getProposalTargetTitle,
} from "./governanceLabels";

export interface CrossUserClusterCardProps {
  /** Steward 队列中 `target_kind === "cluster"` 的提案（调用方已完成状态筛选）。 */
  proposals: ChangeProposal[];
  conceptNameById?: ReadonlyMap<string, string>;
  /** 复用既有审批通道（打开 ProposalReviewDrawer），严禁新造审批动作。 */
  onReviewProposal: (proposal: ChangeProposal) => void;
}

/** 跨人归并提案单端出处槽位：`display_label` 优先，其次 org 联表，皆缺为 null（「待数据」）。 */
interface AuthorSlot {
  userId: string | null;
  label: string | null;
}

/**
 * 提取跨作者归并提案的双端作者出处（v2.0 M18 / R18 / AC-R18-01，裁决定案形态）：
 * - 槽位 id 序唯一读 `proposal.base_snapshot.author_user_ids`（string[]，去重保序）；
 * - `base_snapshot.cross_user_provenance.authors[].display_label`（服务端按 OrgUser 预生成
 *   的「姓名（部门 · 角色）」）作为槽位展示优先来源，按 user_id 对位；
 * - 两处皆缺/残缺时对应槽位回退 org 联表、再缺失「待数据」空态，绝不伪造作者出处。
 */
function extractAuthorSlots(proposal: ChangeProposal): AuthorSlot[] {
  const base = proposal.base_snapshot ?? {};
  const rawIds = base.author_user_ids;
  const ids = Array.isArray(rawIds)
    ? [
        ...new Set(
          rawIds.filter((value): value is string => typeof value === "string" && value.length > 0),
        ),
      ]
    : [];

  const rawProvenance = base.cross_user_provenance;
  const provenanceAuthors: unknown[] =
    rawProvenance !== null &&
    typeof rawProvenance === "object" &&
    Array.isArray((rawProvenance as Record<string, unknown>).authors)
      ? ((rawProvenance as Record<string, unknown>).authors as unknown[])
      : [];
  const labelByUserId = new Map<string, string>();
  for (const author of provenanceAuthors) {
    if (author === null || typeof author !== "object") continue;
    const record = author as Record<string, unknown>;
    const userId = record.user_id;
    const displayLabel = record.display_label;
    if (
      typeof userId === "string" &&
      userId.length > 0 &&
      typeof displayLabel === "string" &&
      displayLabel.length > 0
    ) {
      labelByUserId.set(userId, displayLabel);
    }
  }

  const slotIds = ids.length > 0 ? ids : [...labelByUserId.keys()];
  return slotIds
    .slice(0, 2)
    .map((userId) => ({ userId, label: labelByUserId.get(userId) ?? null }));
}

/**
 * 跨人同义归并提案卡（v2.0 M18 / ADR-091，Steward / Owner 审阅视角）：
 * 融入 M17 治理工作台「待我审批」Tab（导航零变更），聚焦 `cluster.accept` 类提案并
 * 叠加双端作者+部门出处（`display_label` 优先，缺失回退组织通讯录客户端联表消歧）。
 * 严守零假边红线：此处仅为审阅信息叠加，审批动作复用既有提案抽屉，确认前图谱 0 渲染。
 */
export function CrossUserClusterCard({
  proposals,
  conceptNameById,
  onReviewProposal,
}: CrossUserClusterCardProps) {
  const { token } = theme.useToken();
  const { displayAuthor } = useAuthorDisplay();

  return (
    <Card size="small" title="跨人同义归并" className="mb-4!" data-testid="cross-user-cluster-card">
      {proposals.length === 0 ? (
        <div className="py-4" data-testid="cross-user-cluster-empty">
          <Empty description="暂无跨作者同义归并提案" styles={{ image: { height: 48 } }} />
        </div>
      ) : (
        <div className="space-y-2" data-testid="cross-user-cluster-list">
          {proposals.map((proposal) => {
            const meta = PROPOSAL_STATUS_META[proposal.status];
            const [slotA, slotB] = extractAuthorSlots(proposal);
            const textA = slotA ? (slotA.label ?? displayAuthor(slotA.userId)) : null;
            const textB = slotB ? (slotB.label ?? displayAuthor(slotB.userId)) : null;
            return (
              <div
                key={proposal.proposal_id}
                className="flex flex-wrap items-center justify-between gap-3 rounded-[6px] px-3 py-2"
                style={{
                  background: token.colorFillQuaternary,
                  border: `1px solid ${token.colorBorderSecondary}`,
                }}
                data-testid={`cross-user-cluster-item-${proposal.proposal_id}`}
              >
                <div className="min-w-0 flex-1 space-y-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <Typography.Text strong>
                      {getProposalTargetTitle(proposal, conceptNameById)}
                    </Typography.Text>
                    <Tag color={meta.color}>{meta.label}</Tag>
                    <Typography.Text type="secondary">
                      {formatActionLabel(proposal.action_id)}
                    </Typography.Text>
                  </div>
                  <div
                    className="flex flex-wrap items-center gap-x-2 gap-y-1"
                    data-testid={`cross-user-cluster-authors-${proposal.proposal_id}`}
                  >
                    <Typography.Text type="secondary">双端作者：</Typography.Text>
                    <Typography.Text
                      data-testid={`cross-user-author-0-${proposal.proposal_id}`}
                      data-pending={textA ? undefined : "true"}
                    >
                      {textA ?? "待数据"}
                    </Typography.Text>
                    <Typography.Text type="secondary">vs</Typography.Text>
                    <Typography.Text
                      data-testid={`cross-user-author-1-${proposal.proposal_id}`}
                      data-pending={textB ? undefined : "true"}
                    >
                      {textB ?? "待数据"}
                    </Typography.Text>
                    <Typography.Text type="secondary">
                      · {formatLocalDateTime(proposal.created_at)}
                    </Typography.Text>
                  </div>
                </div>
                <Button
                  type="primary"
                  size="small"
                  icon={<ClipboardCheck />}
                  onClick={() => onReviewProposal(proposal)}
                  data-testid={`btn-review-cross-user-${proposal.proposal_id}`}
                >
                  审批
                </Button>
              </div>
            );
          })}
        </div>
      )}
    </Card>
  );
}
