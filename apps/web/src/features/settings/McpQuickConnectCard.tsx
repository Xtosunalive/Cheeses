import { toast } from "@/lib/toast";
import type { McpConnectionInfoResponse } from "@cheeses/shared";
import { Button, Card, Modal, Segmented, Tooltip, Typography, theme } from "antd";
import { ChevronRight, Copy, Download } from "lucide-react";
import { useMemo, useState } from "react";

export interface McpQuickConnectCardProps {
  readonly info: McpConnectionInfoResponse;
}

type ConnectTab = "claude_code" | "json" | "stdio";

const TOKEN_PLACEHOLDER = "<YOUR_MCP_TOKEN>";

/** POSIX sh / bash / zsh 安全单引号引用：免疫括号、空格、$、反引号等全部 Shell 元字符。 */
function posixShellQuote(arg: string): string {
  if (/^[A-Za-z0-9_./:@%+=,-]+$/.test(arg)) return arg;
  return `'${arg.replace(/'/g, "'\\''")}'`;
}

/** 构造纯只读 `.mcp.json` 与接入命令（默认使用占位符；仅一次性弹窗可显式传入明文令牌在内存拼接）。 */
export function buildQuickConnectPayloads(
  info: McpConnectionInfoResponse,
  tokenOverride?: string,
): {
  readonly cliCommand: string;
  readonly mcpJsonText: string;
  readonly stdioCommand: string;
} {
  const effectiveToken = tokenOverride?.trim() ? tokenOverride.trim() : TOKEN_PLACEHOLDER;
  const url = info.http_config.url;
  const cliCommand = `claude mcp add --transport http cheeses ${posixShellQuote(url)} --header ${posixShellQuote(`Authorization: Bearer ${effectiveToken}`)}`;
  const mcpJson = {
    mcpServers: {
      cheeses: {
        type: "http",
        url,
        headers: {
          Authorization: `Bearer ${effectiveToken}`,
        },
      },
    },
  };
  const mcpJsonText = JSON.stringify(mcpJson, null, 2);
  const libraryDir = info.stdio_config.env.CHEESES_LIBRARY_DIR || "<YOUR_LIBRARY_DIR>";
  const stdioBin = [info.stdio_config.command, ...info.stdio_config.args]
    .map(posixShellQuote)
    .join(" ");
  const stdioCommand = `CHEESES_LIBRARY_DIR=${posixShellQuote(libraryDir)} CHEESES_MCP_BEARER_TOKEN=${posixShellQuote(effectiveToken)} ${stdioBin}`;
  return { cliCommand, mcpJsonText, stdioCommand };
}

function buildAuthorizationSummary(info: McpConnectionInfoResponse): string {
  let port = "80";
  try {
    const parsed = new URL(info.http_config.url);
    port = parsed.port || (parsed.protocol === "https:" ? "443" : "80");
  } catch {
    port = "未知";
  }
  return [
    `HTTP 与 CLI 复用 127.0.0.1:${port}`,
    `已开放概念 ${info.authorized_concepts_count} 个、知识域 ${info.authorized_domains_count} 个`,
    "目录原段需单独授权",
    "排除目录始终隐藏",
  ].join("；");
}

async function copyText(text: string, successLabel: string): Promise<void> {
  try {
    await navigator.clipboard.writeText(text);
    toast.success(successLabel);
  } catch {
    toast.error("复制失败，请手动选中复制。");
  }
}

function downloadMcpJson(content: string): void {
  const blob = new Blob([`${content}\n`], { type: "application/json;charset=utf-8" });
  const objectUrl = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = objectUrl;
  anchor.download = ".mcp.json";
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  window.setTimeout(() => URL.revokeObjectURL(objectUrl), 1000);
  toast.success("已下载 .mcp.json");
}

/**
 * 设置 → MCP →「快速接入」卡（v3.12 W1 / #243）：
 * 主卡收紧为单行紧凑入口，点击「查看配置」在弹窗内切换：
 * - Claude Code 官方 CLI；
 * - 通用 JSON（含下载 `.mcp.json`）；
 * - 本地 Stdio 启动命令。
 */
export function McpQuickConnectCard({ info }: McpQuickConnectCardProps) {
  const { token } = theme.useToken();
  const [modalOpen, setModalOpen] = useState(false);
  const [tab, setTab] = useState<ConnectTab>("claude_code");
  const { cliCommand, mcpJsonText, stdioCommand } = useMemo(
    () => buildQuickConnectPayloads(info),
    [info],
  );

  const codeBoxStyle = {
    background: token.colorFillQuaternary,
    border: `1px solid ${token.colorBorderSecondary}`,
    color: token.colorText,
  };

  const tabMeta: Record<
    ConnectTab,
    { readonly testId: string; readonly content: string; readonly copySuccess: string }
  > = {
    claude_code: {
      testId: "mcp-quick-connect-cli",
      content: cliCommand,
      copySuccess: "已复制接入命令",
    },
    json: {
      testId: "mcp-quick-connect-json",
      content: mcpJsonText,
      copySuccess: "已复制 JSON 配置",
    },
    stdio: {
      testId: "mcp-quick-connect-stdio",
      content: stdioCommand,
      copySuccess: "已复制 Stdio 命令",
    },
  };

  const activeTab = tabMeta[tab];

  return (
    <>
      <Card size="small" title="快速接入" data-testid="mcp-quick-connect-card">
        <div className="flex items-center justify-between gap-3">
          <Typography.Text type="secondary">
            使用命名令牌连接 Claude Code 或本地客户端
          </Typography.Text>
          <Button
            size="small"
            icon={<ChevronRight aria-hidden="true" />}
            iconPlacement="end"
            onClick={() => setModalOpen(true)}
            data-testid="btn-mcp-quick-connect-open"
          >
            查看配置
          </Button>
        </div>
      </Card>

      <Modal
        title="快速接入配置"
        open={modalOpen}
        onCancel={() => setModalOpen(false)}
        footer={null}
        destroyOnHidden
        width={600}
        data-testid="mcp-quick-connect-modal"
      >
        <div className="space-y-3">
          <Typography.Text type="secondary" data-testid="mcp-quick-connect-summary">
            {buildAuthorizationSummary(info)}
          </Typography.Text>
          <div className="flex items-center justify-between gap-2">
            <Segmented<ConnectTab>
              size="small"
              value={tab}
              onChange={setTab}
              options={[
                { label: "Claude Code", value: "claude_code" },
                { label: "通用 JSON", value: "json" },
                { label: "本地 Stdio", value: "stdio" },
              ]}
              aria-label="接入方式切换"
              data-testid="mcp-quick-connect-tabs"
            />
            <div className="flex items-center gap-1">
              {tab === "json" ? (
                <Tooltip title="下载 .mcp.json">
                  <Button
                    size="small"
                    icon={<Download aria-hidden="true" />}
                    aria-label="下载 .mcp.json"
                    onClick={() => downloadMcpJson(mcpJsonText)}
                    data-testid="btn-download-mcp-json"
                  />
                </Tooltip>
              ) : null}
              <Tooltip title="复制配置">
                <Button
                  size="small"
                  icon={<Copy aria-hidden="true" />}
                  aria-label="复制配置"
                  onClick={() => void copyText(activeTab.content, activeTab.copySuccess)}
                  data-testid="btn-copy-mcp-connect"
                />
              </Tooltip>
            </div>
          </div>

          <pre
            className="m-0 whitespace-pre-wrap break-all rounded-[6px] p-3 font-mono micro leading-relaxed"
            style={codeBoxStyle}
            data-testid={activeTab.testId}
          >
            {activeTab.content}
          </pre>
        </div>
      </Modal>
    </>
  );
}
