import { Button, Card, Checkbox, Empty, Typography, theme } from "antd";
import { Check } from "lucide-react";
import { useState } from "react";
import { DEMO_PENDING_ITEMS } from "./v316-demo-data";

export function V316NoWikilinkEmptyScene({
  variant,
  onGoSearch,
  onTryDemo,
}: {
  variant: "concepts" | "graph";
  onGoSearch: () => void;
  onTryDemo: () => void;
}) {
  const { token } = theme.useToken();
  const isGraph = variant === "graph";

  return (
    <div
      className="flex h-full items-center justify-center p-6"
      style={{ background: token.colorBgContainer }}
      data-testid={isGraph ? "v316-empty-graph-scene" : "v316-empty-concepts-scene"}
    >
      <Card
        className="w-full max-w-[480px] text-center"
        style={{ borderColor: token.colorBorderSecondary }}
      >
        <Empty
          image={Empty.PRESENTED_IMAGE_SIMPLE}
          description={
            <div className="space-y-2">
              <Typography.Title level={4} className="m-0!">
                {isGraph ? "暂无概念关系图谱" : "暂无概念卡片"}
              </Typography.Title>
              <Typography.Paragraph type="secondary" className="mb-0!">
                {isGraph
                  ? "保存至少两条概念卡片并建立关联后，这里会展示它们的关系图谱。全文搜索与 AI 助手查询不受影响。"
                  : "当前目录未包含 [[双链]]，全文搜索、行号定位与 AI 助手查询不受影响。在搜索结果中点「存为概念」即可添加到这里。"}
              </Typography.Paragraph>
            </div>
          }
        >
          <div className="flex flex-wrap items-center justify-center gap-2 pt-2">
            <Button type="primary" onClick={onGoSearch}>
              {isGraph ? "去搜索并添加概念" : "去搜索并存第一条"}
            </Button>
            <Button onClick={onTryDemo}>查看示例笔记</Button>
          </div>
        </Empty>
      </Card>
    </div>
  );
}

export function V316PendingBatchScene() {
  const { token } = theme.useToken();
  const [selectedKeys, setSelectedKeys] = useState<string[]>(
    DEMO_PENDING_ITEMS.map((item) => item.key),
  );
  const [confirmedCount, setConfirmedCount] = useState(0);

  const toggleKey = (key: string, checked: boolean) => {
    setSelectedKeys((prev) => (checked ? [...prev, key] : prev.filter((k) => k !== key)));
  };

  return (
    <div
      className="flex h-full min-h-0 flex-1 flex-col overflow-hidden"
      style={{ background: token.colorBgContainer }}
      data-testid="v316-pending-batch-scene"
    >
      <div className="min-h-0 flex-1 overflow-y-auto px-6 py-5">
        <div className="mx-auto w-full max-w-[920px] space-y-4 pb-8">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="space-y-0.5">
              <div className="flex items-center gap-2.5">
                <Typography.Title level={4} className="m-0!">
                  待确认概念
                </Typography.Title>
                <Typography.Text type="secondary" className="tabular-nums">
                  {DEMO_PENDING_ITEMS.length}
                </Typography.Text>
              </div>
              <Typography.Text type="secondary" className="micro block">
                从笔记 [[双链]] 识别出的候选概念，已按原文首句预填简介，勾选即可批量保存。
              </Typography.Text>
            </div>
            <Button
              type="primary"
              disabled={selectedKeys.length === 0}
              onClick={() => setConfirmedCount(selectedKeys.length)}
              data-testid="btn-batch-confirm-pending"
            >
              确认保存已选（{selectedKeys.length}）
            </Button>
          </div>

          {confirmedCount > 0 ? (
            <div
              className="micro flex items-center gap-2 rounded-lg px-3.5 py-2"
              style={{
                background: token.colorFillQuaternary,
                border: `1px solid ${token.colorBorderSecondary}`,
              }}
            >
              <Check aria-hidden="true" style={{ color: token.colorSuccess }} />
              <span>已保存 {confirmedCount} 条概念。</span>
            </div>
          ) : null}

          <div className="space-y-2.5">
            {DEMO_PENDING_ITEMS.map((item) => {
              const checked = selectedKeys.includes(item.key);
              return (
                <div
                  key={item.key}
                  className="flex items-start gap-3 rounded-[10px] p-4"
                  style={{
                    background: token.colorBgContainer,
                    border: `1px solid ${token.colorBorderSecondary}`,
                  }}
                >
                  <Checkbox
                    checked={checked}
                    onChange={(e) => toggleKey(item.key, e.target.checked)}
                    aria-label={`选择 ${item.name}`}
                  />
                  <div className="min-w-0 flex-1 space-y-1.5">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <Typography.Text strong>{item.name}</Typography.Text>
                      <Typography.Text type="secondary" className="micro tabular-nums">
                        {item.sourcePath} 第 {item.line} 行
                      </Typography.Text>
                    </div>
                    <Typography.Text type="secondary" className="block">
                      {item.autoSummary}
                    </Typography.Text>
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      </div>
    </div>
  );
}
