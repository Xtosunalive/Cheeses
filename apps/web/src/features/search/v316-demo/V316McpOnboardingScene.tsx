import { buildAppTheme } from "@/lib/antd-theme";
import {
  Button,
  Card,
  Checkbox,
  ConfigProvider,
  Input,
  Switch,
  Tabs,
  Tooltip,
  Typography,
  theme,
} from "antd";
import { Check, Trash2 } from "lucide-react";
import { useState } from "react";
import { McpAdvancedTabContent, McpDarkSpotlightCard, McpTokenOnceModal } from "./V316McpCards";

function McpStepIndicatorBar({
  steps,
}: {
  steps: ReadonlyArray<{ num: number; title: string; done: boolean }>;
}) {
  const { token } = theme.useToken();
  return (
    <Card
      size="small"
      style={{ borderColor: token.colorBorderSecondary }}
      data-testid="mcp-3step-guide"
    >
      <div className="grid grid-cols-1 gap-2.5 md:grid-cols-3">
        {steps.map((step) => (
          <div
            key={step.num}
            className="flex items-center gap-2.5 rounded-lg px-3 py-2"
            style={{
              background: token.colorFillQuaternary,
              border: `1px solid ${token.colorBorderSecondary}`,
            }}
          >
            <span
              className="micro inline-flex size-5 shrink-0 items-center justify-center rounded-full font-medium tabular-nums"
              style={{
                background: step.done ? token.colorPrimary : token.colorBgContainer,
                color: step.done ? token.colorBgContainer : token.colorTextSecondary,
                border: `1px solid ${token.colorBorderSecondary}`,
              }}
            >
              {step.done ? <Check aria-hidden="true" /> : step.num}
            </span>
            <Typography.Text strong={step.done}>{step.title}</Typography.Text>
          </div>
        ))}
      </div>
    </Card>
  );
}

export interface V316McpOnboardingSceneProps {
  initialTokenModalOpen?: boolean;
}

export function V316McpOnboardingScene({
  initialTokenModalOpen = false,
}: V316McpOnboardingSceneProps) {
  const { token } = theme.useToken();
  const [exposureEnabled, setExposureEnabled] = useState(true);
  const [dirs, setDirs] = useState<string[]>(["工程复盘", "运维手册"]);
  const [tokenName, setTokenName] = useState("");
  const [tokenCreated, setTokenCreated] = useState(initialTokenModalOpen);
  const [modalTab, setModalTab] = useState<"cli" | "json">("cli");
  const [copied, setCopied] = useState(false);
  const [query, setQuery] = useState("Redis 缓存雪崩是怎么处理的");
  const [hasRunTest, setHasRunTest] = useState(true);

  const steps = [
    { num: 1, title: "选择开放目录", done: exposureEnabled && dirs.length > 0 },
    { num: 2, title: "生成访问令牌", done: true },
    { num: 3, title: "测试查询效果", done: hasRunTest },
  ];

  const toggleDir = (dir: string, checked: boolean) => {
    setDirs((prev) => (checked ? [...prev, dir] : prev.filter((item) => item !== dir)));
  };

  const openScopeSummary =
    exposureEnabled && dirs.length > 0 ? `可访问：${dirs.join("、")}（只读）` : "尚未开放任何目录";

  return (
    <div
      className="min-h-0 flex-1 overflow-y-auto px-6 py-4"
      style={{ background: token.colorBgContainer }}
      data-testid="v316-mcp-scene"
    >
      <div className="mx-auto max-w-[860px] pb-6">
        <Tabs
          defaultActiveKey="quick-start"
          items={[
            {
              key: "quick-start",
              label: "快速接入",
              children: (
                <div className="flex flex-col gap-3.5">
                  <McpStepIndicatorBar steps={steps} />

                  <Card
                    size="small"
                    title="1. 选择开放目录"
                    extra={
                      <div className="flex items-center gap-2">
                        <Typography.Text type="secondary" className="micro">
                          允许访问
                        </Typography.Text>
                        <Switch
                          size="small"
                          checked={exposureEnabled}
                          onChange={setExposureEnabled}
                          aria-label="允许 AI 助手访问所选目录"
                        />
                      </div>
                    }
                  >
                    <div className="flex flex-col gap-1.5">
                      <Checkbox
                        disabled={!exposureEnabled}
                        checked={dirs.includes("工程复盘")}
                        onChange={(e) => toggleDir("工程复盘", e.target.checked)}
                      >
                        工程复盘
                      </Checkbox>
                      <Checkbox
                        disabled={!exposureEnabled}
                        checked={dirs.includes("运维手册")}
                        onChange={(e) => toggleDir("运维手册", e.target.checked)}
                      >
                        运维手册
                      </Checkbox>
                      <Checkbox disabled checked={false}>
                        <span className="inline-flex items-center gap-2">
                          <Typography.Text type="secondary">私人日记</Typography.Text>
                          <Typography.Text type="secondary" className="micro">
                            已在隐私保护中排除
                          </Typography.Text>
                        </span>
                      </Checkbox>
                    </div>
                  </Card>

                  <Card size="small" title="2. 生成访问令牌">
                    <div className="space-y-3">
                      <div
                        className="flex flex-wrap items-center justify-between gap-2 rounded-[6px] px-3 py-2"
                        style={{
                          background: token.colorFillQuaternary,
                          border: `1px solid ${token.colorBorderSecondary}`,
                        }}
                      >
                        <div className="min-w-0 space-y-0.5">
                          <div className="flex items-center gap-2">
                            <Typography.Text strong>Claude Code 本地</Typography.Text>
                            <span className="micro inline-flex items-center gap-1.5">
                              <span
                                aria-hidden="true"
                                className="inline-block size-1.5 rounded-full"
                                style={{ background: token.colorSuccess }}
                              />
                              <Typography.Text type="secondary" className="micro">
                                已启用
                              </Typography.Text>
                            </span>
                          </div>
                          <Typography.Text type="secondary" className="micro block">
                            {openScopeSummary}
                          </Typography.Text>
                        </div>
                        <Tooltip title="吊销令牌" trigger={["hover", "focus"]}>
                          <Button
                            type="text"
                            danger
                            size="small"
                            icon={<Trash2 aria-hidden="true" />}
                            aria-label="吊销令牌"
                          />
                        </Tooltip>
                      </div>

                      <div
                        className="flex flex-wrap items-center gap-2 pt-2"
                        style={{ borderTop: `1px solid ${token.colorBorderSecondary}` }}
                      >
                        <Input
                          className="min-w-[200px] flex-1"
                          value={tokenName}
                          onChange={(e) => setTokenName(e.target.value)}
                          placeholder="输入客户端名称，例如 Cursor"
                        />
                        <Button
                          type="primary"
                          onClick={() => {
                            setCopied(false);
                            setTokenCreated(true);
                          }}
                          data-testid="btn-preview-create-token"
                        >
                          生成令牌
                        </Button>
                      </div>
                    </div>
                  </Card>

                  <ConfigProvider
                    theme={{
                      ...buildAppTheme(true),
                      inherit: false,
                      cssVar: { key: "cheeses-mcp-spotlight" },
                    }}
                  >
                    <McpDarkSpotlightCard
                      query={query}
                      onQueryChange={setQuery}
                      hasRun={hasRunTest}
                      onRun={() => setHasRunTest(true)}
                    />
                  </ConfigProvider>
                </div>
              ),
            },
            {
              key: "advanced",
              label: "高级与运行",
              children: <McpAdvancedTabContent />,
            },
          ]}
        />
      </div>

      <McpTokenOnceModal
        open={tokenCreated}
        modalTab={modalTab}
        copied={copied}
        openScopeSummary={openScopeSummary}
        onChangeTab={(next) => {
          setModalTab(next);
          setCopied(false);
        }}
        onCopy={() => setCopied(true)}
        onClose={() => setTokenCreated(false)}
      />
    </div>
  );
}
