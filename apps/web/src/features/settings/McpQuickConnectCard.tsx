import { toast } from "@/lib/toast";
import type { McpConnectionInfoResponse } from "@cheeses/shared";
import { Button, Card, Collapse, Segmented, Typography, theme } from "antd";
import { Copy, Download } from "lucide-react";
import { useMemo, useState } from "react";

export interface McpQuickConnectCardProps {
  readonly info: McpConnectionInfoResponse;
}

type ConnectTab = "claude_code" | "json";

const TOKEN_PLACEHOLDER = "<YOUR_MCP_TOKEN>";

/** POSIX sh / bash / zsh 安全单引号引用：免疫括号、空格、$、反引号等全部 Shell 元字符。 */
function posixShellQuote(arg: string): string {
  if (/^[A-Za-z0-9_./:@%+=,-]+$/.test(arg)) return arg;
  return `'${arg.replace(/'/g, "'\\''")}'`;
}

/** 构造纯只读 `.mcp.json` 配置对象（严禁内嵌本机明文令牌，统一使用占位符引导命名令牌）。 */
export function buildQuickConnectPayloads(info: McpConnectionInfoResponse): {
  readonly cliCommand: string;
  readonly mcpJsonText: string;
  readonly stdioCommand: string;
} {
  const url = info.http_config.url;
  const cliCommand = `claude mcp add --transport http cheeses ${posixShellQuote(url)} --header "Authorization: Bearer ${TOKEN_PLACEHOLDER}"`;
  const mcpJson = {
    mcpServers: {
      cheeses: {
        type: "http",
        url,
        headers: {
          Authorization: `Bearer ${TOKEN_PLACEHOLDER}`,
        },
      },
    },
  };
  const mcpJsonText = JSON.stringify(mcpJson, null, 2);
  const libraryDir = info.stdio_config.env.CHEESES_LIBRARY_DIR || "<YOUR_LIBRARY_DIR>";
  const stdioBin = [info.stdio_config.command, ...info.stdio_config.args]
    .map(posixShellQuote)
    .join(" ");
  const stdioCommand = `CHEESES_LIBRARY_DIR=${posixShellQuote(libraryDir)} CHEESES_MCP_BEARER_TOKEN=${posixShellQuote(TOKEN_PLACEHOLDER)} ${stdioBin}`;
  return { cliCommand, mcpJsonText, stdioCommand };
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
 * 设置 → MCP →「快速接入」卡（v3.11 W3 / ADR-134）：
 * 纯只读引导（不写入用户本机任意项目目录）：
 * - Claude Code 官方 CLI 一键复制；
 * - 通用 JSON 预览、一键复制与下载 `.mcp.json`；
 * - 折叠「本地 Stdio 启动命令」。
 */
export function McpQuickConnectCard({ info }: McpQuickConnectCardProps) {
  const { token } = theme.useToken();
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

  return (
    <Card
      size="small"
      title="快速接入"
      extra={
        <Segmented<ConnectTab>
          size="small"
          value={tab}
          onChange={setTab}
          options={[
            { label: "Claude Code", value: "claude_code" },
            { label: "通用 JSON", value: "json" },
          ]}
          aria-label="接入方式切换"
          data-testid="mcp-quick-connect-tabs"
        />
      }
      data-testid="mcp-quick-connect-card"
    >
      <div className="space-y-3">
        <Typography.Text type="secondary" className="micro block">
          将命令或配置中的 <code>{TOKEN_PLACEHOLDER}</code>{" "}
          替换为上方「命名令牌」签发的令牌即可接入。
        </Typography.Text>

        {tab === "claude_code" ? (
          <div className="space-y-2" data-testid="mcp-quick-connect-cli">
            <pre
              className="m-0 overflow-x-auto rounded-[6px] p-3 font-mono micro leading-relaxed"
              style={codeBoxStyle}
            >
              {cliCommand}
            </pre>
            <div className="flex justify-end">
              <Button
                size="small"
                type="primary"
                icon={<Copy aria-hidden="true" />}
                onClick={() => void copyText(cliCommand, "已复制接入命令")}
                data-testid="btn-copy-mcp-cli"
              >
                复制命令
              </Button>
            </div>
          </div>
        ) : (
          <div className="space-y-2" data-testid="mcp-quick-connect-json">
            <pre
              className="m-0 overflow-x-auto rounded-[6px] p-3 font-mono micro leading-relaxed"
              style={codeBoxStyle}
            >
              {mcpJsonText}
            </pre>
            <div className="flex justify-end gap-2">
              <Button
                size="small"
                icon={<Download aria-hidden="true" />}
                onClick={() => downloadMcpJson(mcpJsonText)}
                data-testid="btn-download-mcp-json"
              >
                下载 .mcp.json
              </Button>
              <Button
                size="small"
                type="primary"
                icon={<Copy aria-hidden="true" />}
                onClick={() => void copyText(mcpJsonText, "已复制 JSON 配置")}
                data-testid="btn-copy-mcp-json"
              >
                复制 JSON
              </Button>
            </div>
          </div>
        )}

        <Collapse
          size="small"
          ghost
          items={[
            {
              key: "stdio",
              label: (
                <Typography.Text type="secondary" className="micro">
                  本地 Stdio 启动命令
                </Typography.Text>
              ),
              children: (
                <div className="space-y-2" data-testid="mcp-quick-connect-stdio">
                  <Typography.Text type="secondary" className="micro block">
                    适用于 macOS / Linux 终端（bash / zsh / sh）；将{" "}
                    <code>{TOKEN_PLACEHOLDER}</code> 替换为命名令牌。
                  </Typography.Text>
                  <pre
                    className="m-0 overflow-x-auto rounded-[6px] p-2.5 font-mono micro leading-relaxed"
                    style={codeBoxStyle}
                  >
                    {stdioCommand}
                  </pre>
                  <div className="flex justify-end">
                    <Button
                      size="small"
                      icon={<Copy aria-hidden="true" />}
                      onClick={() => void copyText(stdioCommand, "已复制 Stdio 命令")}
                      data-testid="btn-copy-mcp-stdio"
                    >
                      复制命令
                    </Button>
                  </div>
                </div>
              ),
            },
          ]}
        />
      </div>
    </Card>
  );
}
