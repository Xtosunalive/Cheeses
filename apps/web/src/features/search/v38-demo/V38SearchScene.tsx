import {
  Alert,
  Button,
  Card,
  Collapse,
  Empty,
  Input,
  Segmented,
  Space,
  Spin,
  Switch,
  Tag,
  Typography,
  theme,
} from "antd";
import { ArrowUpRight, RefreshCw, Search } from "lucide-react";
import { useState } from "react";
import { DEMO_PASSAGES, type DemoPassageItem, type LayerState } from "./v38-demo-data";

const { Text, Paragraph, Title } = Typography;

function StatusDot({ color }: { color: string }) {
  return (
    <span
      style={{
        display: "inline-block",
        width: 6,
        height: 6,
        borderRadius: "50%",
        backgroundColor: color,
        flexShrink: 0,
      }}
    />
  );
}

function LayerStateBlock({
  state,
  item,
  onRetry,
}: {
  state: LayerState;
  item: DemoPassageItem;
  onRetry: () => void;
}) {
  const { token } = theme.useToken();
  if (state === "generating") {
    return (
      <Space size="small">
        <Spin size="small" />
        <Text type="secondary">摘要生成中，不影响查看原文</Text>
      </Space>
    );
  }
  if (state === "failed") {
    return (
      <Alert
        type="warning"
        showIcon
        message="摘要生成失败（模型响应超时）"
        action={
          <Button size="small" icon={<RefreshCw />} onClick={onRetry}>
            重试
          </Button>
        }
      />
    );
  }
  if (state === "empty") {
    return <Text type="secondary">尚未生成分层摘要，开启增量队列后自动补齐</Text>;
  }
  if (state === "unauthorized") {
    return <Text type="secondary">未开启本库增量摘要许可，当前仅展示原文片段</Text>;
  }
  return (
    <Space direction="vertical" size="small" className="w-full">
      <div>
        <Text strong>L0 极短摘要：</Text>
        <Text>{item.l0Summary}</Text>
      </div>
      <div>
        <Text strong>L1 事实概览：</Text>
        <Text type="secondary">{item.l1Overview}</Text>
      </div>
      {item.l1Gap ? (
        <div
          style={{
            padding: "6px 10px",
            borderRadius: token.borderRadiusSM,
            border: `1px solid ${token.colorBorderSecondary}`,
            backgroundColor: token.colorBgLayout,
          }}
        >
          <Space size="small" align="start">
            <StatusDot color={token.colorWarning} />
            <Text type="secondary">{item.l1Gap}</Text>
          </Space>
        </div>
      ) : null}
    </Space>
  );
}

export function V38SearchScene() {
  const { token } = theme.useToken();
  const [query, setQuery] = useState("晚上暖光拍人像脸发黄怎么调");
  const [tab, setTab] = useState<string>("原段");
  const [degraded, setDegraded] = useState(false);
  const [overrideState, setOverrideState] = useState<LayerState | "auto">("auto");
  const [selectedId, setSelectedId] = useState<string>(DEMO_PASSAGES[0]?.id ?? "");

  const selected = DEMO_PASSAGES.find((p) => p.id === selectedId) ?? null;

  return (
    <div className="flex h-full min-h-0 flex-1">
      <div
        className="flex min-w-0 flex-1 flex-col gap-3 overflow-y-auto p-4"
        style={{ backgroundColor: token.colorBgContainer }}
      >
        <div className="flex flex-wrap items-center gap-2">
          <Input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            prefix={<Search />}
            placeholder="搜索精确编号、原话或自然回忆"
            className="max-w-md flex-1"
            allowClear
          />
          <Segmented
            value={tab}
            onChange={(v) => setTab(String(v))}
            options={["全部", "文档", "原段", "概念"]}
          />
          <Space size="small" className="ml-auto">
            <Text type="secondary">模拟向量降级</Text>
            <Switch size="small" checked={degraded} onChange={setDegraded} />
            <Segmented
              size="small"
              value={overrideState}
              onChange={(v) => setOverrideState(v as LayerState | "auto")}
              options={[
                { label: "默认混合态", value: "auto" },
                { label: "未生成", value: "empty" },
                { label: "未授权", value: "unauthorized" },
              ]}
            />
          </Space>
        </div>

        {degraded ? (
          <Alert
            type="warning"
            showIcon
            message="语义检索端点不可达，已自动降级为关键词检索（零静默失败）"
          />
        ) : null}

        <div className="flex flex-col gap-3">
          {DEMO_PASSAGES.map((item) => {
            const isSelected = item.id === selectedId;
            const effectiveState: LayerState =
              overrideState === "auto" ? item.layerState : overrideState;
            return (
              <Card
                key={item.id}
                size="small"
                hoverable
                onClick={() => setSelectedId(isSelected ? "" : item.id)}
                style={{
                  borderColor: isSelected ? token.colorPrimary : token.colorBorderSecondary,
                  backgroundColor: token.colorBgContainer,
                }}
              >
                <div className="flex items-center justify-between gap-2">
                  <Space size="small">
                    <Text strong>{item.docTitle}</Text>
                    <Text type="secondary">{item.lineRange}</Text>
                    <Text type="secondary">{item.eventDate}</Text>
                  </Space>
                  <Tag bordered>{item.route === "exact" ? "精准匹配" : "语义补全"}</Tag>
                </div>

                <Paragraph className="mt-2 mb-2">{item.snippet}</Paragraph>

                <div onClick={(e) => e.stopPropagation()} onKeyDown={(e) => e.stopPropagation()}>
                  <Collapse
                    ghost
                    size="small"
                    defaultActiveKey={item.id === "p-exact-1" ? ["summary"] : []}
                    items={[
                      {
                        key: "summary",
                        label: (
                          <Space size="small">
                            <StatusDot
                              color={
                                effectiveState === "ready"
                                  ? token.colorSuccess
                                  : effectiveState === "failed"
                                    ? token.colorError
                                    : token.colorWarning
                              }
                            />
                            <Text type="secondary">L0 / L1 折叠摘要与缺口</Text>
                          </Space>
                        ),
                        children: (
                          <LayerStateBlock
                            state={effectiveState}
                            item={item}
                            onRetry={() => setOverrideState("auto")}
                          />
                        ),
                      },
                    ]}
                  />
                </div>
              </Card>
            );
          })}
        </div>
      </div>

      {selected ? (
        <aside
          className="flex w-[300px] shrink-0 flex-col gap-3 overflow-y-auto p-4"
          style={{
            backgroundColor: token.colorBgLayout,
            borderLeft: `1px solid ${token.colorBorderSecondary}`,
          }}
        >
          <div className="flex items-center justify-between">
            <Title level={5}>L2 原文回源</Title>
            <Button type="text" size="small" icon={<ArrowUpRight />} aria-label="打开原文档" />
          </div>
          <Text type="secondary">{selected.relPath}</Text>
          <Card size="small" style={{ backgroundColor: token.colorBgContainer }}>
            <Space direction="vertical" size="small" className="w-full">
              {selected.l2Lines.map((row) => (
                <div key={row.line} className="flex gap-2">
                  <Text type="secondary" className="shrink-0 whitespace-nowrap">
                    L{row.line}
                  </Text>
                  <Text>{row.text}</Text>
                </div>
              ))}
            </Space>
          </Card>

          <Title level={5}>对照原文</Title>
          <Card size="small" style={{ backgroundColor: token.colorBgContainer }}>
            {selected.l1Gap ? (
              <Space direction="vertical" size="small">
                <Space size="small">
                  <StatusDot color={token.colorWarning} />
                  <Text strong>AI 提示：排练厅重复出票</Text>
                </Space>
                <Text type="secondary">{selected.l1Gap}</Text>
              </Space>
            ) : (
              <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="暂无可对照的原文" />
            )}
          </Card>
        </aside>
      ) : null}
    </div>
  );
}
