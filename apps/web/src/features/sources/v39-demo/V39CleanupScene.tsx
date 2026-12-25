import { Alert, Card, Segmented, Space, Table, Tabs, Typography, theme } from "antd";
import type { ColumnsType } from "antd/es/table";
import { useState } from "react";
import { DEMO_PENDING_KEPT, DEMO_PENDING_NOISE_FILTERED } from "./v39-demo-data";

interface NoiseFilteredRow {
  raw: string;
  kind: string;
  destination: string;
}

const CONCEPT_TABS = [
  { key: "overview", label: "概览" },
  { key: "definition", label: "定义" },
  { key: "relations", label: "关系" },
  { key: "assets", label: "关联资料" },
  { key: "graph", label: "图谱" },
  { key: "activity", label: "动态" },
  { key: "revisions", label: "修订" },
];

const VIEW_MODE_OPTIONS = [
  { label: "组卡", value: "card" },
  { label: "表格", value: "table" },
  { label: "分组", value: "group" },
];

const NOISE_COLUMNS: ColumnsType<NoiseFilteredRow> = [
  {
    title: "原双链文本",
    dataIndex: "raw",
    key: "raw",
    render: (text: string) => <Typography.Text code>{text}</Typography.Text>,
  },
  {
    title: "噪声类型",
    dataIndex: "kind",
    key: "kind",
  },
  {
    title: "归宿",
    dataIndex: "destination",
    key: "destination",
    render: (text: string) => <Typography.Text type="secondary">{text}</Typography.Text>,
  },
];

export function V39CleanupScene() {
  const { token } = theme.useToken();
  const [activeTab, setActiveTab] = useState("assets");
  const [viewMode, setViewMode] = useState<string>("card");

  return (
    <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
      <Card title="概念库 → 待确认概念">
        <Space direction="vertical" size={16} className="w-full">
          <div>
            <Typography.Text strong className="mb-2 block">
              已保留的纯概念双链（{DEMO_PENDING_KEPT.length}）
            </Typography.Text>
            <Space direction="vertical" size={8} className="w-full">
              {DEMO_PENDING_KEPT.map((item) => (
                <div
                  key={`${item.name}-${item.lineNo}`}
                  className="rounded-md px-3 py-2.5"
                  style={{
                    backgroundColor: token.colorBgLayout,
                    border: `1px solid ${token.colorBorderSecondary}`,
                  }}
                >
                  <div className="mb-1 flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <span
                        className="inline-block h-1.5 w-1.5 rounded-full"
                        style={{
                          backgroundColor: item.hasL0 ? token.colorSuccess : token.colorWarning,
                        }}
                      />
                      <Typography.Text strong>{item.name}</Typography.Text>
                    </div>
                    <Typography.Text type="secondary">
                      行 {item.lineNo} · {item.hasL0 ? "有 L0" : "无 L0"}
                    </Typography.Text>
                  </div>
                  <Typography.Paragraph type="secondary" className="mb-0">
                    {item.excerpt}
                  </Typography.Paragraph>
                </div>
              ))}
            </Space>
          </div>

          <div>
            <Typography.Text strong className="mb-2 block">
              已过滤归回自然引用/渲染层的噪声双链（{DEMO_PENDING_NOISE_FILTERED.length}）
            </Typography.Text>
            <Table<NoiseFilteredRow>
              size="small"
              pagination={false}
              rowKey={(row) => `${row.raw}-${row.kind}`}
              columns={NOISE_COLUMNS}
              dataSource={DEMO_PENDING_NOISE_FILTERED}
            />
          </div>
        </Space>
      </Card>

      <Card
        title="已确认概念详情 · 关联资料（Assets）"
        extra={
          <span
            className="rounded px-2 py-0.5"
            style={{
              backgroundColor: token.colorBgLayout,
              border: `1px solid ${token.colorBorderSecondary}`,
              color: token.colorTextSecondary,
            }}
          >
            概念类型：工程方法论
          </span>
        }
      >
        <Space direction="vertical" size={12} className="w-full">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <span
                className="inline-block h-2 w-2 rounded-full"
                style={{ backgroundColor: token.colorSuccess }}
              />
              <Typography.Text strong>上下文工程</Typography.Text>
            </div>
            <Segmented
              size="small"
              value={viewMode}
              options={VIEW_MODE_OPTIONS}
              onChange={(val) => setViewMode(String(val))}
            />
          </div>

          <Tabs
            activeKey={activeTab}
            onChange={setActiveTab}
            items={CONCEPT_TABS.map((tab) => ({
              key: tab.key,
              label: tab.label,
              children:
                tab.key === "assets" ? (
                  <Space direction="vertical" size={12} className="w-full">
                    <Alert
                      type="info"
                      showIcon
                      message="原 WakeupPanel（反向唤醒）已整链移除，仅保留纯净来源证据"
                    />
                    <div
                      className="rounded-md px-3 py-2.5"
                      style={{
                        backgroundColor: token.colorBgLayout,
                        border: `1px solid ${token.colorBorderSecondary}`,
                      }}
                    >
                      <div className="mb-1 flex items-center justify-between gap-2">
                        <Typography.Text strong>来源文档：上下文工程实践笔记</Typography.Text>
                        <Typography.Text type="secondary">
                          视角：{VIEW_MODE_OPTIONS.find((o) => o.value === viewMode)?.label} · 行 42
                        </Typography.Text>
                      </div>
                      <Typography.Paragraph type="secondary" className="mb-0">
                        围绕任务阶段组织检索片段、L0
                        摘要与原段出处，避免把双向唤醒噪声混入资产证据链。
                      </Typography.Paragraph>
                    </div>
                  </Space>
                ) : (
                  <Typography.Text type="secondary">
                    当前正在预览「{tab.label}」页签（演示重点在「关联资料」去噪与清旧）。
                  </Typography.Text>
                ),
            }))}
          />
        </Space>
      </Card>
    </div>
  );
}
