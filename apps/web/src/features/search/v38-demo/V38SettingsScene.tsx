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

export function V38SettingsScene({ initialTab = "mcp" }: { initialTab?: "ai" | "mcp" }) {
  const { token } = theme.useToken();
  const [subTab, setSubTab] = useState<"ai" | "mcp">(initialTab);
  const [queueEnabled, setQueueEnabled] = useState(false);
  const [queueInterrupted, setQueueInterrupted] = useState(true);
  const [mcpExposureEnabled, setMcpExposureEnabled] = useState(true);
  const [checkedKeys, setCheckedKeys] = useState<string[]>(["摄影笔记", "运维排障"]);
  const [previewQuery, setPreviewQuery] = useState("排练厅重复出票");
  const [detailLevel, setDetailLevel] = useState<"l0" | "l1" | "l2">("l1");
  const [degradedPreview, setDegradedPreview] = useState(false);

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
          模型与语义编译
        </Button>
        <Button
          type={subTab === "mcp" ? "primary" : "text"}
          className="justify-start"
          onClick={() => setSubTab("mcp")}
        >
          MCP 目录授权与试查
        </Button>
      </aside>

      <div
        className="flex min-w-0 flex-1 flex-col gap-4 overflow-y-auto p-4"
        style={{ backgroundColor: token.colorBgContainer }}
      >
        {subTab === "ai" ? (
          <>
            <Card
              size="small"
              title="模型槽位配置"
              extra={
                <Tooltip title="保存模型配置">
                  <Button type="primary" size="small" icon={<Save />} aria-label="保存模型配置" />
                </Tooltip>
              }
            >
              <Form layout="vertical" size="small">
                <Form.Item label="语义检索模型（Embedding）">
                  <Space.Compact className="w-full">
                    <Input defaultValue="http://127.0.0.1:11434/v1" />
                    <Input defaultValue="bge-m3" />
                  </Space.Compact>
                </Form.Item>
                <Form.Item label="分层摘要模型覆写（可选，留空复用通用对话模型）">
                  <Input placeholder="默认复用已配置的通用对话模型" />
                </Form.Item>
              </Form>
            </Card>

            <Card
              size="small"
              title="L0 / L1 增量生成与向量化队列（按库独立许可）"
              extra={<Switch checked={queueEnabled} onChange={setQueueEnabled} />}
            >
              <Space direction="vertical" size="middle" className="w-full">
                <Text type="secondary">
                  本库默认关闭；本机模型优先，云端出站前强制过脱敏保护，删除重建索引不销毁已算向量。
                </Text>
                {queueInterrupted ? (
                  <Alert
                    type="warning"
                    showIcon
                    message="上次服务重启已将未完成队列标记为中断，绝不自动偷跑"
                    action={
                      <Button
                        size="small"
                        icon={<Play />}
                        onClick={() => setQueueInterrupted(false)}
                      >
                        手动续跑
                      </Button>
                    }
                  />
                ) : (
                  <Alert
                    type="info"
                    showIcon
                    message={queueEnabled ? "增量队列已开启（单飞保护中）" : "当前已关闭增量生成"}
                  />
                )}
              </Space>
            </Card>
          </>
        ) : (
          <>
            <Card
              size="small"
              title="MCP 原段目录授权树"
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
                  新装与升级默认关闭。排除目录恒覆盖开放目录，对外同步隐藏原段、存档摘录与分层摘要。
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

            <Card
              size="small"
              title="助手视角试查（只读预演，9 工具一致权限）"
              extra={
                <Space size="small">
                  <Text type="secondary">模拟降级</Text>
                  <Switch size="small" checked={degradedPreview} onChange={setDegradedPreview} />
                </Space>
              }
            >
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
                      { label: "L0 极短", value: "l0" },
                      { label: "L1 概览与缺口", value: "l1" },
                      { label: "L2 原文行号", value: "l2" },
                    ]}
                  />
                  <Button icon={<RefreshCw />}>运行试查</Button>
                </div>

                {degradedPreview ? (
                  <Alert
                    type="warning"
                    showIcon
                    message="语义检索不可用，试查结果已显式降级为关键词匹配"
                  />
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
                            <Tag bordered>{detailLevel.toUpperCase()}</Tag>
                            {res.truncated ? <Tag bordered>已按软上限截断</Tag> : null}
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
