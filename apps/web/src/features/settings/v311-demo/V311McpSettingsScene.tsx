import { Button, Card, Collapse, Input, Segmented, Tooltip, Typography, theme } from "antd";
import { Copy, Download, RefreshCw } from "lucide-react";
import { useState } from "react";
import { DEMO_CLI_COMMANDS, DEMO_MCP_LOGS } from "./v311-demo-data";

const SETTINGS_NAV = [
  "模型与索引",
  "隐私保护",
  "MCP",
  "账号与组织",
  "备份与恢复",
  "运行日志",
] as const;

function McpLogsCardDemo() {
  const { token } = theme.useToken();
  return (
    <Card
      size="small"
      title="最近调用记录"
      extra={
        <Tooltip title="刷新记录">
          <Button size="small" type="text" icon={<RefreshCw />} aria-label="刷新记录" />
        </Tooltip>
      }
    >
      <div className="flex flex-col gap-2">
        {DEMO_MCP_LOGS.map((row) => {
          const isBlocked = row.status === "blocked";
          return (
            <div
              key={row.id}
              className="flex flex-wrap items-center justify-between gap-2 rounded-md px-3 py-2"
              style={{ border: `1px solid ${token.colorBorderSecondary}` }}
            >
              <div className="flex min-w-0 flex-1 items-center gap-2.5">
                <span
                  aria-label={isBlocked ? "已拦截" : "正常"}
                  style={{
                    display: "inline-block",
                    width: 6,
                    height: 6,
                    borderRadius: "50%",
                    backgroundColor: isBlocked ? token.colorWarning : token.colorSuccess,
                    flexShrink: 0,
                  }}
                />
                <Typography.Text strong>{row.tokenName}</Typography.Text>
                <Typography.Text type="secondary" className="micro">
                  {row.toolName}
                </Typography.Text>
                <Typography.Text type="secondary" ellipsis>
                  {row.querySummary}
                </Typography.Text>
              </div>
              <div className="flex shrink-0 items-center gap-3">
                <Typography.Text type="secondary" className="micro">
                  {row.durationMs} ms
                </Typography.Text>
                <Typography.Text type="secondary" className="micro">
                  {row.time}
                </Typography.Text>
              </div>
            </div>
          );
        })}
      </div>
    </Card>
  );
}

function McpConnectCardDemo() {
  const { token } = theme.useToken();
  const [connectMode, setConnectMode] = useState<"Claude Code" | "项目配置">("Claude Code");
  return (
    <Card
      size="small"
      title="快速接入"
      extra={
        <Segmented
          size="small"
          value={connectMode}
          options={["Claude Code", "项目配置"]}
          onChange={(val) => setConnectMode(val as "Claude Code" | "项目配置")}
        />
      }
    >
      <div className="flex flex-col gap-3">
        <div
          className="flex items-start justify-between gap-2 rounded-md p-3"
          style={{
            backgroundColor: token.colorBgLayout,
            border: `1px solid ${token.colorBorderSecondary}`,
          }}
        >
          <Typography.Text
            code
            style={{ whiteSpace: "pre-wrap", wordBreak: "break-all", margin: 0 }}
          >
            {connectMode === "Claude Code"
              ? DEMO_CLI_COMMANDS.claudeHttp
              : DEMO_CLI_COMMANDS.mcpJson}
          </Typography.Text>
          <div className="flex shrink-0 items-center gap-1">
            <Tooltip title="复制">
              <Button size="small" type="text" icon={<Copy />} aria-label="复制" />
            </Tooltip>
            {connectMode === "项目配置" ? (
              <Tooltip title="下载 .mcp.json">
                <Button size="small" type="text" icon={<Download />} aria-label="下载配置" />
              </Tooltip>
            ) : null}
          </div>
        </div>

        <Collapse
          ghost
          size="small"
          items={[
            {
              key: "manual",
              label: "手动配置（通用 JSON）",
              children: (
                <pre
                  style={{
                    margin: 0,
                    padding: 8,
                    borderRadius: token.borderRadiusSM,
                    backgroundColor: token.colorBgLayout,
                    overflowX: "auto",
                  }}
                >
                  {DEMO_CLI_COMMANDS.mcpJson}
                </pre>
              ),
            },
          ]}
        />
      </div>
    </Card>
  );
}

export function V311McpSettingsScene() {
  const { token } = theme.useToken();
  const [probeMode, setProbeMode] = useState<"概念" | "原段">("概念");
  const [queryText, setQueryText] = useState("串行写队列");

  return (
    <div className="flex min-h-0 flex-1 overflow-hidden">
      <aside
        className="flex w-48 shrink-0 flex-col gap-1 p-3"
        style={{
          backgroundColor: token.colorBgLayout,
          borderRight: `1px solid ${token.colorBorderSecondary}`,
        }}
      >
        {SETTINGS_NAV.map((item) => {
          const active = item === "MCP";
          return (
            <div
              key={item}
              className="rounded-md px-3 py-1.5"
              style={{
                backgroundColor: active ? token.colorFillSecondary : "transparent",
                color: active ? token.colorPrimary : token.colorText,
              }}
            >
              <Typography.Text style={{ color: "inherit" }}>{item}</Typography.Text>
            </div>
          );
        })}
      </aside>

      <main
        className="flex min-w-0 flex-1 flex-col gap-4 overflow-y-auto p-5"
        style={{ backgroundColor: token.colorBgContainer }}
      >
        <Card
          size="small"
          title="助手视角试查"
          extra={
            <Segmented
              size="small"
              value={probeMode}
              options={["概念", "原段"]}
              onChange={(val) => setProbeMode(val as "概念" | "原段")}
            />
          }
        >
          <div className="flex flex-col gap-3">
            <div className="flex items-center gap-2">
              <Input
                value={queryText}
                onChange={(e) => setQueryText(e.target.value)}
                placeholder={probeMode === "概念" ? "输入概念名或关键词" : "输入检索问题或编号"}
              />
              <Button type="primary">立即试查</Button>
            </div>

            <div
              className="flex items-center justify-between gap-3 rounded-md px-3 py-2.5"
              style={{
                backgroundColor: token.colorBgLayout,
                border: `1px solid ${token.colorBorderSecondary}`,
              }}
            >
              <div className="flex flex-col gap-0.5">
                <div className="flex items-center gap-2">
                  <span
                    aria-label="出处已变更"
                    style={{
                      display: "inline-block",
                      width: 6,
                      height: 6,
                      borderRadius: "50%",
                      backgroundColor: token.colorWarning,
                    }}
                  />
                  <Typography.Text strong>
                    {probeMode === "概念" ? "串行写队列" : "存储与并发约定 · L46"}
                  </Typography.Text>
                  <Typography.Text type="secondary" className="micro">
                    {probeMode === "概念" ? "出处已变更" : "精准匹配"}
                  </Typography.Text>
                </div>
                <Typography.Text type="secondary">
                  所有正式知识落盘经单一串行队列原子执行，防止并发覆盖。
                </Typography.Text>
              </div>
              <Typography.Text type="secondary" className="micro shrink-0">
                1
              </Typography.Text>
            </div>
          </div>
        </Card>

        <McpLogsCardDemo />
        <McpConnectCardDemo />
      </main>
    </div>
  );
}
