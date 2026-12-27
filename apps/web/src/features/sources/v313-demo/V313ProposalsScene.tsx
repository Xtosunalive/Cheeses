import { toast } from "@/lib/toast";
import { Button, Drawer, Empty, Popconfirm, Segmented, Select, Typography, theme } from "antd";
import { useMemo, useState } from "react";
import { type V313ProposalItem, V313_PROPOSALS } from "./v313-demo-data";

type ProposalBucket = "incoming" | "mine";
type LocalProposalStatus = V313ProposalItem["status"] | "已驳回";

interface LocalProposal extends Omit<V313ProposalItem, "status"> {
  status: LocalProposalStatus;
}

function ProposalDrawer({
  proposal,
  onClose,
  onApprove,
  onReject,
}: {
  proposal: LocalProposal | null;
  onClose: () => void;
  onApprove: (id: string) => void;
  onReject: (id: string) => void;
}) {
  const { token } = theme.useToken();
  return (
    <Drawer
      open={Boolean(proposal)}
      onClose={onClose}
      title={proposal ? proposal.title : "变更审批"}
      width={500}
      destroyOnHidden
      footer={
        proposal?.status === "待审批" ? (
          <div className="flex justify-end gap-2">
            <Popconfirm
              title="确认驳回该变更申请？"
              okText="确认驳回"
              cancelText="取消"
              onConfirm={() => onReject(proposal.id)}
            >
              <Button danger>驳回</Button>
            </Popconfirm>
            <Button type="primary" onClick={() => onApprove(proposal.id)}>
              同意变更
            </Button>
          </div>
        ) : null
      }
    >
      {proposal ? (
        <div className="space-y-4">
          <div
            className="micro flex flex-wrap items-center gap-3"
            style={{ color: token.colorTextSecondary }}
          >
            <span>目标概念：{proposal.targetConcept}</span>
            <span>
              {proposal.applicant}（{proposal.department}）
            </span>
            <span>{proposal.status}</span>
          </div>
          <div className="space-y-2.5">
            <div
              className="rounded-[8px] p-3"
              style={{
                background: token.colorBgLayout,
                border: `1px solid ${token.colorBorderSecondary}`,
              }}
            >
              <div className="micro mb-1" style={{ color: token.colorTextTertiary }}>
                变更前
              </div>
              <Typography.Text style={{ color: token.colorTextSecondary }}>
                {proposal.beforeText}
              </Typography.Text>
            </div>
            <div
              className="rounded-[8px] p-3"
              style={{
                background: token.colorBgContainer,
                border: `1px solid ${token.colorPrimaryBorder}`,
              }}
            >
              <div className="micro mb-1" style={{ color: token.colorPrimary }}>
                变更后
              </div>
              <Typography.Text style={{ color: token.colorText }}>
                {proposal.afterText}
              </Typography.Text>
            </div>
          </div>
        </div>
      ) : null}
    </Drawer>
  );
}

export function V313ProposalsScene() {
  const { token } = theme.useToken();
  const [proposals, setProposals] = useState<LocalProposal[]>(V313_PROPOSALS);
  const [bucket, setBucket] = useState<ProposalBucket>("incoming");
  const [statusFilter, setStatusFilter] = useState<string>("all");
  const [activeId, setActiveId] = useState<string | null>(null);

  const visibleProposals = useMemo(
    () =>
      proposals.filter(
        (item) =>
          item.bucket === bucket && (statusFilter === "all" || item.status === statusFilter),
      ),
    [proposals, bucket, statusFilter],
  );
  const activeProposal = useMemo(
    () => proposals.find((item) => item.id === activeId) ?? null,
    [proposals, activeId],
  );

  const updateProposalStatus = (id: string, nextStatus: LocalProposalStatus, msg: string) => {
    setProposals((prev) =>
      prev.map((item) =>
        item.id === id ? { ...item, status: nextStatus, updatedAt: "刚刚" } : item,
      ),
    );
    toast.success(msg);
    setActiveId(null);
  };

  return (
    <div
      className="flex h-full min-h-0 w-full flex-col overflow-hidden"
      style={{ background: token.colorBgContainer }}
      data-testid="v313-proposals-scene"
    >
      <div
        className="flex shrink-0 flex-wrap items-center justify-between gap-3 px-4 py-3"
        style={{ borderBottom: `1px solid ${token.colorBorderSecondary}` }}
      >
        <Segmented<ProposalBucket>
          value={bucket}
          onChange={setBucket}
          options={[
            { label: "他人申请", value: "incoming" },
            { label: "我的申请", value: "mine" },
          ]}
        />
        <Select
          value={statusFilter}
          onChange={setStatusFilter}
          className="w-[132px]"
          options={[
            { label: "全部状态", value: "all" },
            { label: "待审批", value: "待审批" },
            { label: "已通过", value: "已通过" },
            { label: "已驳回", value: "已驳回" },
          ]}
        />
      </div>

      <div className="min-h-0 flex-1 space-y-2 overflow-y-auto p-4">
        {visibleProposals.length === 0 ? (
          <div className="py-12">
            <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="暂无待办申请" />
          </div>
        ) : (
          visibleProposals.map((item) => (
            <button
              key={item.id}
              type="button"
              onClick={() => setActiveId(item.id)}
              className="flex w-full cursor-pointer flex-wrap items-center justify-between gap-3 rounded-[10px] px-4 py-3 text-left transition-colors"
              style={{
                background: token.colorBgContainer,
                border: `1px solid ${token.colorBorderSecondary}`,
              }}
            >
              <div className="min-w-0 flex-1 space-y-1">
                <div className="flex flex-wrap items-center gap-2">
                  <Typography.Text strong className="truncate">
                    {item.title}
                  </Typography.Text>
                  <span
                    className="micro rounded px-1.5 py-0.5"
                    style={{
                      background: token.colorFillQuaternary,
                      color: token.colorTextSecondary,
                      border: `1px solid ${token.colorBorderSecondary}`,
                    }}
                  >
                    {item.risk}
                  </span>
                </div>
                <div
                  className="micro flex flex-wrap items-center gap-3"
                  style={{ color: token.colorTextTertiary }}
                >
                  <span>概念：{item.targetConcept}</span>
                  <span>
                    {item.applicant}（{item.department}）
                  </span>
                </div>
              </div>
              <div className="flex shrink-0 items-center gap-3">
                <span className="micro" style={{ color: token.colorTextSecondary }}>
                  {item.status}
                </span>
                <span className="micro tabular-nums" style={{ color: token.colorTextTertiary }}>
                  {item.updatedAt}
                </span>
              </div>
            </button>
          ))
        )}
      </div>

      <ProposalDrawer
        proposal={activeProposal}
        onClose={() => setActiveId(null)}
        onApprove={(id) => updateProposalStatus(id, "已通过", "已同意该变更申请")}
        onReject={(id) => updateProposalStatus(id, "已驳回", "已驳回该变更申请")}
      />
    </div>
  );
}
