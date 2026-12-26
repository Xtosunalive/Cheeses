import { toast } from "@/lib/toast";
import {
  Button,
  Card,
  Checkbox,
  Empty,
  Input,
  Modal,
  Popconfirm,
  Segmented,
  Tooltip,
  Typography,
  theme,
} from "antd";
import { ChevronRight, Copy, Download, Plus, Trash2 } from "lucide-react";
import { useState } from "react";
import {
  type V312DemoToken,
  V312_DEMO_DOMAINS,
  V312_DEMO_QUICK_CONNECT,
  V312_DEMO_TOKENS,
} from "./v312-demo-data";

type ConnectTab = "claudeCode" | "genericJson" | "stdioCommand";
type TokenExpiryOption = 30 | 90 | 365 | "never";

const EXPIRY_OPTIONS: Array<{ label: string; value: TokenExpiryOption }> = [
  { label: "30 天", value: 30 },
  { label: "90 天", value: 90 },
  { label: "365 天", value: 365 },
  { label: "永不过期", value: "never" },
];
const CONNECT_OPTIONS: Array<{ label: string; value: ConnectTab }> = [
  { label: "Claude Code", value: "claudeCode" },
  { label: "通用 JSON", value: "genericJson" },
  { label: "本地 Stdio", value: "stdioCommand" },
];
const DEMO_ONCE_PLAINTEXT = "chs_demo_once_placeholder";

async function copyText(text: string, label: string): Promise<void> {
  try {
    await navigator.clipboard.writeText(text);
    toast.success(label);
  } catch {
    toast.error("复制失败，请手动复制");
  }
}

function downloadMcpJson(content: string): void {
  const blob = new Blob([`${content}\n`], { type: "application/json;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = ".mcp.json";
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  toast.success("已下载 .mcp.json");
}

export function V312TokensCard() {
  const { token } = theme.useToken();
  const [tokens, setTokens] = useState<V312DemoToken[]>(() => [...V312_DEMO_TOKENS]);
  const [createOpen, setCreateOpen] = useState(false);
  const [newTokenName, setNewTokenName] = useState("");
  const [newTokenDomains, setNewTokenDomains] = useState<string[]>([]);
  const [newTokenExpiry, setNewTokenExpiry] = useState<TokenExpiryOption>(90);
  const [createError, setCreateError] = useState<string | null>(null);
  const [onceTokenVisible, setOnceTokenVisible] = useState(false);

  const handleCreateToken = () => {
    const trimmed = newTokenName.trim();
    if (!trimmed) return setCreateError("请填写令牌名称");
    if (newTokenDomains.length === 0) return setCreateError("至少选择 1 个知识域");
    const domainNames = V312_DEMO_DOMAINS.filter((d) => newTokenDomains.includes(d.id)).map(
      (d) => d.name,
    );
    const expiresLabel = newTokenExpiry === "never" ? "永不过期" : `${newTokenExpiry} 天后过期`;
    setTokens((prev) => [
      {
        id: `tok-${Date.now()}`,
        name: trimmed,
        masked: "chs_demo_••••_once",
        domains: domainNames,
        expiresLabel,
      },
      ...prev,
    ]);
    setCreateOpen(false);
    setNewTokenName("");
    setNewTokenDomains([]);
    setNewTokenExpiry(90);
    setCreateError(null);
    setOnceTokenVisible(true);
  };

  return (
    <>
      <Card
        size="small"
        title="命名令牌"
        extra={
          <Tooltip title="新建令牌">
            <Button
              type="text"
              size="small"
              icon={<Plus aria-hidden="true" />}
              aria-label="新建令牌"
              onClick={() => {
                setCreateError(null);
                setCreateOpen(true);
              }}
            />
          </Tooltip>
        }
      >
        {tokens.length === 0 ? (
          <Empty description="暂无命名令牌" image={Empty.PRESENTED_IMAGE_SIMPLE} />
        ) : (
          <div
            className="flex flex-col divide-y"
            style={{ borderColor: token.colorBorderSecondary }}
          >
            {tokens.map((item) => (
              <div
                key={item.id}
                className="flex items-center justify-between gap-3 py-2 first:pt-0 last:pb-0"
                style={{ borderColor: token.colorBorderSecondary }}
              >
                <div className="min-w-0 flex-1 space-y-0.5">
                  <div className="flex flex-wrap items-center gap-2">
                    <Typography.Text strong>{item.name}</Typography.Text>
                    <Typography.Text code className="micro">
                      {item.masked}
                    </Typography.Text>
                  </div>
                  <div className="flex flex-wrap items-center gap-3">
                    <Typography.Text type="secondary" className="micro">
                      {item.domains.join("、")}
                    </Typography.Text>
                    <Typography.Text type="secondary" className="micro tabular-nums">
                      {item.expiresLabel}
                    </Typography.Text>
                  </div>
                </div>
                <Popconfirm
                  title="确认吊销该令牌？"
                  description="吊销后使用此令牌的客户端将立即失效。"
                  okText="确认吊销"
                  cancelText="取消"
                  onConfirm={() => {
                    setTokens((prev) => prev.filter((t) => t.id !== item.id));
                    toast.success("令牌已吊销");
                  }}
                >
                  <Tooltip title="吊销令牌">
                    <Button
                      type="text"
                      size="small"
                      danger
                      icon={<Trash2 aria-hidden="true" />}
                      aria-label={`吊销令牌 ${item.name}`}
                    />
                  </Tooltip>
                </Popconfirm>
              </div>
            ))}
          </div>
        )}
      </Card>

      <Modal
        open={createOpen}
        title="新建命名令牌"
        okText="创建"
        cancelText="取消"
        onOk={handleCreateToken}
        onCancel={() => setCreateOpen(false)}
        destroyOnHidden
      >
        <div className="space-y-3 pt-2">
          <div className="space-y-1">
            <Typography.Text>令牌名称</Typography.Text>
            <Input
              value={newTokenName}
              maxLength={60}
              placeholder="例如：Claude Code 本机"
              onChange={(e) => setNewTokenName(e.target.value)}
            />
          </div>
          <div className="space-y-1">
            <Typography.Text>绑定知识域</Typography.Text>
            <div className="flex flex-col items-start gap-1.5">
              {V312_DEMO_DOMAINS.map((domain) => (
                <Checkbox
                  key={domain.id}
                  checked={newTokenDomains.includes(domain.id)}
                  onChange={(e) =>
                    setNewTokenDomains((prev) =>
                      e.target.checked
                        ? [...prev, domain.id]
                        : prev.filter((id) => id !== domain.id),
                    )
                  }
                >
                  {domain.name}
                </Checkbox>
              ))}
            </div>
          </div>
          <div className="space-y-1">
            <Typography.Text className="block">有效期</Typography.Text>
            <Segmented<TokenExpiryOption>
              value={newTokenExpiry}
              onChange={setNewTokenExpiry}
              options={EXPIRY_OPTIONS}
            />
          </div>
          {createError ? <Typography.Text type="danger">{createError}</Typography.Text> : null}
        </div>
      </Modal>

      <Modal
        open={onceTokenVisible}
        title="令牌已创建"
        maskClosable={false}
        closable={false}
        footer={[
          <Button key="ok" type="primary" onClick={() => setOnceTokenVisible(false)}>
            我已保存
          </Button>,
        ]}
      >
        <div className="space-y-3">
          <Typography.Text type="secondary" className="block">
            明文令牌仅展示一次，关闭后不可再次查看。
          </Typography.Text>
          <div
            className="flex items-center justify-between gap-2 rounded-[6px] p-2.5"
            style={{
              background: token.colorFillQuaternary,
              border: `1px solid ${token.colorBorderSecondary}`,
            }}
          >
            <Typography.Text code>{DEMO_ONCE_PLAINTEXT}</Typography.Text>
            <Tooltip title="复制令牌">
              <Button
                type="text"
                size="small"
                icon={<Copy aria-hidden="true" />}
                aria-label="复制令牌"
                onClick={() => void copyText(DEMO_ONCE_PLAINTEXT, "已复制令牌明文")}
              />
            </Tooltip>
          </div>
        </div>
      </Modal>
    </>
  );
}

export function V312QuickConnectCard() {
  const { token } = theme.useToken();
  const [quickConnectOpen, setQuickConnectOpen] = useState(false);
  const [connectTab, setConnectTab] = useState<ConnectTab>("claudeCode");
  const connectContent = V312_DEMO_QUICK_CONNECT[connectTab];

  return (
    <>
      <Card size="small" title="快速接入">
        <div className="flex items-center justify-between gap-3">
          <Typography.Text type="secondary">
            使用命名令牌连接 Claude Code 或本地客户端
          </Typography.Text>
          <Button
            size="small"
            onClick={() => setQuickConnectOpen(true)}
            icon={<ChevronRight aria-hidden="true" />}
            iconPlacement="end"
          >
            查看配置
          </Button>
        </div>
      </Card>

      <Modal
        open={quickConnectOpen}
        title="快速接入配置"
        width={620}
        onCancel={() => setQuickConnectOpen(false)}
        footer={null}
      >
        <div className="space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <Segmented<ConnectTab>
              size="small"
              value={connectTab}
              onChange={setConnectTab}
              options={CONNECT_OPTIONS}
            />
            <div className="flex items-center gap-1">
              <Tooltip title="复制配置">
                <Button
                  type="text"
                  size="small"
                  icon={<Copy aria-hidden="true" />}
                  aria-label="复制配置"
                  onClick={() => void copyText(connectContent, "已复制接入配置")}
                />
              </Tooltip>
              {connectTab === "genericJson" ? (
                <Tooltip title="下载 .mcp.json">
                  <Button
                    type="text"
                    size="small"
                    icon={<Download aria-hidden="true" />}
                    aria-label="下载 .mcp.json"
                    onClick={() => downloadMcpJson(connectContent)}
                  />
                </Tooltip>
              ) : null}
            </div>
          </div>
          <pre
            className="m-0 whitespace-pre-wrap break-all rounded-[6px] p-3 font-mono micro leading-relaxed"
            style={{
              background: token.colorFillQuaternary,
              border: `1px solid ${token.colorBorderSecondary}`,
              color: token.colorText,
            }}
          >
            {connectContent}
          </pre>
        </div>
      </Modal>
    </>
  );
}
