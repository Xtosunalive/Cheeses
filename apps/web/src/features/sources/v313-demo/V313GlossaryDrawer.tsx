import { Button, Descriptions, Drawer, Tabs, Tooltip, Typography, theme } from "antd";
import { RefreshCw } from "lucide-react";
import type { V313GlossaryItem } from "./v313-demo-data";

export function GlossaryStatusDot({ freshness }: { freshness: V313GlossaryItem["freshness"] }) {
  const { token } = theme.useToken();
  if (freshness === "fresh") return null;
  const isDeleted = freshness === "deleted";
  const label = isDeleted ? "来源文件已移除" : "来源内容已变更";
  return (
    <Tooltip title={label}>
      <span
        className="inline-block h-1.5 w-1.5 shrink-0 rounded-full"
        style={{ background: isDeleted ? token.colorError : token.colorWarning }}
        aria-label={label}
      />
    </Tooltip>
  );
}

function OverviewTab({
  item,
  onSyncQuote,
}: { item: V313GlossaryItem; onSyncQuote: (id: string) => void }) {
  const { token } = theme.useToken();
  const statusText =
    item.freshness === "fresh"
      ? "已是最新"
      : item.freshness === "changed"
        ? "待更新"
        : "来源已移除";
  return (
    <div className="space-y-4">
      <Typography.Paragraph className="m-0" style={{ color: token.colorText }}>
        {item.summary}
      </Typography.Paragraph>
      <Descriptions size="small" column={2} bordered>
        <Descriptions.Item label="类型">{item.type}</Descriptions.Item>
        <Descriptions.Item label="知识域">{item.domain}</Descriptions.Item>
        <Descriptions.Item label="引用状态">{statusText}</Descriptions.Item>
        <Descriptions.Item label="更新时间">{item.updatedAt}</Descriptions.Item>
      </Descriptions>
      {item.freshness === "changed" ? (
        <div
          className="space-y-3 rounded-[10px] p-3.5"
          style={{
            background: token.colorBgLayout,
            border: `1px solid ${token.colorBorderSecondary}`,
          }}
        >
          <div className="flex items-center justify-between gap-2">
            <Typography.Text strong>引用内容对比</Typography.Text>
            <Button
              type="primary"
              size="small"
              icon={<RefreshCw aria-hidden="true" />}
              onClick={() => onSyncQuote(item.id)}
            >
              同步引用
            </Button>
          </div>
          <div
            className="rounded-[8px] p-2.5"
            style={{
              background: token.colorBgContainer,
              border: `1px solid ${token.colorBorderSecondary}`,
            }}
          >
            <div className="micro mb-1" style={{ color: token.colorTextTertiary }}>
              原引用内容
            </div>
            <Typography.Text style={{ color: token.colorTextSecondary }}>
              {item.sourceQuote}
            </Typography.Text>
          </div>
          <div
            className="rounded-[8px] p-2.5"
            style={{
              background: token.colorBgContainer,
              border: `1px solid ${token.colorWarning}`,
            }}
          >
            <div className="micro mb-1" style={{ color: token.colorWarning }}>
              当前原文
            </div>
            <Typography.Text style={{ color: token.colorText }}>
              {item.currentQuote}
            </Typography.Text>
          </div>
        </div>
      ) : item.freshness === "deleted" ? (
        <div
          className="space-y-1 rounded-[10px] p-3.5"
          style={{ background: token.colorBgLayout, border: `1px solid ${token.colorError}` }}
        >
          <div className="micro font-medium" style={{ color: token.colorError }}>
            来源文件已移除
          </div>
          <Typography.Text className="micro" style={{ color: token.colorTextSecondary }}>
            原引用：{item.sourceQuote}
          </Typography.Text>
        </div>
      ) : (
        <div
          className="rounded-[10px] p-3.5"
          style={{
            background: token.colorBgLayout,
            border: `1px solid ${token.colorBorderSecondary}`,
          }}
        >
          <div className="micro mb-1.5" style={{ color: token.colorTextTertiary }}>
            原文摘录
          </div>
          <Typography.Text style={{ color: token.colorText }}>{item.currentQuote}</Typography.Text>
        </div>
      )}
    </div>
  );
}

export function GlossaryDetailDrawer({
  item,
  onClose,
  onSyncQuote,
}: {
  item: V313GlossaryItem | null;
  onClose: () => void;
  onSyncQuote: (id: string) => void;
}) {
  const { token } = theme.useToken();
  const statusText = !item
    ? ""
    : item.freshness === "fresh"
      ? "已是最新"
      : item.freshness === "changed"
        ? "待更新"
        : "来源已移除";
  const tabItems = item
    ? [
        {
          key: "overview",
          label: "概览",
          children: <OverviewTab item={item} onSyncQuote={onSyncQuote} />,
        },
        {
          key: "terms",
          label: "术语",
          children: (
            <Descriptions size="small" column={1} bordered>
              <Descriptions.Item label="标准名称">{item.name}</Descriptions.Item>
              <Descriptions.Item label="概念类型">{item.type}</Descriptions.Item>
              <Descriptions.Item label="所属知识域">{item.domain}</Descriptions.Item>
            </Descriptions>
          ),
        },
        {
          key: "assets",
          label: "关联资料",
          children: (
            <div className="space-y-2">
              <div className="micro" style={{ color: token.colorTextTertiary }}>
                关联证据数：<span className="tabular-nums">{item.evidenceCount}</span> 条
              </div>
              <div
                className="rounded-[8px] p-3"
                style={{
                  background: token.colorBgLayout,
                  border: `1px solid ${token.colorBorderSecondary}`,
                }}
              >
                <Typography.Text>{item.currentQuote}</Typography.Text>
              </div>
            </div>
          ),
        },
        {
          key: "graph",
          label: "关系图谱",
          children: (
            <div className="space-y-3">
              <div className="micro" style={{ color: token.colorTextTertiary }}>
                所属知识域：{item.domain}
              </div>
              <div className="space-y-1.5">
                {item.relations.map((rel) => (
                  <div
                    key={`${rel.target}-${rel.type}`}
                    className="flex items-center justify-between gap-2 rounded-[8px] px-3 py-2"
                    style={{
                      background: token.colorBgLayout,
                      border: `1px solid ${token.colorBorderSecondary}`,
                    }}
                  >
                    <Typography.Text>{rel.target}</Typography.Text>
                    <span className="micro" style={{ color: token.colorTextTertiary }}>
                      {rel.type}
                    </span>
                  </div>
                ))}
              </div>
            </div>
          ),
        },
        {
          key: "props",
          label: "自定义属性",
          children: (
            <Descriptions size="small" column={1} bordered>
              <Descriptions.Item label="知识域">{item.domain}</Descriptions.Item>
              <Descriptions.Item label="引用状态">{statusText}</Descriptions.Item>
              <Descriptions.Item label="最近核对">{item.updatedAt}</Descriptions.Item>
            </Descriptions>
          ),
        },
        {
          key: "logs",
          label: "记录",
          children: (
            <div
              className="micro flex items-center justify-between rounded-[8px] p-2.5"
              style={{
                background: token.colorBgLayout,
                border: `1px solid ${token.colorBorderSecondary}`,
              }}
            >
              <span>最近索引同步（{statusText}）</span>
              <span className="tabular-nums" style={{ color: token.colorTextTertiary }}>
                {item.updatedAt}
              </span>
            </div>
          ),
        },
      ]
    : [];

  return (
    <Drawer
      open={Boolean(item)}
      onClose={onClose}
      title={
        item ? (
          <div className="flex items-center gap-2">
            <GlossaryStatusDot freshness={item.freshness} />
            <span>{item.name}</span>
          </div>
        ) : (
          "概念详情"
        )
      }
      width={560}
      destroyOnHidden
    >
      {item ? <Tabs items={tabItems} /> : null}
    </Drawer>
  );
}
