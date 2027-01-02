import { DetailSectionLabel } from "@/components/shell/DetailPrimitives";
import { Button, Card, Input, Segmented, Switch, Tooltip, Typography, theme } from "antd";
import { ChevronRight, Cpu, FileText, Plug, Search, X } from "lucide-react";
import { useState } from "react";
import { DEMO_RECENT_NOTES, DEMO_SAMPLE_TERMS } from "./v316-demo-data";

export interface V316SearchHomeSceneProps {
  onRunQuery: (query: string) => void;
  onOpenMcpSetup: () => void;
  onOpenModelsSetup: () => void;
  onOpenPending: () => void;
}

function SearchHomeActionCards({
  onOpenMcpSetup,
  onOpenModelsSetup,
}: {
  onOpenMcpSetup: () => void;
  onOpenModelsSetup: () => void;
}) {
  const { token } = theme.useToken();
  return (
    <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
      <Card
        size="small"
        data-testid="search-home-mcp-card"
        style={{ background: token.colorBgContainer, borderColor: token.colorBorderSecondary }}
      >
        <div className="flex h-full flex-col justify-between gap-3">
          <div className="space-y-1.5">
            <div className="flex items-center gap-2">
              <Plug aria-hidden="true" style={{ color: token.colorTextSecondary }} />
              <Typography.Text strong>连接 AI 助手（MCP）</Typography.Text>
            </div>
            <Typography.Text type="secondary" className="micro block">
              选择可开放的目录，让 Claude Code 或 Cursor 直接查询笔记并定位原文行号。
            </Typography.Text>
          </div>
          <div>
            <Button type="primary" size="small" onClick={onOpenMcpSetup}>
              开始配置
            </Button>
          </div>
        </div>
      </Card>

      <Card
        size="small"
        data-testid="search-home-ai-guide-card"
        style={{ background: token.colorBgContainer, borderColor: token.colorBorderSecondary }}
      >
        <div className="flex h-full flex-col justify-between gap-3">
          <div className="space-y-1.5">
            <div className="flex items-center gap-2">
              <Cpu aria-hidden="true" style={{ color: token.colorTextSecondary }} />
              <Typography.Text strong>配置 AI 模型（可选）</Typography.Text>
            </div>
            <Typography.Text type="secondary" className="micro block">
              不配置也能正常搜索关键词与编号。接入对话模型可生成摘要，接入向量模型可开启语义搜索。
            </Typography.Text>
          </div>
          <div>
            <Button size="small" onClick={onOpenModelsSetup}>
              去配置模型
            </Button>
          </div>
        </div>
      </Card>
    </div>
  );
}

export function V316SearchHomeScene({
  onRunQuery,
  onOpenMcpSetup,
  onOpenModelsSetup,
  onOpenPending,
}: V316SearchHomeSceneProps) {
  const { token } = theme.useToken();
  const [query, setQuery] = useState("");
  const [scope, setScope] = useState("all");
  const [tutorialMode, setTutorialMode] = useState(false);
  const [showSampleTerms, setShowSampleTerms] = useState(true);

  return (
    <div
      className="flex h-full min-h-0 flex-1 flex-col overflow-hidden"
      style={{ background: token.colorBgContainer }}
      data-testid="v316-search-home-scene"
    >
      <div
        className="shrink-0 px-6 py-4"
        style={{ borderBottom: `1px solid ${token.colorBorderSecondary}` }}
      >
        <div className="mx-auto flex w-full max-w-[920px] flex-wrap items-center gap-2.5">
          <div className="min-w-[240px] flex-1">
            <Input
              allowClear
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              onPressEnter={() => query.trim() && onRunQuery(query.trim())}
              placeholder="输入关键词、编号或问题搜索笔记正文与概念"
              prefix={<Search aria-hidden="true" style={{ color: token.colorTextQuaternary }} />}
              suffix={
                query ? undefined : (
                  <kbd
                    className="micro rounded px-1.5 py-0.5 font-mono leading-none"
                    style={{
                      color: token.colorTextTertiary,
                      border: `1px solid ${token.colorBorderSecondary}`,
                      background: token.colorFillQuaternary,
                    }}
                  >
                    /
                  </kbd>
                )
              }
              aria-label="搜索输入框"
            />
          </div>

          <div className="flex max-w-full shrink-0 items-center gap-3">
            <Segmented
              value={scope}
              onChange={(v) => setScope(String(v))}
              options={[
                { label: "全部", value: "all" },
                { label: "文档", value: "documents" },
                { label: "片段", value: "passages" },
                { label: "概念", value: "concepts" },
              ]}
            />
            <Tooltip title="步骤与指南类内容优先排在前面" trigger={["hover", "focus"]}>
              <div className="flex shrink-0 items-center gap-2 whitespace-nowrap">
                <span className="micro" style={{ color: token.colorTextSecondary }}>
                  找教程
                </span>
                <Switch
                  size="small"
                  checked={tutorialMode}
                  onChange={setTutorialMode}
                  aria-label="找教程"
                />
              </div>
            </Tooltip>
          </div>
        </div>
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto px-6 py-5">
        <div className="mx-auto w-full max-w-[920px] space-y-6 pb-8">
          <div
            className="flex flex-wrap items-center justify-between gap-2 rounded-lg px-3.5 py-2.5"
            style={{
              background: token.colorFillQuaternary,
              border: `1px solid ${token.colorBorderSecondary}`,
            }}
            data-testid="search-home-status-bar"
          >
            <div className="flex items-center gap-2">
              <span
                aria-hidden="true"
                className="inline-block size-1.5 rounded-full"
                style={{ background: token.colorSuccess }}
              />
              <Typography.Text className="micro">已索引 8 篇笔记，文件变动自动更新</Typography.Text>
            </div>
            <button
              type="button"
              onClick={onOpenPending}
              className="micro inline-flex cursor-pointer items-center gap-1.5 border-0 bg-transparent p-0 hover:underline"
              style={{ color: token.colorTextSecondary }}
            >
              <span
                aria-hidden="true"
                className="inline-block size-1.5 rounded-full"
                style={{ background: token.colorWarning }}
              />
              <span>3 条待确认概念</span>
            </button>
          </div>

          {showSampleTerms ? (
            <section className="space-y-2.5" data-testid="search-home-sample-terms">
              <div className="flex items-center justify-between">
                <DetailSectionLabel label="试试搜索这些内容" />
                <Tooltip title="隐藏示例搜索词" trigger={["hover", "focus"]}>
                  <Button
                    type="text"
                    size="small"
                    icon={<X aria-hidden="true" />}
                    aria-label="隐藏示例搜索词"
                    onClick={() => setShowSampleTerms(false)}
                  />
                </Tooltip>
              </div>
              <div className="flex flex-wrap gap-2">
                {DEMO_SAMPLE_TERMS.map((item) => (
                  <Button
                    key={item.query}
                    size="middle"
                    onClick={() => onRunQuery(item.query)}
                    data-testid={`sample-term-${item.query}`}
                  >
                    <span className="inline-flex items-center gap-2">
                      <span>{item.query}</span>
                      <span className="micro" style={{ color: token.colorTextTertiary }}>
                        {item.dirLabel}
                      </span>
                    </span>
                  </Button>
                ))}
              </div>
            </section>
          ) : null}

          <section className="space-y-2.5" data-testid="search-home-recent-docs">
            <DetailSectionLabel label="最近阅读" meta={DEMO_RECENT_NOTES.length} />
            <div
              className="overflow-hidden rounded-[10px]"
              style={{ border: `1px solid ${token.colorBorderSecondary}` }}
            >
              {DEMO_RECENT_NOTES.map((doc, index) => (
                <button
                  key={doc.id}
                  type="button"
                  onClick={() => onRunQuery(doc.title.split(" ")[1] ?? doc.title)}
                  className="flex w-full cursor-pointer items-center justify-between gap-3 border-0 px-4 py-3 text-left transition-colors duration-150"
                  style={{
                    background: token.colorBgContainer,
                    borderTop: index > 0 ? `1px solid ${token.colorBorderSecondary}` : undefined,
                  }}
                >
                  <div className="flex min-w-0 items-center gap-2.5">
                    <FileText aria-hidden="true" style={{ color: token.colorTextTertiary }} />
                    <div className="min-w-0">
                      <div className="truncate font-medium" style={{ color: token.colorText }}>
                        {doc.title}
                      </div>
                      <div className="micro truncate" style={{ color: token.colorTextTertiary }}>
                        {doc.path}
                      </div>
                    </div>
                  </div>
                  <div className="flex shrink-0 items-center gap-2">
                    <span className="micro tabular-nums" style={{ color: token.colorTextTertiary }}>
                      {doc.updatedAt}
                    </span>
                    <ChevronRight aria-hidden="true" style={{ color: token.colorTextTertiary }} />
                  </div>
                </button>
              ))}
            </div>
          </section>

          <SearchHomeActionCards
            onOpenMcpSetup={onOpenMcpSetup}
            onOpenModelsSetup={onOpenModelsSetup}
          />
        </div>
      </div>
    </div>
  );
}
