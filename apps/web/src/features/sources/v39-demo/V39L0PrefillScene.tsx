import { Alert, Button, Card, Input, Segmented, Space, Typography, theme } from "antd";
import { useEffect, useState } from "react";
import { DEMO_L0_PREFILL_SUMMARY, DEMO_PENDING_KEPT } from "./v39-demo-data";

export type L0PrefillMode = "pending-l0" | "selection-l0" | "empty-no-l0";

export interface V39L0PrefillSceneProps {
  initialMode?: L0PrefillMode;
  initialName?: string;
  initialLineNo?: number;
  initialL0?: string | null;
  hideModeSwitch?: boolean;
  onConfirm?: () => void;
  onCancel?: () => void;
}

const MODE_OPTIONS: Array<{ label: string; value: L0PrefillMode }> = [
  { label: "待确认概念（已预填 L0）", value: "pending-l0" },
  { label: "划词新建概念（已预填 L0）", value: "selection-l0" },
  { label: "无 L0 自然留空", value: "empty-no-l0" },
];

function resolveDefaults(
  targetMode: L0PrefillMode,
  initialName?: string,
  initialLineNo?: number,
  initialL0?: string | null,
) {
  const defaultPending = DEMO_PENDING_KEPT[0];
  if (targetMode === "pending-l0") {
    return {
      name: defaultPending?.name ?? "上下文工程",
      summary: defaultPending?.l0 ?? DEMO_L0_PREFILL_SUMMARY,
      lineNo: defaultPending?.lineNo ?? 42,
      excerpt: defaultPending?.excerpt ?? "上下文工程强调在有限窗口内按任务阶段组织检索与摘要。",
      hasL0: true,
    };
  }
  if (targetMode === "selection-l0") {
    return {
      name: initialName ?? "渐进式披露",
      summary: initialL0 ?? DEMO_L0_PREFILL_SUMMARY,
      lineNo: initialLineNo ?? 58,
      excerpt: "先展示最小可用上下文，再按交互深度逐步展开细节与原文引用。",
      hasL0: initialL0 !== null,
    };
  }
  return {
    name: "未索引随笔概念",
    summary: "",
    lineNo: 96,
    excerpt: "该段落尚未生成 L0 摘要，新建或确认时保持简介自然留空。",
    hasL0: false,
  };
}

export function V39L0PrefillScene({
  initialMode = "pending-l0",
  initialName,
  initialLineNo,
  initialL0,
  hideModeSwitch = false,
  onConfirm,
  onCancel,
}: V39L0PrefillSceneProps) {
  const { token } = theme.useToken();
  const [mode, setMode] = useState<L0PrefillMode>(initialMode);

  const defaults = resolveDefaults(mode, initialName, initialLineNo, initialL0);
  const [conceptName, setConceptName] = useState(defaults.name);
  const [summary, setSummary] = useState(defaults.summary);
  const [highlights, setHighlights] = useState("");
  const [savedNotice, setSavedNotice] = useState(false);

  useEffect(() => {
    const next = resolveDefaults(mode, initialName, initialLineNo, initialL0);
    setConceptName(next.name);
    setSummary(next.summary);
    setHighlights("");
    setSavedNotice(false);
  }, [mode, initialName, initialLineNo, initialL0]);

  const showL0Banner = mode !== "empty-no-l0" && defaults.hasL0;

  return (
    <Space direction="vertical" size={16} className="w-full">
      {!hideModeSwitch && (
        <Segmented
          value={mode}
          options={MODE_OPTIONS}
          onChange={(val) => setMode(val as L0PrefillMode)}
        />
      )}

      {showL0Banner && (
        <Alert
          type="info"
          showIcon
          message="已自动带入出处原段 L0 摘要作为可修改草稿，零额外调模"
        />
      )}

      {savedNotice && (
        <Alert
          type="success"
          showIcon
          message={`概念「${conceptName.trim() || "未命名"}」已确认并落盘`}
          closable
          onClose={() => setSavedNotice(false)}
        />
      )}

      <Card title="概念定义草稿">
        <Space direction="vertical" size={16} className="w-full">
          <div>
            <Typography.Text strong className="mb-1.5 block">
              概念名称
            </Typography.Text>
            <Input
              value={conceptName}
              onChange={(e) => setConceptName(e.target.value)}
              placeholder="输入概念名称"
            />
          </div>

          <div>
            <div className="mb-1.5 flex items-center justify-between gap-2">
              <Typography.Text strong>简介</Typography.Text>
              <Typography.Text type="secondary">
                {showL0Banner ? "已预填 L0，可自由修改" : "无 L0 时自然留空"}
              </Typography.Text>
            </div>
            <Input.TextArea
              rows={4}
              value={summary}
              onChange={(e) => setSummary(e.target.value)}
              placeholder="无 L0 摘要时保持自然留空，可按需手写"
            />
          </div>

          <div>
            <Typography.Text strong className="mb-1.5 block">
              要点
            </Typography.Text>
            <Input.TextArea
              rows={3}
              value={highlights}
              onChange={(e) => setHighlights(e.target.value)}
              placeholder="选填，不强造"
            />
          </div>

          <div className="flex items-center justify-end gap-2 pt-1">
            {onCancel && <Button onClick={onCancel}>取消</Button>}
            <Button
              type="primary"
              onClick={() => {
                setSavedNotice(true);
                onConfirm?.();
              }}
            >
              确认并落盘
            </Button>
          </div>
        </Space>
      </Card>

      <Card title="出处行号证据">
        <Space direction="vertical" size={8} className="w-full">
          <div className="flex items-center gap-2">
            <span
              className="inline-block h-2 w-2 rounded-full"
              style={{
                backgroundColor: defaults.hasL0 ? token.colorSuccess : token.colorWarning,
              }}
            />
            <Typography.Text strong>行 {defaults.lineNo}</Typography.Text>
            <Typography.Text type="secondary">
              {defaults.hasL0 ? "命中原段 L0 摘要" : "无 L0 原段摘要"}
            </Typography.Text>
          </div>
          <div
            className="rounded-md px-3 py-2"
            style={{
              backgroundColor: token.colorBgLayout,
              border: `1px solid ${token.colorBorderSecondary}`,
            }}
          >
            <Typography.Paragraph className="mb-0">{defaults.excerpt}</Typography.Paragraph>
          </div>
        </Space>
      </Card>
    </Space>
  );
}
