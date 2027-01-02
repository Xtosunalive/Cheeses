import { Alert, Button, Card, Input, Modal, Segmented, Typography, theme } from "antd";
import { Check, Copy, Search } from "lucide-react";
import { useState } from "react";
import {
  DEMO_CLAUDE_CLI_WITH_TOKEN,
  DEMO_MCP_JSON_WITH_TOKEN,
  DEMO_MCP_MEMORY_CARDS,
} from "./v316-demo-data";

export function McpDarkSpotlightCard({
  query,
  onQueryChange,
  hasRun,
  onRun,
}: {
  query: string;
  onQueryChange: (val: string) => void;
  hasRun: boolean;
  onRun: () => void;
}) {
  const { token } = theme.useToken();
  const [mode, setMode] = useState("all");

  return (
    <Card
      size="small"
      title="3. 测试查询效果"
      style={{
        backgroundColor: token.colorBgElevated,
        borderColor: token.colorBorderSecondary,
      }}
      extra={
        <Segmented
          size="small"
          value={mode}
          onChange={(v) => setMode(String(v))}
          options={[
            { label: "全部", value: "all" },
            { label: "片段", value: "passage" },
            { label: "概念", value: "concept" },
          ]}
        />
      }
      data-testid="v316-mcp-spotlight-card"
    >
      <div className="space-y-2.5">
        <div className="flex flex-wrap items-center gap-2">
          <Input
            className="min-w-[200px] flex-1"
            value={query}
            onChange={(e) => onQueryChange(e.target.value)}
            placeholder="输入问题，预览 AI 助手能查到的笔记内容"
            prefix={<Search aria-hidden="true" style={{ color: token.colorTextQuaternary }} />}
          />
          <Button type="primary" onClick={onRun}>
            运行测试
          </Button>
        </div>

        {hasRun ? (
          <div className="space-y-2">
            {DEMO_MCP_MEMORY_CARDS.map((card) => (
              <div
                key={card.id}
                className="space-y-1 rounded-lg px-3 py-2.5"
                style={{
                  background: token.colorBgContainer,
                  border: `1px solid ${token.colorBorderSecondary}`,
                }}
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <Typography.Text strong className="micro">
                    {card.path}
                  </Typography.Text>
                  <Typography.Text type="secondary" className="micro tabular-nums">
                    {card.lineRange}
                  </Typography.Text>
                </div>
                <Typography.Text className="micro block">{card.excerpt}</Typography.Text>
              </div>
            ))}
          </div>
        ) : null}
      </div>
    </Card>
  );
}

export function McpTokenOnceModal({
  open,
  modalTab,
  copied,
  openScopeSummary,
  onChangeTab,
  onCopy,
  onClose,
}: {
  open: boolean;
  modalTab: "cli" | "json";
  copied: boolean;
  openScopeSummary: string;
  onChangeTab: (tab: "cli" | "json") => void;
  onCopy: () => void;
  onClose: () => void;
}) {
  const { token } = theme.useToken();
  const copyLabel = copied ? "已复制" : modalTab === "cli" ? "复制命令" : "复制配置";

  return (
    <Modal
      open={open}
      title="访问令牌已生成"
      width={620}
      maskClosable={false}
      onCancel={onClose}
      footer={[
        <Button key="close" type="primary" onClick={onClose} data-testid="btn-close-token-modal">
          我已复制，关闭
        </Button>,
      ]}
      data-testid="v316-token-created-modal"
    >
      <div className="space-y-3 pt-1">
        <Alert
          type="warning"
          showIcon
          title="完整令牌仅显示这一次，关闭后无法再次查看，也不会保存到本地。"
        />
        <div className="flex items-center justify-between gap-2">
          <Segmented
            size="small"
            value={modalTab}
            onChange={(v) => onChangeTab(v as "cli" | "json")}
            options={[
              { label: "Claude Code 命令", value: "cli" },
              { label: ".mcp.json 配置", value: "json" },
            ]}
          />
          <Button
            size="small"
            type="primary"
            icon={copied ? <Check aria-hidden="true" /> : <Copy aria-hidden="true" />}
            onClick={onCopy}
          >
            {copyLabel}
          </Button>
        </div>

        <pre
          className="micro m-0 whitespace-pre-wrap break-all rounded-[6px] p-3 font-mono leading-relaxed"
          style={{
            background: token.colorFillQuaternary,
            border: `1px solid ${token.colorBorderSecondary}`,
            color: token.colorText,
          }}
        >
          {modalTab === "cli" ? DEMO_CLAUDE_CLI_WITH_TOKEN : DEMO_MCP_JSON_WITH_TOKEN}
        </pre>

        <Typography.Text type="secondary" className="micro block">
          {openScopeSummary}
        </Typography.Text>
      </div>
    </Modal>
  );
}

export function McpAdvancedTabContent() {
  const { token } = theme.useToken();
  const sections = [
    {
      title: "概念分组开放范围",
      desc: "已有概念卡片时，可按概念分组（知识域）授权外部 AI 助手读取。",
    },
    {
      title: "隐私与安全边界",
      desc: "敏感信息自动脱敏，隐私保护中排除的目录对 AI 助手始终不可见。",
    },
    {
      title: "常规接入模板",
      desc: "提供不含完整令牌的 Claude Code 命令、.mcp.json 与本地命令行（Stdio）配置模板。",
    },
    {
      title: "最近调用记录与只读工具",
      desc: "查看最近 50 条 AI 助手查询记录及当前启用的 10 个只读工具。",
    },
  ];

  return (
    <div className="flex flex-col gap-3" data-testid="v316-mcp-advanced-tab">
      {sections.map((item) => (
        <Card
          key={item.title}
          size="small"
          title={item.title}
          style={{ borderColor: token.colorBorderSecondary }}
        >
          <Typography.Text type="secondary" className="micro">
            {item.desc}
          </Typography.Text>
        </Card>
      ))}
    </div>
  );
}
