import {
  Button,
  Card,
  Checkbox,
  Input,
  Select,
  Space,
  Switch,
  Tooltip,
  Typography,
  theme,
} from "antd";
import { ArrowLeft, Plus, RefreshCw, X } from "lucide-react";
import { useState } from "react";
import { type V312ReturnContext, V312_DEMO_DOC_LINES } from "./v312-demo-data";

function StatusDot({ color, label }: { readonly color: string; readonly label: string }) {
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

const MODEL_SLOTS = [
  { title: "对话模型", endpoint: "https://api.openai.com/v1", model: "gpt-4o-mini" },
  { title: "语义检索模型", endpoint: "http://127.0.0.1:11434/v1", model: "bge-m3" },
] as const;

export function V312ModelsScene() {
  const { token } = theme.useToken();
  const [syncing, setSyncing] = useState(false);
  const [lastSyncedAt, setLastSyncedAt] = useState("刚刚");

  const handleSyncIndex = () => {
    if (syncing) return;
    setSyncing(true);
    window.setTimeout(() => {
      setSyncing(false);
      setLastSyncedAt("刚刚更新");
    }, 500);
  };

  return (
    <div className="flex flex-col gap-4" data-testid="v312-models-scene">
      {MODEL_SLOTS.map((slot) => (
        <Card
          key={slot.title}
          size="small"
          title={slot.title}
          extra={<StatusDot color={token.colorSuccess} label="已连接" />}
        >
          <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
            <div>
              <Typography.Text type="secondary">接口地址</Typography.Text>
              <Input className="mt-1" defaultValue={slot.endpoint} readOnly />
            </div>
            <div>
              <Typography.Text type="secondary">模型名称</Typography.Text>
              <Input className="mt-1" defaultValue={slot.model} readOnly />
            </div>
          </div>
        </Card>
      ))}
      <Card
        size="small"
        title="向量索引"
        extra={
          <Button size="small" icon={<RefreshCw />} loading={syncing} onClick={handleSyncIndex}>
            立即更新
          </Button>
        }
      >
        <div className="flex flex-wrap items-center justify-between gap-3">
          <StatusDot
            color={syncing ? token.colorWarning : token.colorSuccess}
            label={syncing ? "索引更新中" : `已同步（${lastSyncedAt}）`}
          />
          <Typography.Text type="secondary">已索引文档 142 · 片段 1,860</Typography.Text>
        </div>
        <Typography.Text type="secondary" className="mt-2 block">
          索引范围遵循全局排除目录与隐私脱敏规则。
        </Typography.Text>
      </Card>
    </div>
  );
}

const BUILTIN_PII_ITEMS = ["姓名", "手机号", "邮箱", "身份证号"] as const;

const ORG_DERIVED_FIELDS = [
  { key: "name", label: "姓名", enabled: true },
  { key: "alias", label: "花名", enabled: true },
  { key: "phone", label: "手机号", enabled: true },
  { key: "email", label: "邮箱", enabled: false },
];

const ORG_READONLY_SAMPLES = ["张明（研发中心）", "李静（产品部）", "138****9021"] as const;

function RemovableChip({
  label,
  tooltip,
  ariaLabel,
  disabled,
  onRemove,
}: {
  readonly label: string;
  readonly tooltip: string;
  readonly ariaLabel: string;
  readonly disabled?: boolean;
  readonly onRemove: () => void;
}) {
  const { token } = theme.useToken();
  return (
    <span
      className="inline-flex items-center gap-1.5 rounded px-2 py-0.5"
      style={{
        backgroundColor: token.colorFillQuaternary,
        border: `1px solid ${token.colorBorderSecondary}`,
      }}
    >
      <Typography.Text>{label}</Typography.Text>
      <Tooltip title={tooltip}>
        <Button
          type="text"
          size="small"
          icon={<X />}
          aria-label={ariaLabel}
          disabled={disabled}
          onClick={onRemove}
        />
      </Tooltip>
    </span>
  );
}

export function V312PrivacyScene() {
  const { token } = theme.useToken();
  const [enabled, setEnabled] = useState(true);
  const [cloudMode, setCloudMode] = useState<"mask" | "skip">("mask");
  const [customItems, setCustomItems] = useState(["内部项目代号", "合同编号"]);
  const [newCustomItem, setNewCustomItem] = useState("");
  const [allowlist, setAllowlist] = useState(["Cheeses", "MCP"]);

  const handleAddCustom = () => {
    const trimmed = newCustomItem.trim();
    if (!trimmed || customItems.includes(trimmed)) return;
    setCustomItems((prev) => [...prev, trimmed]);
    setNewCustomItem("");
  };

  return (
    <div className="flex flex-col gap-4" data-testid="v312-privacy-scene">
      <Card
        size="small"
        title="保护开关与处理方式"
        extra={<Switch checked={enabled} onChange={setEnabled} aria-label="隐私保护总开关" />}
      >
        <div className="flex flex-wrap items-center justify-between gap-3">
          <Typography.Text type="secondary">云端发送处理方式</Typography.Text>
          <Select
            value={cloudMode}
            disabled={!enabled}
            onChange={setCloudMode}
            style={{ width: 220 }}
            options={[
              { value: "mask", label: "自动隐藏后还原" },
              { value: "skip", label: "含隐私则跳过" },
            ]}
          />
        </div>
      </Card>

      <Card size="small" title="保护内容清单">
        <div className="flex flex-col gap-3">
          <div className="flex flex-wrap gap-4">
            {BUILTIN_PII_ITEMS.map((label) => (
              <Checkbox key={label} defaultChecked disabled={!enabled}>
                {label}
              </Checkbox>
            ))}
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Input
              value={newCustomItem}
              onChange={(e) => setNewCustomItem(e.target.value)}
              onPressEnter={handleAddCustom}
              placeholder="新增自定义识别词"
              style={{ maxWidth: 240 }}
              disabled={!enabled}
            />
            <Tooltip title="添加自定义保护项">
              <Button
                icon={<Plus />}
                aria-label="添加自定义保护项"
                onClick={handleAddCustom}
                disabled={!enabled || !newCustomItem.trim()}
              />
            </Tooltip>
          </div>
          <div className="flex flex-wrap gap-2">
            {customItems.map((item) => (
              <RemovableChip
                key={item}
                label={item}
                tooltip="移除自定义保护项"
                ariaLabel={`移除 ${item}`}
                disabled={!enabled}
                onRemove={() => setCustomItems((prev) => prev.filter((x) => x !== item))}
              />
            ))}
          </div>
        </div>
      </Card>

      <Card
        size="small"
        title="组织保护项"
        extra={<Typography.Text type="secondary">只读不可修改</Typography.Text>}
      >
        <div className="flex flex-col gap-3">
          <div className="flex flex-wrap items-center gap-4">
            {ORG_DERIVED_FIELDS.map((field) => (
              <StatusDot
                key={field.key}
                color={field.enabled ? token.colorSuccess : token.colorTextQuaternary}
                label={`${field.label}（${field.enabled ? "已启用" : "已停用"}）`}
              />
            ))}
          </div>
          <div
            className="flex flex-wrap gap-3 rounded p-2.5"
            style={{ backgroundColor: token.colorFillQuaternary }}
          >
            {ORG_READONLY_SAMPLES.map((text) => (
              <Typography.Text key={text} type="secondary">
                {text}
              </Typography.Text>
            ))}
          </div>
        </div>
      </Card>

      <Card size="small" title="放行白名单">
        <Space wrap>
          {allowlist.map((item) => (
            <RemovableChip
              key={item}
              label={item}
              tooltip="从白名单移除"
              ariaLabel={`从白名单移除 ${item}`}
              onRemove={() => setAllowlist((prev) => prev.filter((x) => x !== item))}
            />
          ))}
        </Space>
      </Card>
    </div>
  );
}

export function V312SimplePlaceholderScene({ title }: { readonly title: string }) {
  return (
    <Card size="small" title={title} data-testid="v312-placeholder-scene">
      <Typography.Text type="secondary">此页配置与现行版本保持一致</Typography.Text>
    </Card>
  );
}

export function V312DocumentReturnScene({
  context,
  onReturnToMcp,
}: {
  readonly context: V312ReturnContext;
  readonly onReturnToMcp: () => void;
}) {
  const { token } = theme.useToken();
  const lines = V312_DEMO_DOC_LINES[context.documentId] ?? [];

  return (
    <div className="flex flex-col gap-3" data-testid="v312-doc-return-scene">
      <div
        className="flex flex-wrap items-center justify-between gap-3 rounded-lg px-3 py-2"
        style={{
          backgroundColor: token.colorBgContainer,
          border: `1px solid ${token.colorBorderSecondary}`,
        }}
      >
        <div className="flex items-center gap-2">
          <Button
            icon={<ArrowLeft />}
            aria-label="返回检索测试"
            onClick={onReturnToMcp}
            data-testid="v312-return-to-mcp-btn"
          >
            返回检索测试
          </Button>
          <Typography.Text strong>{context.documentTitle}</Typography.Text>
        </div>
        <Typography.Text type="secondary">
          第 {context.startLine}–{context.endLine} 行
        </Typography.Text>
      </div>

      <Card size="small">
        <div className="flex flex-col">
          {lines.map(({ line, text }, idx) => {
            const isHighlighted = line >= context.startLine && line <= context.endLine;
            const prevLine = lines[idx - 1]?.line ?? null;
            const nextLine = lines[idx + 1]?.line ?? null;
            const isPrevHighlighted =
              prevLine !== null && prevLine >= context.startLine && prevLine <= context.endLine;
            const isNextHighlighted =
              nextLine !== null && nextLine >= context.startLine && nextLine <= context.endLine;
            const radiusClass = isHighlighted
              ? `${!isPrevHighlighted ? "rounded-t" : ""} ${!isNextHighlighted ? "rounded-b" : ""}`
              : "rounded";
            return (
              <div
                key={line}
                className={`flex items-start gap-3 px-2 py-1 ${radiusClass}`}
                style={{
                  backgroundColor: isHighlighted ? token.colorFillSecondary : "transparent",
                  borderLeft: isHighlighted
                    ? `2px solid ${token.colorPrimary}`
                    : "2px solid transparent",
                }}
                data-highlighted={isHighlighted ? "true" : "false"}
              >
                <Typography.Text
                  type="secondary"
                  className="w-8 shrink-0 select-none text-right tabular-nums"
                >
                  {line}
                </Typography.Text>
                <Typography.Text className="min-w-0 flex-1 whitespace-pre-wrap">
                  {text}
                </Typography.Text>
              </div>
            );
          })}
        </div>
      </Card>
    </div>
  );
}
