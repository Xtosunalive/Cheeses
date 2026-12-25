import { Button, Card, Input, Segmented, Spin, Tooltip, Typography, theme } from "antd";
import { RefreshCw } from "lucide-react";
import { useState } from "react";
import { DEMO_PENDING_CONCEPT, DEMO_SELECTION_CONCEPT } from "./v310-demo-data";

type PrefillMode = "cached" | "generating" | "user-typed" | "silent-empty";

const MODE_OPTIONS: Array<{ label: string; value: PrefillMode }> = [
  { label: "缓存命中秒出", value: "cached" },
  { label: "首次打开生成中", value: "generating" },
  { label: "用户先打字作废", value: "user-typed" },
  { label: "无模型/排除留空", value: "silent-empty" },
];

function StatusDot({ color, label }: { color: string; label: string }) {
  return (
    <span className="inline-flex items-center gap-1.5">
      <span
        aria-hidden="true"
        className="inline-block h-1.5 w-1.5 shrink-0 rounded-full"
        style={{ backgroundColor: color }}
      />
      <Typography.Text type="secondary" className="micro">
        {label}
      </Typography.Text>
    </span>
  );
}

function PrefillFieldBlock(props: {
  readonly mode: PrefillMode;
  readonly cachedL0: string;
  readonly regeneratedL0: string;
  readonly typedText: string;
  readonly regenerated: boolean;
  readonly onRegenerate: () => void;
}) {
  const { token } = theme.useToken();
  const value =
    props.mode === "cached"
      ? props.regenerated
        ? props.regeneratedL0
        : props.cachedL0
      : props.mode === "user-typed"
        ? props.typedText
        : "";

  const statusNode =
    props.mode === "cached" ? (
      <StatusDot
        color={token.colorSuccess}
        label={props.regenerated ? "已重新生成并缓存" : "命中缓存秒出"}
      />
    ) : props.mode === "generating" ? (
      <span className="inline-flex items-center gap-1.5">
        <Spin size="small" />
        <Typography.Text type="secondary" className="micro">
          正在按需生成简介（1–2 秒）…
        </Typography.Text>
      </span>
    ) : props.mode === "user-typed" ? (
      <StatusDot color={token.colorWarning} label="检测到手工输入，在途生成已自动作废" />
    ) : (
      <Typography.Text type="secondary" className="micro">
        未配置对话模型或文档已排除（静默留空，零外发）
      </Typography.Text>
    );

  return (
    <div className="space-y-1.5">
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <Typography.Text strong>简介</Typography.Text>
          {statusNode}
        </div>
        {props.mode !== "silent-empty" ? (
          <Tooltip title="重新生成简介" trigger={["hover", "focus"]}>
            <Button
              size="small"
              type="text"
              aria-label="重新生成简介"
              icon={<RefreshCw />}
              loading={props.mode === "generating"}
              onClick={props.onRegenerate}
            />
          </Tooltip>
        ) : null}
      </div>
      <Input.TextArea
        rows={3}
        value={value}
        placeholder={
          props.mode === "generating"
            ? "直接输入可随时打断自动生成…"
            : "输入一句话概念简介（≤140 字）"
        }
        readOnly
      />
    </div>
  );
}

export function V310OndemandPrefillScene() {
  const { token } = theme.useToken();
  const [mode, setMode] = useState<PrefillMode>("cached");
  const [pendingRegen, setPendingRegen] = useState(false);
  const [selectionRegen, setSelectionRegen] = useState(false);

  return (
    <main
      className="min-h-0 flex-1 overflow-y-auto p-5"
      style={{ backgroundColor: token.colorBgContainer }}
    >
      <div className="mx-auto flex max-w-5xl flex-col gap-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <Typography.Text type="secondary">
            1A 按需即时 L0 简介预填：打开瞬间静默触发 1 次，命中缓存秒出、未命中 1–2 秒生成并缓存
          </Typography.Text>
          <Segmented
            size="small"
            value={mode}
            options={MODE_OPTIONS}
            onChange={(val) => {
              setMode(val as PrefillMode);
              setPendingRegen(false);
              setSelectionRegen(false);
            }}
          />
        </div>

        <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
          <Card size="small" title="概念库 → 待确认概念详情">
            <div className="flex flex-col gap-3">
              <div className="space-y-1">
                <Typography.Text type="secondary" className="micro block">
                  概念名称
                </Typography.Text>
                <Input value={DEMO_PENDING_CONCEPT.name} readOnly />
              </div>

              <div
                className="rounded-[6px] px-3 py-2"
                style={{
                  backgroundColor: token.colorBgLayout,
                  border: `1px solid ${token.colorBorderSecondary}`,
                }}
              >
                <Typography.Text type="secondary" className="micro block">
                  出处原段：{DEMO_PENDING_CONCEPT.sourcePath}（L{DEMO_PENDING_CONCEPT.lineNo}）
                </Typography.Text>
                <Typography.Text>{DEMO_PENDING_CONCEPT.excerpt}</Typography.Text>
              </div>

              <PrefillFieldBlock
                mode={mode}
                cachedL0={DEMO_PENDING_CONCEPT.cachedL0}
                regeneratedL0={DEMO_PENDING_CONCEPT.regeneratedL0}
                typedText="我自己先手写的幂等键说明，绝不被晚到的按需结果覆盖。"
                regenerated={pendingRegen}
                onRegenerate={() => setPendingRegen((prev) => !prev)}
              />

              <div className="space-y-1">
                <Typography.Text type="secondary" className="micro block">
                  要点（选填，不强制预填）
                </Typography.Text>
                <Input placeholder="可选补充 0–5 条要点" readOnly />
              </div>

              <div className="flex justify-end gap-2 pt-1">
                <Button size="small">忽略</Button>
                <Button size="small" type="primary">
                  确认并落盘
                </Button>
              </div>
            </div>
          </Card>

          <Card size="small" title="数据源 → 划词新建概念抽屉">
            <div className="flex flex-col gap-3">
              <div className="space-y-1">
                <Typography.Text type="secondary" className="micro block">
                  划词概念名
                </Typography.Text>
                <Input value={DEMO_SELECTION_CONCEPT.selectedText} readOnly />
              </div>

              <div
                className="rounded-[6px] px-3 py-2"
                style={{
                  backgroundColor: token.colorBgLayout,
                  border: `1px solid ${token.colorBorderSecondary}`,
                }}
              >
                <Typography.Text type="secondary" className="micro block">
                  划词出处：{DEMO_SELECTION_CONCEPT.sourcePath}（L{DEMO_SELECTION_CONCEPT.lineNo}）
                </Typography.Text>
                <Typography.Text>{DEMO_SELECTION_CONCEPT.excerpt}</Typography.Text>
              </div>

              <PrefillFieldBlock
                mode={mode}
                cachedL0={DEMO_SELECTION_CONCEPT.cachedL0}
                regeneratedL0={DEMO_SELECTION_CONCEPT.regeneratedL0}
                typedText="用户先手写的语义检索补位定义，自动作废在途按需请求。"
                regenerated={selectionRegen}
                onRegenerate={() => setSelectionRegen((prev) => !prev)}
              />

              <div className="space-y-1">
                <Typography.Text type="secondary" className="micro block">
                  要点（选填）
                </Typography.Text>
                <Input placeholder="可选补充 0–5 条要点" readOnly />
              </div>

              <div className="flex justify-end gap-2 pt-1">
                <Button size="small">取消</Button>
                <Button size="small" type="primary">
                  确认并落盘
                </Button>
              </div>
            </div>
          </Card>
        </div>
      </div>
    </main>
  );
}
