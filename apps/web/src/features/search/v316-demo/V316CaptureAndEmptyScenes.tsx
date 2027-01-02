import { DetailSectionLabel } from "@/components/shell/DetailPrimitives";
import { Button, Input, Modal, Segmented, Switch, Tooltip, Typography, theme } from "antd";
import { BookmarkPlus, Check, ChevronRight, Search } from "lucide-react";
import { useState } from "react";
import { DEMO_PASSAGE_HITS, type DemoPassageHit } from "./v316-demo-data";

function CaptureConceptModal({
  selectedHit,
  conceptName,
  summary,
  onNameChange,
  onSummaryChange,
  onCancel,
  onConfirm,
}: {
  selectedHit: DemoPassageHit | null;
  conceptName: string;
  summary: string;
  onNameChange: (val: string) => void;
  onSummaryChange: (val: string) => void;
  onCancel: () => void;
  onConfirm: () => void;
}) {
  const { token } = theme.useToken();
  return (
    <Modal
      open={selectedHit !== null}
      title="存为概念"
      width={520}
      onCancel={onCancel}
      footer={[
        <Button key="cancel" onClick={onCancel}>
          取消
        </Button>,
        <Button key="confirm" type="primary" onClick={onConfirm} data-testid="btn-confirm-capture">
          确认保存
        </Button>,
      ]}
      data-testid="capture-concept-modal"
    >
      {selectedHit ? (
        <div className="space-y-3 pt-1">
          <div className="space-y-1">
            <Typography.Text strong>概念名称</Typography.Text>
            <Input
              value={conceptName}
              onChange={(e) => onNameChange(e.target.value)}
              placeholder="输入简短名称"
            />
          </div>
          <div className="space-y-1">
            <Typography.Text strong>简介</Typography.Text>
            <Input.TextArea
              autoSize={{ minRows: 2, maxRows: 4 }}
              value={summary}
              onChange={(e) => onSummaryChange(e.target.value)}
            />
          </div>
          <div
            className="space-y-1 rounded-lg px-3 py-2.5"
            style={{
              background: token.colorFillQuaternary,
              border: `1px solid ${token.colorBorderSecondary}`,
            }}
          >
            <div className="micro flex items-center justify-between gap-2">
              <Typography.Text type="secondary">原文出处</Typography.Text>
              <Typography.Text type="secondary" className="tabular-nums">
                {selectedHit.path} 第 {selectedHit.line} 行
              </Typography.Text>
            </div>
            <Typography.Text className="micro block">{selectedHit.content}</Typography.Text>
          </div>
        </div>
      ) : null}
    </Modal>
  );
}

export function V316CaptureScene({
  initialModalOpen = true,
  onBackToSearchHome,
}: {
  initialModalOpen?: boolean;
  onBackToSearchHome: () => void;
}) {
  const { token } = theme.useToken();
  const defaultHit = DEMO_PASSAGE_HITS[0] ?? null;
  const [selectedHit, setSelectedHit] = useState<DemoPassageHit | null>(
    initialModalOpen ? defaultHit : null,
  );
  const [conceptName, setConceptName] = useState(defaultHit?.suggestedName ?? "");
  const [summary, setSummary] = useState(defaultHit?.suggestedSummary ?? "");
  const [tutorialMode, setTutorialMode] = useState(false);
  const [savedNotice, setSavedNotice] = useState<string | null>(null);

  const openCaptureModal = (hit: DemoPassageHit) => {
    setSelectedHit(hit);
    setConceptName(hit.suggestedName);
    setSummary(hit.suggestedSummary);
  };

  return (
    <div
      className="flex h-full min-h-0 flex-1 flex-col overflow-hidden"
      style={{ background: token.colorBgContainer }}
      data-testid="v316-capture-scene"
    >
      <div
        className="shrink-0 px-6 py-4"
        style={{ borderBottom: `1px solid ${token.colorBorderSecondary}` }}
      >
        <div className="mx-auto flex w-full max-w-[920px] flex-wrap items-center gap-2.5">
          <div className="min-w-[240px] flex-1">
            <Input
              allowClear
              defaultValue="Redis 缓存雪崩"
              onChange={(e) => {
                if (!e.target.value) onBackToSearchHome();
              }}
              prefix={<Search aria-hidden="true" style={{ color: token.colorTextQuaternary }} />}
              aria-label="搜索输入框"
            />
          </div>
          <div className="flex max-w-full shrink-0 items-center gap-3">
            <Segmented
              defaultValue="all"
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
        <div className="mx-auto w-full max-w-[920px] space-y-4 pb-8">
          <DetailSectionLabel label="正文片段" meta={DEMO_PASSAGE_HITS.length} />

          {savedNotice ? (
            <div
              className="micro flex items-center gap-2 rounded-lg px-3.5 py-2"
              style={{
                background: token.colorFillQuaternary,
                border: `1px solid ${token.colorBorderSecondary}`,
                color: token.colorText,
              }}
            >
              <Check aria-hidden="true" style={{ color: token.colorSuccess }} />
              <span>{savedNotice}</span>
            </div>
          ) : null}

          {DEMO_PASSAGE_HITS.map((hit) => (
            <article
              key={hit.id}
              className="rounded-[10px] p-4"
              style={{
                background: token.colorBgContainer,
                border: `1px solid ${token.colorBorderSecondary}`,
              }}
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex min-w-0 items-center gap-2">
                  <span className="truncate font-medium" style={{ color: token.colorText }}>
                    {hit.title}
                  </span>
                  <ChevronRight aria-hidden="true" style={{ color: token.colorTextTertiary }} />
                  <span className="micro tabular-nums" style={{ color: token.colorTextTertiary }}>
                    第 {hit.line} 行
                  </span>
                </div>
                <div className="flex shrink-0 items-center gap-1.5">
                  <span
                    className="micro rounded px-1.5 py-0.5"
                    style={{
                      background: token.colorFillQuaternary,
                      color: token.colorTextSecondary,
                      border: `1px solid ${token.colorBorderSecondary}`,
                    }}
                  >
                    {hit.matchLabel}
                  </span>
                  <span className="micro tabular-nums" style={{ color: token.colorTextTertiary }}>
                    {hit.date}
                  </span>
                </div>
              </div>

              <Typography.Paragraph className="mt-2.5 mb-0!">{hit.content}</Typography.Paragraph>

              <div
                className="mt-3 flex flex-wrap items-center justify-between gap-2 pt-2.5"
                style={{ borderTop: `1px solid ${token.colorBorderSecondary}` }}
              >
                <Typography.Text type="secondary" className="micro">
                  {hit.path}
                </Typography.Text>
                <Button
                  size="small"
                  icon={<BookmarkPlus aria-hidden="true" />}
                  onClick={() => openCaptureModal(hit)}
                  data-testid={`btn-capture-concept-${hit.id}`}
                >
                  存为概念
                </Button>
              </div>
            </article>
          ))}
        </div>
      </div>

      <CaptureConceptModal
        selectedHit={selectedHit}
        conceptName={conceptName}
        summary={summary}
        onNameChange={setConceptName}
        onSummaryChange={setSummary}
        onCancel={() => setSelectedHit(null)}
        onConfirm={() => {
          setSavedNotice(`已保存「${conceptName.trim() || "未命名"}」`);
          setSelectedHit(null);
        }}
      />
    </div>
  );
}
