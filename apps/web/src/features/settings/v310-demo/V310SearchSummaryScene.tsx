import { Alert, Button, Card, Collapse, Input, Segmented, Spin, Typography, theme } from "antd";
import { ExternalLink, RefreshCw } from "lucide-react";
import { useState } from "react";
import { DEMO_SEARCH_PASSAGES, type DemoPassageCard } from "./v310-demo-data";

function SummaryBody({ item }: { item: DemoPassageCard }) {
  const { token } = theme.useToken();
  const [retried, setRetried] = useState(false);

  if (item.summaryState === "generating") {
    return (
      <div className="flex items-center gap-2 py-1">
        <Spin size="small" />
        <Typography.Text type="secondary">
          缓存未命中，正在按需生成当前原段 L0/L1 摘要（1–2 秒）…
        </Typography.Text>
      </div>
    );
  }

  if (item.summaryState === "failed" && !retried) {
    return (
      <Alert
        type="error"
        showIcon
        title={item.errorText}
        action={
          <Button size="small" icon={<RefreshCw />} onClick={() => setRetried(true)}>
            重试
          </Button>
        }
      />
    );
  }

  if (item.summaryState === "excluded") {
    return (
      <Typography.Text type="secondary">
        当前文档位于全局排除目录内，遵循 2A 黑名单规则零外发，不生成 AI 摘要。
      </Typography.Text>
    );
  }

  const l0Text =
    retried && item.summaryState === "failed"
      ? "切库时即时清空旧游标并丢弃晚到响应，备份恢复前校验归档路径防穿越。"
      : item.l0;
  const facts =
    retried && item.summaryState === "failed"
      ? ["切库状态隔离与整包恢复路径校验已闭环。"]
      : (item.l1Facts ?? []);

  return (
    <div className="space-y-2">
      <div>
        <Typography.Text strong>一句话摘要：</Typography.Text>
        <Typography.Text>{l0Text}</Typography.Text>
      </div>
      {facts.length > 0 ? (
        <ul className="m-0 list-disc space-y-0.5 pl-4">
          {facts.map((fact) => (
            <li key={fact}>
              <Typography.Text type="secondary">{fact}</Typography.Text>
            </li>
          ))}
        </ul>
      ) : null}
      <div className="flex items-center gap-2">
        <Typography.Text type="secondary" className="micro">
          出处：
        </Typography.Text>
        <Typography.Link className="micro tabular-nums">{item.lineRange}</Typography.Link>
        <Typography.Text type="secondary" className="micro" style={{ color: token.colorSuccess }}>
          · 已写入哈希缓存（零 l1_gaps）
        </Typography.Text>
      </div>
    </div>
  );
}

export function V310SearchSummaryScene() {
  const { token } = theme.useToken();
  const [selectedId, setSelectedId] = useState(DEMO_SEARCH_PASSAGES[0]?.id ?? "");
  const selected = DEMO_SEARCH_PASSAGES.find((p) => p.id === selectedId) ?? DEMO_SEARCH_PASSAGES[0];

  return (
    <div className="flex h-full min-h-0 flex-1 overflow-hidden">
      <main
        className="min-h-0 flex-1 overflow-y-auto p-5"
        style={{ backgroundColor: token.colorBgContainer }}
      >
        <div className="mx-auto flex max-w-3xl flex-col gap-4">
          <div className="flex flex-wrap items-center gap-3">
            <Input.Search
              defaultValue="重复出票 幂等校验"
              className="max-w-md"
              aria-label="搜索知识库"
            />
            <Segmented
              size="small"
              defaultValue="passages"
              options={["全部", "文档", "原段", "概念"]}
            />
          </div>

          <div className="flex flex-col gap-3">
            {DEMO_SEARCH_PASSAGES.map((item) => {
              const dotColor =
                item.summaryState === "ready"
                  ? token.colorSuccess
                  : item.summaryState === "generating"
                    ? token.colorWarning
                    : item.summaryState === "failed"
                      ? token.colorError
                      : token.colorTextSecondary;
              return (
                <Card
                  key={item.id}
                  size="small"
                  onClick={() => setSelectedId(item.id)}
                  style={{
                    borderColor:
                      selected?.id === item.id ? token.colorPrimary : token.colorBorderSecondary,
                    cursor: "pointer",
                  }}
                >
                  <div className="flex flex-col gap-2">
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex items-center gap-2">
                        <Typography.Text strong>{item.docTitle}</Typography.Text>
                        <Typography.Text type="secondary" className="micro tabular-nums">
                          {item.lineRange}
                        </Typography.Text>
                      </div>
                      <Typography.Text type="secondary" className="micro">
                        {item.routeLabel}
                      </Typography.Text>
                    </div>
                    <Typography.Text>{item.excerpt}</Typography.Text>
                    <Collapse
                      ghost
                      size="small"
                      defaultActiveKey={[item.id]}
                      items={[
                        {
                          key: item.id,
                          label: (
                            <span className="inline-flex items-center gap-1.5">
                              <span
                                aria-hidden="true"
                                className="inline-block h-1.5 w-1.5 rounded-full"
                                style={{ backgroundColor: dotColor }}
                              />
                              <Typography.Text type="secondary">AI 摘要</Typography.Text>
                            </span>
                          ),
                          children: <SummaryBody item={item} />,
                        },
                      ]}
                    />
                  </div>
                </Card>
              );
            })}
          </div>
        </div>
      </main>

      <aside
        aria-label="所在文档信息"
        className="hidden w-[300px] shrink-0 flex-col gap-3 overflow-y-auto p-4 md:flex"
        style={{
          backgroundColor: token.colorBgLayout,
          borderLeft: `1px solid ${token.colorBorderSecondary}`,
        }}
      >
        <Typography.Text strong>所在文档信息</Typography.Text>
        <Typography.Text type="secondary" className="micro">
          {selected?.relativePath}
        </Typography.Text>
        <Typography.Text>{selected?.excerpt}</Typography.Text>
        <Button size="small" icon={<ExternalLink />}>
          在 Obsidian 中打开
        </Button>
        <div
          className="rounded-[6px] px-3 py-2"
          style={{
            backgroundColor: token.colorBgContainer,
            border: `1px solid ${token.colorBorderSecondary}`,
          }}
        >
          <Typography.Text type="secondary" className="micro">
            已整链移除 v3.7「对照原文」区块，右栏保持纯粹文档信息与回源入口。
          </Typography.Text>
        </div>
      </aside>
    </div>
  );
}
