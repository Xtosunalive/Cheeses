import { Button, Card, Input, Segmented, Spin, Tooltip, Typography, theme } from "antd";
import { RefreshCw } from "lucide-react";
import { useState } from "react";
import { DEMO_PENDING_CONCEPT, DEMO_SELECTION_CONCEPT } from "./v310-demo-data";

type PrefillMode = "ready" | "generating" | "user-typed" | "empty";

const MODE_OPTIONS: Array<{ label: string; value: PrefillMode }> = [
  { label: "已生成", value: "ready" },
  { label: "生成中", value: "generating" },
  { label: "手写输入", value: "user-typed" },
  { label: "未启用", value: "empty" },
];

function PrefillFieldBlock(props: {
  readonly mode: PrefillMode;
  readonly defaultText: string;
  readonly regeneratedText: string;
  readonly typedText: string;
  readonly regenerated: boolean;
  readonly onRegenerate: () => void;
}) {
  const value =
    props.mode === "ready"
      ? props.regenerated
        ? props.regeneratedText
        : props.defaultText
      : props.mode === "user-typed"
        ? props.typedText
        : "";

  return (
    <div className="space-y-1.5">
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <Typography.Text strong>简介</Typography.Text>
          {props.mode === "generating" ? (
            <span className="inline-flex items-center gap-1.5">
              <Spin size="small" />
              <Typography.Text type="secondary" className="micro">
                生成中…
              </Typography.Text>
            </span>
          ) : null}
        </div>
        {props.mode !== "empty" ? (
          <Tooltip title="重新生成" trigger={["hover", "focus"]}>
            <Button
              size="small"
              type="text"
              aria-label="重新生成"
              icon={<RefreshCw />}
              loading={props.mode === "generating"}
              onClick={props.onRegenerate}
            />
          </Tooltip>
        ) : null}
      </div>
      <Input.TextArea rows={3} value={value} placeholder="输入一句话概念简介（≤140 字）" readOnly />
    </div>
  );
}

export function V310OndemandPrefillScene() {
  const { token } = theme.useToken();
  const [mode, setMode] = useState<PrefillMode>("ready");
  const [pendingRegen, setPendingRegen] = useState(false);
  const [selectionRegen, setSelectionRegen] = useState(false);

  return (
    <main
      className="min-h-0 flex-1 overflow-y-auto p-5"
      style={{ backgroundColor: token.colorBgContainer }}
    >
      <div className="mx-auto flex max-w-5xl flex-col gap-4">
        <div className="flex justify-end">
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
          <Card size="small" title="待确认概念">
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
                  {DEMO_PENDING_CONCEPT.sourcePath}（L{DEMO_PENDING_CONCEPT.lineNo}）
                </Typography.Text>
                <Typography.Text>{DEMO_PENDING_CONCEPT.excerpt}</Typography.Text>
              </div>

              <PrefillFieldBlock
                mode={mode}
                defaultText={DEMO_PENDING_CONCEPT.cachedL0}
                regeneratedText={DEMO_PENDING_CONCEPT.regeneratedL0}
                typedText="在任务重试链路中用唯一请求标识防止重复执行的校验机制。"
                regenerated={pendingRegen}
                onRegenerate={() => setPendingRegen((prev) => !prev)}
              />

              <div className="space-y-1">
                <Typography.Text type="secondary" className="micro block">
                  要点（选填）
                </Typography.Text>
                <Input placeholder="补充 0–5 条要点" readOnly />
              </div>

              <div className="flex justify-end gap-2 pt-1">
                <Button size="small">忽略</Button>
                <Button size="small" type="primary">
                  确认并落盘
                </Button>
              </div>
            </div>
          </Card>

          <Card size="small" title="新建概念">
            <div className="flex flex-col gap-3">
              <div className="space-y-1">
                <Typography.Text type="secondary" className="micro block">
                  概念名称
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
                  {DEMO_SELECTION_CONCEPT.sourcePath}（L{DEMO_SELECTION_CONCEPT.lineNo}）
                </Typography.Text>
                <Typography.Text>{DEMO_SELECTION_CONCEPT.excerpt}</Typography.Text>
              </div>

              <PrefillFieldBlock
                mode={mode}
                defaultText={DEMO_SELECTION_CONCEPT.cachedL0}
                regeneratedText={DEMO_SELECTION_CONCEPT.regeneratedL0}
                typedText="利用本地向量相似度对自然语言查询进行语义召回补全。"
                regenerated={selectionRegen}
                onRegenerate={() => setSelectionRegen((prev) => !prev)}
              />

              <div className="space-y-1">
                <Typography.Text type="secondary" className="micro block">
                  要点（选填）
                </Typography.Text>
                <Input placeholder="补充 0–5 条要点" readOnly />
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
