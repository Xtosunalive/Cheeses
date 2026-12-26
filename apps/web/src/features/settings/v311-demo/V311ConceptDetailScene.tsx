import { Button, Divider, Segmented, Tabs, Tooltip, Typography, theme } from "antd";
import { Pencil } from "lucide-react";
import { useState } from "react";
import { DEMO_CONCEPT_RECORDS, DEMO_DRIFT_DIFF } from "./v311-demo-data";

function OverviewEvidenceBlock({
  refreshed,
  showDraft,
  onRefresh,
  onToggleDraft,
  onAcceptDraft,
}: {
  readonly refreshed: boolean;
  readonly showDraft: boolean;
  readonly onRefresh: () => void;
  readonly onToggleDraft: () => void;
  readonly onAcceptDraft: () => void;
}) {
  const { token } = theme.useToken();
  return (
    <section className="flex flex-col gap-3">
      <Typography.Text strong>来源证据（2 篇，共 2 处）</Typography.Text>

      <div
        className="flex flex-col gap-3 rounded-lg p-3.5"
        style={{ border: `1px solid ${token.colorBorderSecondary}` }}
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            {!refreshed ? (
              <span
                aria-label="来源已变更"
                style={{
                  display: "inline-block",
                  width: 6,
                  height: 6,
                  borderRadius: "50%",
                  backgroundColor: token.colorWarning,
                }}
              />
            ) : null}
            <Typography.Text strong>{DEMO_DRIFT_DIFF.documentTitle}</Typography.Text>
            <Typography.Text type="secondary" className="micro">
              {DEMO_DRIFT_DIFF.relativePath} ·{" "}
              {refreshed ? DEMO_DRIFT_DIFF.newLocator : DEMO_DRIFT_DIFF.oldLocator}
            </Typography.Text>
          </div>
          {!refreshed ? (
            <div className="flex items-center gap-2">
              <Button size="small" type="primary" onClick={onRefresh}>
                同步引用
              </Button>
              <Button size="small" onClick={onToggleDraft}>
                重新生成简介
              </Button>
            </div>
          ) : (
            <Typography.Text type="secondary" className="micro">
              已是最新
            </Typography.Text>
          )}
        </div>

        {!refreshed ? (
          <div className="grid grid-cols-1 gap-2.5 md:grid-cols-2">
            <div
              className="flex flex-col gap-1 rounded-md p-2.5"
              style={{
                backgroundColor: token.colorBgLayout,
                border: `1px solid ${token.colorBorderSecondary}`,
              }}
            >
              <Typography.Text type="secondary" className="micro">
                原引用内容 · {DEMO_DRIFT_DIFF.oldLocator}
              </Typography.Text>
              <Typography.Text>{DEMO_DRIFT_DIFF.oldExcerpt}</Typography.Text>
            </div>
            <div
              className="flex flex-col gap-1 rounded-md p-2.5"
              style={{
                backgroundColor: token.colorBgLayout,
                border: `1px solid ${token.colorWarningBorder}`,
              }}
            >
              <Typography.Text type="secondary" className="micro">
                当前原文 · {DEMO_DRIFT_DIFF.newLocator}
              </Typography.Text>
              <Typography.Text>{DEMO_DRIFT_DIFF.currentExcerpt}</Typography.Text>
            </div>
          </div>
        ) : (
          <Typography.Text>{DEMO_DRIFT_DIFF.currentExcerpt}</Typography.Text>
        )}

        {showDraft ? (
          <div
            className="flex flex-col gap-2 rounded-md p-3"
            style={{
              backgroundColor: token.colorBgLayout,
              border: `1px solid ${token.colorBorderSecondary}`,
            }}
          >
            <div className="flex items-center justify-between gap-2">
              <Typography.Text strong>建议简介</Typography.Text>
              <Button size="small" type="primary" onClick={onAcceptDraft}>
                应用并保存
              </Button>
            </div>
            <Typography.Text>{DEMO_DRIFT_DIFF.refreshedSummaryDraft}</Typography.Text>
          </div>
        ) : null}
      </div>

      <div
        className="flex items-center justify-between gap-3 rounded-lg p-3"
        style={{ border: `1px solid ${token.colorBorderSecondary}` }}
      >
        <div className="flex items-center gap-2">
          <span
            aria-label="来源已删除"
            style={{
              display: "inline-block",
              width: 6,
              height: 6,
              borderRadius: "50%",
              backgroundColor: token.colorError,
            }}
          />
          <Typography.Text>归档/旧并发草稿.md · L18</Typography.Text>
          <Typography.Text type="secondary" className="micro">
            来源已删除
          </Typography.Text>
        </div>
        <Tooltip title="编辑并移除失效来源">
          <Button size="small" type="text" icon={<Pencil />} aria-label="编辑失效来源" />
        </Tooltip>
      </div>
    </section>
  );
}

function OverviewPane({
  refreshed,
  showDraft,
  onRefresh,
  onToggleDraft,
  onAcceptDraft,
}: {
  readonly refreshed: boolean;
  readonly showDraft: boolean;
  readonly onRefresh: () => void;
  readonly onToggleDraft: () => void;
  readonly onAcceptDraft: () => void;
}) {
  return (
    <div className="flex flex-col gap-5">
      <section className="flex flex-col gap-1.5">
        <Typography.Text strong>简介</Typography.Text>
        <Typography.Text>所有正式知识落盘经单一串行队列原子执行，防止并发覆盖。</Typography.Text>
      </section>

      <section className="flex flex-col gap-1.5">
        <div className="flex items-center gap-2">
          <Typography.Text strong>核心要点</Typography.Text>
          <Typography.Text type="secondary" className="micro">
            2
          </Typography.Text>
        </div>
        <Typography.Text type="secondary">
          1. 写操作统一排队串行落盘，保证文件与索引一致
        </Typography.Text>
        <Typography.Text type="secondary">2. 并发冲突返回 409 且不破坏已有内容</Typography.Text>
      </section>

      <section className="flex flex-col gap-1.5">
        <Typography.Text strong>关联关系</Typography.Text>
        <Typography.Text type="secondary">
          依赖 → 文件哈希乐观锁 · 配合 → 审计日志链
        </Typography.Text>
      </section>

      <OverviewEvidenceBlock
        refreshed={refreshed}
        showDraft={showDraft}
        onRefresh={onRefresh}
        onToggleDraft={onToggleDraft}
        onAcceptDraft={onAcceptDraft}
      />

      <section className="flex flex-col gap-1.5">
        <Typography.Text strong>说明与思考</Typography.Text>
        <Typography.Text type="secondary">
          在多标签页同时编辑同一概念时，串行队列与乐观锁共同避免静默丢改。
        </Typography.Text>
      </section>
    </div>
  );
}

function RecordsPane() {
  const { token } = theme.useToken();
  const [recordFilter, setRecordFilter] = useState<"全部" | "变更" | "调用">("全部");
  const filteredRecords =
    recordFilter === "全部"
      ? DEMO_CONCEPT_RECORDS
      : DEMO_CONCEPT_RECORDS.filter((r) => r.kind === recordFilter);

  return (
    <div className="flex flex-col gap-3">
      <div className="flex items-center justify-between">
        <Segmented
          size="small"
          value={recordFilter}
          options={["全部", "变更", "调用"]}
          onChange={(val) => setRecordFilter(val as "全部" | "变更" | "调用")}
        />
        <Tooltip title="记录条数">
          <Typography.Text type="secondary" className="micro">
            {filteredRecords.length}
          </Typography.Text>
        </Tooltip>
      </div>
      <div className="flex flex-col gap-2">
        {filteredRecords.map((item) => (
          <div
            key={item.id}
            className="flex items-start justify-between gap-3 rounded-md px-3 py-2.5"
            style={{ border: `1px solid ${token.colorBorderSecondary}` }}
          >
            <div className="flex flex-col gap-0.5">
              <div className="flex items-center gap-2">
                <Typography.Text strong>{item.title}</Typography.Text>
                <Typography.Text type="secondary" className="micro">
                  {item.kind} · {item.actor}
                </Typography.Text>
              </div>
              <Typography.Text type="secondary">{item.detail}</Typography.Text>
            </div>
            <Typography.Text type="secondary" className="micro shrink-0">
              {item.time}
            </Typography.Text>
          </div>
        ))}
      </div>
    </div>
  );
}

export function V311ConceptDetailScene() {
  const { token } = theme.useToken();
  const [activeTab, setActiveTab] = useState("overview");
  const [refreshed, setRefreshed] = useState(false);
  const [showDraft, setShowDraft] = useState(false);

  return (
    <main
      className="flex min-w-0 flex-1 flex-col gap-4 overflow-y-auto p-6"
      style={{ backgroundColor: token.colorBgContainer }}
    >
      <div className="flex items-start justify-between gap-4">
        <div className="flex items-center gap-2">
          {!refreshed ? (
            <span
              aria-label="来源已变更"
              style={{
                display: "inline-block",
                width: 8,
                height: 8,
                borderRadius: "50%",
                backgroundColor: token.colorWarning,
              }}
            />
          ) : null}
          <Typography.Title level={3} style={{ margin: 0 }}>
            串行写队列
          </Typography.Title>
        </div>
        <Tooltip title="编辑概念">
          <Button type="text" icon={<Pencil />} aria-label="编辑概念" />
        </Tooltip>
      </div>

      <Divider style={{ margin: "4px 0" }} />

      <Tabs
        activeKey={activeTab}
        onChange={setActiveTab}
        items={[
          {
            key: "overview",
            label: "概览",
            children: (
              <OverviewPane
                refreshed={refreshed}
                showDraft={showDraft}
                onRefresh={() => setRefreshed(true)}
                onToggleDraft={() => setShowDraft((prev) => !prev)}
                onAcceptDraft={() => setShowDraft(false)}
              />
            ),
          },
          {
            key: "terms",
            label: "术语",
            children: <Typography.Text type="secondary">别名与相关术语</Typography.Text>,
          },
          {
            key: "assets",
            label: "资产",
            children: <Typography.Text type="secondary">关联文档资产</Typography.Text>,
          },
          {
            key: "graph",
            label: "关系图谱",
            children: <Typography.Text type="secondary">相关概念关系图</Typography.Text>,
          },
          {
            key: "properties",
            label: "自定义属性",
            children: <Typography.Text type="secondary">自定义属性</Typography.Text>,
          },
          { key: "records", label: "记录", children: <RecordsPane /> },
        ]}
      />
    </main>
  );
}
