import {
  Alert,
  Button,
  Card,
  Divider,
  Empty,
  Form,
  Input,
  Segmented,
  Space,
  Switch,
  Tag,
  Tooltip,
  Tree,
  Typography,
  theme,
} from "antd";
import { Play, RefreshCw, Save, Search } from "lucide-react";
import { useState } from "react";
import { DEMO_MCP_PREVIEW_RESULTS, DEMO_MCP_TREE } from "./v38-demo-data";

const { Text, Paragraph } = Typography;

const DETAIL_LEVEL_LABELS: Record<"l0" | "l1" | "l2", string> = {
  l0: "精简",
  l1: "标准",
  l2: "完整",
};

function V38AiSettingsTab({
  queueEnabled,
  onQueueEnabledChange,
  queueInterrupted,
  onResumeQueue,
}: {
  queueEnabled: boolean;
  onQueueEnabledChange: (next: boolean) => void;
  queueInterrupted: boolean;
  onResumeQueue: () => void;
}) {
  return (
    <>
      <Card
        size="small"
        title="模型配置"
        extra={
          <Tooltip title="保存模型配置">
            <Button type="primary" size="small" icon={<Save />} aria-label="保存模型配置" />
          </Tooltip>
        }
      >
        <Form layout="vertical" size="small">
          <Form.Item label="向量模型（Embedding）" extra="用于支持换词搜索">
            <Space.Compact className="w-full">
              <Input defaultValue="http://127.0.0.1:11434/v1" />
              <Input defaultValue="bge-m3" />
            </Space.Compact>
          </Form.Item>
          <Form.Item label="摘要模型（可选）" extra="留空则复用默认对话模型">
            <Input placeholder="留空则复用默认对话模型" />
          </Form.Item>
        </Form>
      </Card>

      <Card
        size="small"
        title="自动更新语义索引与摘要"
        extra={<Switch checked={queueEnabled} onChange={onQueueEnabledChange} />}
      >
        <Space direction="vertical" size="middle" className="w-full">
          <Text type="secondary">
            打开后，新增或修改笔记时自动更新改动段落的语义索引与 AI
            摘要；关闭后立即停止后台模型请求，已生成内容保留。
          </Text>
          {queueInterrupted ? (
            <Alert
              type="warning"
              showIcon
              message="上次重启时有未完成的更新任务，已暂停等待手动继续"
              action={
                <Button size="small" icon={<Play />} onClick={onResumeQueue}>
                  继续更新
                </Button>
              }
            />
          ) : (
            <Alert
              type="info"
              showIcon
              message={queueEnabled ? "已开启自动更新" : "当前已关闭自动更新"}
            />
          )}
        </Space>
      </Card>
    </>
  );
}

export function V38SettingsScene({
  initialTab = "mcp",
  degradedPreview = false,
}: {
  initialTab?: "ai" | "mcp";
  degradedPreview?: boolean;
}) {
  const { token } = theme.useToken();
  const [subTab, setSubTab] = useState<"ai" | "mcp">(initialTab);
  const [queueEnabled, setQueueEnabled] = useState(false);
  const [queueInterrupted, setQueueInterrupted] = useState(true);
  const [mcpExposureEnabled, setMcpExposureEnabled] = useState(true);
  const [checkedKeys, setCheckedKeys] = useState<string[]>(["摄影笔记", "运维排障"]);
  const [previewQuery, setPreviewQuery] = useState("排练厅重复出票");
  const [detailLevel, setDetailLevel] = useState<"l0" | "l1" | "l2">("l1");

  return (
    <div className="flex h-full min-h-0 flex-1">
      <aside
        className="flex w-[200px] shrink-0 flex-col gap-1 p-3"
        style={{
          backgroundColor: token.colorBgLayout,
          borderRight: `1px solid ${token.colorBorderSecondary}`,
        }}
      >
        <Button
          type={subTab === "ai" ? "primary" : "text"}
          className="justify-start"
          onClick={() => setSubTab("ai")}
        >
          模型与后台索引
        </Button>
        <Button
          type={subTab === "mcp" ? "primary" : "text"}
          className="justify-start"
          onClick={() => setSubTab("mcp")}
        >
          MCP 外部助手
        </Button>
      </aside>

      <div
        className="flex min-w-0 flex-1 flex-col gap-4 overflow-y-auto p-4"
        style={{ backgroundColor: token.colorBgContainer }}
      >
        {subTab === "ai" ? (
          <V38AiSettingsTab
            queueEnabled={queueEnabled}
            onQueueEnabledChange={setQueueEnabled}
            queueInterrupted={queueInterrupted}
            onResumeQueue={() => setQueueInterrupted(false)}
          />
        ) : (
          <>
            <Card
              size="small"
              title="开放给外部助手的目录"
              extra={
                <Space size="small">
                  <Switch checked={mcpExposureEnabled} onChange={setMcpExposureEnabled} />
                  <Tooltip title="保存目录授权">
                    <Button type="primary" size="small" icon={<Save />} aria-label="保存目录授权" />
                  </Tooltip>
                </Space>
              }
            >
              <Space direction="vertical" size="small" className="w-full">
                <Text type="secondary">
                  默认关闭。已排除的隐私目录不可勾选，对外同步隐藏原文、摘录与摘要。
                </Text>
                <Tree
                  checkable
                  defaultExpandAll
                  disabled={!mcpExposureEnabled}
                  checkedKeys={checkedKeys}
                  onCheck={(keys) =>
                    setCheckedKeys(
                      Array.isArray(keys) ? keys.map(String) : keys.checked.map(String),
                    )
                  }
                  treeData={DEMO_MCP_TREE}
                />
              </Space>
            </Card>

            <Card size="small" title="测试外部助手搜索">
              <Space direction="vertical" size="middle" className="w-full">
                <div className="flex flex-wrap items-center gap-2">
                  <Input
                    value={previewQuery}
                    onChange={(e) => setPreviewQuery(e.target.value)}
                    prefix={<Search />}
                    className="max-w-sm flex-1"
                    placeholder="输入外部助手查询词"
                  />
                  <Segmented
                    value={detailLevel}
                    onChange={(v) => setDetailLevel(v as "l0" | "l1" | "l2")}
                    options={[
                      { label: "精简（仅摘要）", value: "l0" },
                      { label: "标准（要点与提醒）", value: "l1" },
                      { label: "完整（原文片段）", value: "l2" },
                    ]}
                  />
                  <Button icon={<RefreshCw />}>测试搜索</Button>
                </div>

                {degradedPreview ? (
                  <Alert type="warning" showIcon message="语义搜索暂时不可用，当前仅按关键词匹配" />
                ) : null}

                {!mcpExposureEnabled || checkedKeys.length === 0 ? (
                  <Empty
                    image={Empty.PRESENTED_IMAGE_SIMPLE}
                    description="当前未开放任何目录，外部助手返回无结果"
                  />
                ) : (
                  <Space direction="vertical" size="small" className="w-full">
                    {DEMO_MCP_PREVIEW_RESULTS.map((res) => (
                      <Card key={res.id} size="small">
                        <div className="flex items-center justify-between">
                          <Space size="small">
                            <Text strong>{res.docTitle}</Text>
                            <Text type="secondary">{res.lineRange}</Text>
                          </Space>
                          <Space size="small">
                            <Tag bordered>{DETAIL_LEVEL_LABELS[detailLevel]}</Tag>
                            {res.truncated ? <Tag bordered>内容较长已自动截断</Tag> : null}
                          </Space>
                        </div>
                        <Divider className="my-2" />
                        <Paragraph className="mb-1">
                          {detailLevel === "l0" ? res.l0 : detailLevel === "l1" ? res.l1 : res.l2}
                        </Paragraph>
                        {detailLevel === "l1" && res.l1Gap ? (
                          <Text type="secondary">{res.l1Gap}</Text>
                        ) : null}
                      </Card>
                    ))}
                  </Space>
                )}
              </Space>
            </Card>
          </>
        )}
      </div>
    </div>
  );
}
