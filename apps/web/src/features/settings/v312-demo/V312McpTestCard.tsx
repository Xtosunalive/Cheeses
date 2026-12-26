import { buildAppTheme } from "@/lib/antd-theme";
import {
  Button,
  Card,
  ConfigProvider,
  Divider,
  Empty,
  Input,
  Segmented,
  Space,
  Tag,
  Typography,
  theme as antdTheme,
} from "antd";
import { Search } from "lucide-react";
import { useMemo } from "react";
import {
  type V312DemoPassageHit,
  type V312PassageDetailLevel,
  type V312TestMode,
  V312_DEMO_CONCEPT_RESULT,
  V312_DEMO_PASSAGES,
} from "./v312-demo-data";

export interface V312McpTestCardProps {
  readonly queryInput: string;
  readonly submittedQuery: string;
  readonly mode: V312TestMode;
  readonly detailLevel: V312PassageDetailLevel;
  readonly hasDirDraft: boolean;
  readonly isAuthorized: boolean;
  readonly focusedPassageId?: string | null;
  readonly onQueryInputChange: (value: string) => void;
  readonly onModeChange: (mode: V312TestMode) => void;
  readonly onDetailLevelChange: (level: V312PassageDetailLevel) => void;
  readonly onSubmitQuery: (query: string) => void;
  readonly onOpenPassageDocument: (hit: V312DemoPassageHit) => void;
}

const DETAIL_LEVEL_LABELS: Record<V312PassageDetailLevel, string> = {
  summary: "摘要",
  key_points: "要点",
  full_text: "原文",
};

const CONCEPT_STATUS_LABELS: Record<"hit" | "partial" | "miss", string> = {
  hit: "命中",
  partial: "部分命中",
  miss: "未命中",
};

function renderPassageBody(hit: V312DemoPassageHit, detailLevel: V312PassageDetailLevel) {
  return (
    <div className="space-y-1.5">
      <Typography.Paragraph
        className={detailLevel === "full_text" ? "mb-0! whitespace-pre-wrap" : "mb-0!"}
      >
        {detailLevel === "full_text" ? hit.fullText : hit.summary}
      </Typography.Paragraph>
      {detailLevel === "key_points" ? (
        <ul className="m-0 list-disc space-y-0.5 pl-4">
          {hit.keyPoints.map((point) => (
            <li key={point}>
              <Typography.Text>{point}</Typography.Text>
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}

function PassageHitCard(props: {
  readonly hit: V312DemoPassageHit;
  readonly detailLevel: V312PassageDetailLevel;
  readonly isFocused: boolean;
  readonly onOpenDocument: (hit: V312DemoPassageHit) => void;
}) {
  const { hit, detailLevel, isFocused, onOpenDocument } = props;
  const { token } = antdTheme.useToken();
  const lineRange =
    hit.startLine === hit.endLine
      ? `第 ${hit.startLine} 行`
      : `第 ${hit.startLine}–${hit.endLine} 行`;

  return (
    <div
      className="rounded-lg p-3 transition-colors"
      style={{
        background: token.colorBgContainer,
        border: `1px solid ${isFocused ? token.colorPrimary : token.colorBorderSecondary}`,
        boxShadow: isFocused ? `0 0 0 2px ${token.colorPrimaryBg}` : undefined,
      }}
      data-testid={`v312-passage-hit-${hit.passageId}`}
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <Space size={8} wrap>
          <button
            type="button"
            onClick={() => onOpenDocument(hit)}
            className="cursor-pointer border-0 bg-transparent p-0 text-left font-medium underline-offset-4 hover:underline focus-visible:outline-none focus-visible:underline"
            style={{ color: token.colorText }}
            data-testid={`v312-open-doc-${hit.passageId}`}
          >
            {hit.documentTitle}
          </button>
          <Typography.Text type="secondary" className="micro">
            {hit.folderName}
          </Typography.Text>
        </Space>
        <Space size={8} wrap>
          <Typography.Text type="secondary" className="micro tabular-nums">
            {lineRange}
          </Typography.Text>
          <Tag style={{ marginInlineEnd: 0 }}>{DETAIL_LEVEL_LABELS[detailLevel]}</Tag>
          {hit.truncated ? <Tag style={{ marginInlineEnd: 0 }}>已按长度截断</Tag> : null}
        </Space>
      </div>
      <Divider className="my-2" />
      {renderPassageBody(hit, detailLevel)}
    </div>
  );
}

function ConceptResultSection() {
  const { token } = antdTheme.useToken();
  const result = V312_DEMO_CONCEPT_RESULT;
  const dotColor =
    result.status === "hit"
      ? token.colorSuccess
      : result.status === "partial"
        ? token.colorWarning
        : token.colorError;

  return (
    <div
      className="space-y-3 rounded-lg p-3"
      style={{
        background: token.colorBgContainer,
        border: `1px solid ${token.colorBorderSecondary}`,
      }}
      data-testid="v312-concept-result"
    >
      <Space size={8} wrap>
        <span className="inline-flex items-center gap-1.5 font-medium">
          <span
            aria-hidden="true"
            className="inline-block h-1.5 w-1.5 rounded-full"
            style={{ background: dotColor }}
          />
          <Typography.Text strong>{CONCEPT_STATUS_LABELS[result.status]}</Typography.Text>
        </span>
        <Typography.Text type="secondary" className="micro tabular-nums">
          命中概念 {result.matchedConcepts.length}
        </Typography.Text>
      </Space>
      {result.matchedConcepts.length > 0 ? (
        <Space size={6} wrap>
          {result.matchedConcepts.map((c) => (
            <Tag key={c.id} style={{ marginInlineEnd: 0 }}>
              {c.name}（{c.domain}）
            </Tag>
          ))}
        </Space>
      ) : null}
      {result.missingTerms.length > 0 ? (
        <div className="space-y-1">
          <Typography.Text type="secondary" className="micro block">
            未命中词
          </Typography.Text>
          <Space size={6} wrap>
            {result.missingTerms.map((term) => (
              <Tag key={term} style={{ marginInlineEnd: 0 }}>
                {term}
              </Tag>
            ))}
          </Space>
        </div>
      ) : null}
      {result.suggestion ? (
        <div className="space-y-1">
          <Typography.Text type="secondary" className="micro block">
            补充建议
          </Typography.Text>
          <Typography.Text>{result.suggestion}</Typography.Text>
        </div>
      ) : null}
    </div>
  );
}

function McpTestCardInner(props: V312McpTestCardProps) {
  const { queryInput, submittedQuery, mode, detailLevel, hasDirDraft, isAuthorized } = props;
  const { focusedPassageId, onQueryInputChange, onModeChange, onDetailLevelChange } = props;
  const { onSubmitQuery, onOpenPassageDocument } = props;
  const { token } = antdTheme.useToken();

  const filteredPassages = useMemo(() => {
    const keyword = submittedQuery.trim().toLowerCase();
    if (!keyword) return V312_DEMO_PASSAGES;
    return V312_DEMO_PASSAGES.filter((hit) =>
      [hit.documentTitle, hit.folderName, hit.summary, hit.fullText, ...hit.keyPoints]
        .join(" ")
        .toLowerCase()
        .includes(keyword),
    );
  }, [submittedQuery]);

  return (
    <Card
      style={{ background: token.colorBgElevated, borderColor: token.colorBorderSecondary }}
      title={
        <Space size={8} wrap>
          <Typography.Text strong>检索测试</Typography.Text>
          {hasDirDraft ? (
            <span className="inline-flex items-center gap-1.5">
              <span
                aria-hidden="true"
                className="inline-block h-1.5 w-1.5 rounded-full"
                style={{ background: token.colorWarning }}
              />
              <Typography.Text type="secondary" className="micro">
                目录授权有未保存改动
              </Typography.Text>
            </span>
          ) : null}
        </Space>
      }
      extra={
        <Segmented
          value={mode}
          onChange={(value) => onModeChange(value as V312TestMode)}
          options={[
            { label: "片段", value: "passage" },
            { label: "概念", value: "concept" },
          ]}
          data-testid="v312-test-mode-segmented"
        />
      }
      data-testid="v312-mcp-test-card"
    >
      <div className="space-y-3">
        <div className="flex flex-wrap items-center gap-2">
          <Input
            allowClear
            value={queryInput}
            onChange={(e) => onQueryInputChange(e.target.value)}
            onPressEnter={() => onSubmitQuery(queryInput)}
            prefix={<Search />}
            className="min-w-52 flex-1"
            placeholder={mode === "concept" ? "输入问题测试概念匹配" : "输入关键词测试检索结果"}
            aria-label="检索测试查询词"
            data-testid="v312-test-query-input"
          />
          {mode === "passage" ? (
            <Segmented
              value={detailLevel}
              onChange={(value) => onDetailLevelChange(value as V312PassageDetailLevel)}
              options={[
                { label: "摘要", value: "summary" },
                { label: "要点", value: "key_points" },
                { label: "原文", value: "full_text" },
              ]}
              data-testid="v312-detail-level-segmented"
            />
          ) : null}
          <Button
            type="primary"
            onClick={() => onSubmitQuery(queryInput)}
            data-testid="v312-test-submit-btn"
          >
            测试检索
          </Button>
        </div>

        {!isAuthorized ? (
          <Empty
            image={Empty.PRESENTED_IMAGE_SIMPLE}
            description="尚未开放目录，请在上方勾选目录并保存后再测试"
            data-testid="v312-test-empty-unauthorized"
          />
        ) : mode === "passage" ? (
          filteredPassages.length === 0 ? (
            <Empty
              image={Empty.PRESENTED_IMAGE_SIMPLE}
              description="当前授权范围内无匹配结果"
              data-testid="v312-test-empty-no-match"
            />
          ) : (
            <div className="space-y-2" data-testid="v312-passage-results">
              {filteredPassages.map((hit) => (
                <PassageHitCard
                  key={hit.passageId}
                  hit={hit}
                  detailLevel={detailLevel}
                  isFocused={focusedPassageId === hit.passageId}
                  onOpenDocument={onOpenPassageDocument}
                />
              ))}
            </div>
          )
        ) : (
          <ConceptResultSection />
        )}
      </div>
    </Card>
  );
}

export function V312McpTestCard(props: V312McpTestCardProps) {
  return (
    <ConfigProvider
      theme={{ ...buildAppTheme(true), inherit: false, cssVar: { key: "cheeses-mcp-spotlight" } }}
    >
      <McpTestCardInner {...props} />
    </ConfigProvider>
  );
}
