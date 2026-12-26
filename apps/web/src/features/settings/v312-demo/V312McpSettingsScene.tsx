import { toast } from "@/lib/toast";
import {
  Button,
  Card,
  Checkbox,
  Collapse,
  Empty,
  Input,
  Modal,
  Popconfirm,
  Segmented,
  Switch,
  Tooltip,
  Typography,
  theme,
} from "antd";
import { ChevronRight, Copy, Download, Plus, RefreshCw, Save, Trash2 } from "lucide-react";
import { useMemo, useState } from "react";
import { V312McpTestCard } from "./V312McpTestCard";
import {
  type V312DemoPassageHit,
  type V312DemoToken,
  type V312PassageDetailLevel,
  type V312TestMode,
  V312_DEMO_DIRS,
  V312_DEMO_DOMAINS,
  V312_DEMO_MCP_LOGS,
  V312_DEMO_QUICK_CONNECT,
  V312_DEMO_TOKENS,
  V312_DEMO_TOOLS,
} from "./v312-demo-data";

export interface V312McpSettingsSceneProps {
  readonly queryInput: string;
  readonly submittedQuery: string;
  readonly mode: V312TestMode;
  readonly detailLevel: V312PassageDetailLevel;
  readonly focusedPassageId?: string | null;
  readonly onQueryInputChange: (value: string) => void;
  readonly onModeChange: (mode: V312TestMode) => void;
  readonly onDetailLevelChange: (level: V312PassageDetailLevel) => void;
  readonly onSubmitQuery: (query: string) => void;
  readonly onOpenPassageDocument: (hit: V312DemoPassageHit, hasDirDraft: boolean) => void;
}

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

function sameStringSet(a: readonly string[], b: readonly string[]): boolean {
  if (a.length !== b.length) return false;
  const setB = new Set(b);
  return a.every((item) => setB.has(item));
}

export function V312McpSettingsScene(props: V312McpSettingsSceneProps) {
  const {
    queryInput,
    submittedQuery,
    mode,
    detailLevel,
    focusedPassageId,
    onQueryInputChange,
    onModeChange,
    onDetailLevelChange,
    onSubmitQuery,
    onOpenPassageDocument,
  } = props;
  const { token } = theme.useToken();

  // 1. 开放范围
  const [enabledDomainIds, setEnabledDomainIds] = useState<string[]>(() =>
    V312_DEMO_DOMAINS.filter((d) => d.defaultEnabled).map((d) => d.id),
  );
  const openConceptCount = useMemo(() => {
    const enabled = new Set(enabledDomainIds);
    return V312_DEMO_DOMAINS.reduce(
      (sum, d) => (enabled.has(d.id) ? sum + d.conceptCount : sum),
      0,
    );
  }, [enabledDomainIds]);

  // 2. 开放给外部助手的目录
  const defaultDirs = useMemo(
    () => V312_DEMO_DIRS.filter((d) => !d.excluded && d.defaultEnabled).map((d) => d.path),
    [],
  );
  const [savedDirsEnabled, setSavedDirsEnabled] = useState(true);
  const [draftDirsEnabled, setDraftDirsEnabled] = useState(true);
  const [savedDirPaths, setSavedDirPaths] = useState<string[]>(defaultDirs);
  const [draftDirPaths, setDraftDirPaths] = useState<string[]>(defaultDirs);

  const hasDirDraft =
    draftDirsEnabled !== savedDirsEnabled || !sameStringSet(draftDirPaths, savedDirPaths);
  const isAuthorized = savedDirsEnabled && savedDirPaths.length > 0;

  // 3. 命名令牌
  const [tokens, setTokens] = useState<V312DemoToken[]>(() => [...V312_DEMO_TOKENS]);
  const [createOpen, setCreateOpen] = useState(false);
  const [newTokenName, setNewTokenName] = useState("");
  const [newTokenDomains, setNewTokenDomains] = useState<string[]>([]);
  const [newTokenExpiry, setNewTokenExpiry] = useState<TokenExpiryOption>(90);
  const [createError, setCreateError] = useState<string | null>(null);
  const [onceTokenVisible, setOnceTokenVisible] = useState(false);

  // 4. 快速接入弹窗
  const [quickConnectOpen, setQuickConnectOpen] = useState(false);
  const [connectTab, setConnectTab] = useState<ConnectTab>("claudeCode");

  // 6. 最近调用记录
  const logs = useMemo(() => [...V312_DEMO_MCP_LOGS].reverse(), []);

  const toggleItem = (
    setter: React.Dispatch<React.SetStateAction<string[]>>,
    id: string,
    checked: boolean,
  ) => {
    setter((prev) => (checked ? [...prev, id] : prev.filter((item) => item !== id)));
  };

  const handleSaveDirs = () => {
    setSavedDirsEnabled(draftDirsEnabled);
    setSavedDirPaths(draftDirPaths);
    toast.success("目录授权已保存");
  };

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

  const connectContent = V312_DEMO_QUICK_CONNECT[connectTab];

  return (
    <div className="flex flex-col gap-4" data-testid="v312-mcp-settings-scene">
      {/* 1. 开放范围 */}
      <Card
        size="small"
        title="开放范围"
        extra={
          <Typography.Text type="secondary" className="tabular-nums">
            {openConceptCount}
          </Typography.Text>
        }
      >
        <div className="flex flex-col items-start gap-2">
          {V312_DEMO_DOMAINS.map((domain) => (
            <Checkbox
              key={domain.id}
              checked={enabledDomainIds.includes(domain.id)}
              onChange={(e) => toggleItem(setEnabledDomainIds, domain.id, e.target.checked)}
            >
              <span>{domain.name}</span>
              <Typography.Text type="secondary" className="micro ml-2 tabular-nums">
                {domain.conceptCount}
              </Typography.Text>
            </Checkbox>
          ))}
        </div>
      </Card>

      {/* 2. 开放给外部助手的目录 */}
      <Card
        size="small"
        title="开放给外部助手的目录"
        extra={
          <div className="flex items-center gap-2">
            <Switch
              size="small"
              checked={draftDirsEnabled}
              onChange={setDraftDirsEnabled}
              aria-label="目录开放总开关"
            />
            <Tooltip title="保存目录设置">
              <Button
                type={hasDirDraft ? "primary" : "text"}
                size="small"
                disabled={!hasDirDraft}
                icon={<Save aria-hidden="true" />}
                aria-label="保存目录设置"
                onClick={handleSaveDirs}
              />
            </Tooltip>
          </div>
        }
      >
        <div className="flex flex-col items-start gap-2">
          {V312_DEMO_DIRS.map((dir) => (
            <Checkbox
              key={dir.path}
              disabled={dir.excluded || !draftDirsEnabled}
              checked={!dir.excluded && draftDirPaths.includes(dir.path)}
              onChange={(e) => toggleItem(setDraftDirPaths, dir.path, e.target.checked)}
            >
              <Typography.Text type={dir.excluded ? "secondary" : undefined}>
                {dir.label}
              </Typography.Text>
              {dir.excluded ? (
                <Typography.Text type="secondary" className="micro ml-2">
                  已排除
                </Typography.Text>
              ) : null}
            </Checkbox>
          ))}
        </div>
      </Card>

      {/* 3. 命名令牌 */}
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

      {/* 4. 快速接入 */}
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

      {/* 5. 检索测试 */}
      <V312McpTestCard
        queryInput={queryInput}
        submittedQuery={submittedQuery}
        mode={mode}
        detailLevel={detailLevel}
        hasDirDraft={hasDirDraft}
        isAuthorized={isAuthorized}
        focusedPassageId={focusedPassageId}
        onQueryInputChange={onQueryInputChange}
        onModeChange={onModeChange}
        onDetailLevelChange={onDetailLevelChange}
        onSubmitQuery={onSubmitQuery}
        onOpenPassageDocument={(hit) => onOpenPassageDocument(hit, hasDirDraft)}
      />

      {/* 6. 最近调用记录 */}
      <Card
        size="small"
        title="最近调用记录"
        extra={
          <Tooltip title="刷新调用记录">
            <Button
              type="text"
              size="small"
              icon={<RefreshCw aria-hidden="true" />}
              aria-label="刷新调用记录"
              onClick={() => toast.success("已刷新")}
            />
          </Tooltip>
        }
      >
        <div className="flex flex-col divide-y" style={{ borderColor: token.colorBorderSecondary }}>
          {logs.map((row) => (
            <div
              key={row.id}
              className="flex flex-wrap items-center justify-between gap-2 py-2 first:pt-0 last:pb-0"
              style={{ borderColor: token.colorBorderSecondary }}
            >
              <div className="flex min-w-0 flex-1 items-center gap-2">
                <span
                  aria-hidden="true"
                  className="inline-block h-1.5 w-1.5 shrink-0 rounded-full"
                  style={{
                    background: row.status === "ok" ? token.colorSuccess : token.colorWarning,
                  }}
                />
                <Typography.Text strong>{row.tokenName}</Typography.Text>
                <Typography.Text code className="micro">
                  {row.toolName}
                </Typography.Text>
                <Typography.Text type="secondary" className="micro truncate">
                  {row.querySummary}
                </Typography.Text>
              </div>
              <div className="flex shrink-0 items-center gap-3">
                <Typography.Text type="secondary" className="micro tabular-nums">
                  {row.durationMs} ms
                </Typography.Text>
                <Typography.Text type="secondary" className="micro tabular-nums">
                  {row.time}
                </Typography.Text>
              </div>
            </div>
          ))}
        </div>
      </Card>

      {/* 7. 只读工具 */}
      <Card
        size="small"
        title="只读工具"
        extra={
          <Typography.Text type="secondary" className="tabular-nums">
            {V312_DEMO_TOOLS.length}
          </Typography.Text>
        }
      >
        <Collapse
          size="small"
          defaultActiveKey={[]}
          items={[
            {
              key: "tools",
              label: "展开查看",
              children: (
                <div className="flex flex-col gap-1.5">
                  {V312_DEMO_TOOLS.map((tool) => (
                    <div key={tool.name} className="flex items-center gap-3">
                      <Typography.Text>{tool.label}</Typography.Text>
                      <Typography.Text code type="secondary" className="micro">
                        {tool.name}
                      </Typography.Text>
                    </div>
                  ))}
                </div>
              ),
            },
          ]}
        />
      </Card>

      {/* 新建命名令牌弹窗 */}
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
                  onChange={(e) => toggleItem(setNewTokenDomains, domain.id, e.target.checked)}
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

      {/* 一次性明文令牌弹窗 */}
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

      {/* 快速接入只读配置弹窗 */}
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
    </div>
  );
}
