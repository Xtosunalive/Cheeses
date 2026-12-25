import {
  Button,
  Card,
  Checkbox,
  Divider,
  Input,
  Menu,
  Switch,
  Tooltip,
  Typography,
  theme,
} from "antd";
import { RefreshCw, Save } from "lucide-react";
import { useState } from "react";
import { DEMO_MCP_TREE_ITEMS } from "./v310-demo-data";

type DemoSettingsKey = "models" | "privacy" | "mcp" | "org" | "backup" | "logs";

const SETTINGS_NAV_ITEMS: Array<{ key: DemoSettingsKey; label: string }> = [
  { key: "models", label: "模型与索引" },
  { key: "privacy", label: "隐私保护" },
  { key: "mcp", label: "MCP" },
  { key: "org", label: "账号与组织" },
  { key: "backup", label: "备份与恢复" },
  { key: "logs", label: "运行日志" },
];

function StatusDot({ color, label }: { color: string; label: string }) {
  return (
    <span className="inline-flex items-center gap-1.5">
      <span
        aria-hidden="true"
        className="inline-block h-1.5 w-1.5 shrink-0 rounded-full"
        style={{ backgroundColor: color }}
      />
      <Typography.Text type="secondary">{label}</Typography.Text>
    </span>
  );
}

export function V310SettingsScene() {
  const { token } = theme.useToken();
  const [activeKey, setActiveKey] = useState<DemoSettingsKey>("models");
  const [chatOk, setChatOk] = useState(false);
  const [embedOk, setEmbedOk] = useState(false);
  const [syncing, setSyncing] = useState(false);
  const [mcpEnabled, setMcpEnabled] = useState(true);

  return (
    <div className="flex h-full min-h-0 flex-1 overflow-hidden">
      <aside
        aria-label="设置导航"
        className="flex w-44 shrink-0 flex-col p-2.5"
        style={{
          backgroundColor: token.colorBgLayout,
          borderRight: `1px solid ${token.colorBorderSecondary}`,
        }}
      >
        <Menu
          mode="inline"
          selectedKeys={[activeKey]}
          onClick={({ key }) => setActiveKey(key as DemoSettingsKey)}
          items={SETTINGS_NAV_ITEMS}
          style={{ borderInlineEnd: "none", background: "transparent" }}
        />
      </aside>

      <main
        className="min-h-0 flex-1 overflow-y-auto p-5"
        style={{ backgroundColor: token.colorBgContainer }}
      >
        <div className="mx-auto flex max-w-3xl flex-col gap-4">
          {activeKey === "mcp" ? (
            <Card
              size="small"
              title="目录访问授权"
              extra={<Switch size="small" checked={mcpEnabled} onChange={setMcpEnabled} />}
            >
              <div className="flex flex-col gap-1.5">
                {DEMO_MCP_TREE_ITEMS.map((item) => (
                  <Checkbox key={item.key} defaultChecked={item.checked} disabled={item.excluded}>
                    {item.title}
                  </Checkbox>
                ))}
              </div>
            </Card>
          ) : (
            <>
              <Card
                size="small"
                title="对话模型"
                extra={
                  <Tooltip title="保存对话模型配置" trigger={["hover", "focus"]}>
                    <Button
                      size="small"
                      type="primary"
                      aria-label="保存对话模型配置"
                      icon={<Save />}
                    />
                  </Tooltip>
                }
              >
                <div className="flex flex-col gap-3">
                  <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                    <div className="space-y-1">
                      <Typography.Text type="secondary" className="micro block">
                        接口地址
                      </Typography.Text>
                      <Input
                        defaultValue="https://api.deepseek.com/v1"
                        aria-label="对话模型接口地址"
                      />
                    </div>
                    <div className="space-y-1">
                      <Typography.Text type="secondary" className="micro block">
                        模型名称
                      </Typography.Text>
                      <Input defaultValue="deepseek-chat" aria-label="对话模型名称" />
                    </div>
                  </div>
                  <div className="flex items-center justify-between gap-3">
                    <Input.Password
                      defaultValue=""
                      placeholder="已保存（sk-••••9f2a），留空保持不变"
                      aria-label="对话模型 API Key"
                      className="max-w-md"
                    />
                    <div className="flex items-center gap-2">
                      {chatOk ? (
                        <StatusDot color={token.colorSuccess} label="连通正常（380 ms）" />
                      ) : null}
                      <Button size="small" onClick={() => setChatOk(true)}>
                        测试连通
                      </Button>
                    </div>
                  </div>
                </div>
              </Card>

              <Card
                size="small"
                title="向量模型（Embedding）"
                extra={
                  <Tooltip title="保存向量模型配置" trigger={["hover", "focus"]}>
                    <Button
                      size="small"
                      type="primary"
                      aria-label="保存向量模型配置"
                      icon={<Save />}
                    />
                  </Tooltip>
                }
              >
                <div className="flex flex-col gap-3">
                  <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                    <div className="space-y-1">
                      <Typography.Text type="secondary" className="micro block">
                        接口地址
                      </Typography.Text>
                      <Input
                        defaultValue="http://127.0.0.1:11434/v1"
                        aria-label="向量模型接口地址"
                      />
                    </div>
                    <div className="space-y-1">
                      <Typography.Text type="secondary" className="micro block">
                        模型名称
                      </Typography.Text>
                      <Input defaultValue="bge-m3" aria-label="向量模型名称" />
                    </div>
                  </div>
                  <div className="flex items-center justify-between gap-3">
                    <Input.Password
                      defaultValue=""
                      placeholder="本机服务可留空"
                      aria-label="向量模型 API Key"
                      className="max-w-md"
                    />
                    <div className="flex items-center gap-2">
                      {embedOk ? (
                        <StatusDot color={token.colorSuccess} label="连通正常（62 ms）" />
                      ) : null}
                      <Button size="small" onClick={() => setEmbedOk(true)}>
                        测试连通
                      </Button>
                    </div>
                  </div>

                  <Divider style={{ margin: "4px 0" }} />

                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <StatusDot
                      color={syncing ? token.colorWarning : token.colorSuccess}
                      label={syncing ? "索引更新中…" : "已索引 148 段"}
                    />
                    <Button
                      size="small"
                      loading={syncing}
                      icon={<RefreshCw />}
                      onClick={() => {
                        setSyncing(true);
                        setTimeout(() => setSyncing(false), 600);
                      }}
                    >
                      立即更新
                    </Button>
                  </div>
                </div>
              </Card>
            </>
          )}
        </div>
      </main>
    </div>
  );
}
