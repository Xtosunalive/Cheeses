import type { RelationSuggestion, WindowCooccurrenceHit } from "@cheeses/shared";
import { Progress, Tooltip, Typography, theme } from "antd";

/**
 * 建图建议证据分区（v3.0 M23 双路得分 + v3.1 M25 窗口级共现第三块）：
 * 自 RelationSuggestionsDrawer 拆出守单文件 ≤ 400 行红线（AGENTS §3）。
 * 双路得分严格分区：文档共现 ‖ 已确认边图拓扑；窗口级共现仅作段落/行号下钻展示
 * （正交计分，不进综合分）；他人私有文档只显示标题，locator 原样展示。
 * 返工轮 2 样稿：命中行 `L{n}` 可点（悬停见「在源文档中查看」），跳转由宿主注入。
 */
export function RelationSuggestionEvidenceBlocks({
  suggestion,
  onOpenHit,
}: {
  suggestion: RelationSuggestion;
  onOpenHit?: (hit: WindowCooccurrenceHit) => void;
}) {
  const { token } = theme.useToken();

  return (
    <>
      <div className="grid grid-cols-2 gap-3">
        <div className="space-y-1">
          <Typography.Text type="secondary">文档共现分</Typography.Text>
          <Progress
            percent={Math.round(suggestion.cooccurrence.score * 100)}
            size="small"
            className="mb-0!"
          />
          <Tooltip
            title={
              <div className="space-y-0.5">
                {suggestion.cooccurrence.shared_docs.map((doc) => (
                  <div key={doc.document_id}>{doc.relative_path || doc.title || "受保护来源"}</div>
                ))}
              </div>
            }
          >
            <Typography.Text type="secondary" className="micro cursor-default">
              共同文档 {suggestion.cooccurrence.shared_doc_count}
            </Typography.Text>
          </Tooltip>
        </div>
        <div className="space-y-1">
          <Typography.Text type="secondary">已确认边图拓扑分</Typography.Text>
          <Progress
            percent={Math.round(suggestion.topology.score * 100)}
            size="small"
            className="mb-0!"
          />
          <Typography.Text type="secondary" className="micro block truncate!">
            共同邻居 {suggestion.topology.common_neighbor_count}
            {suggestion.topology.common_neighbor_names.length > 0
              ? `：${suggestion.topology.common_neighbor_names.join("、")}`
              : ""}
          </Typography.Text>
          <Typography.Text type="secondary" className="micro block">
            Adamic-Adar {suggestion.topology.adamic_adar.toFixed(2)}
          </Typography.Text>
        </div>
      </div>
      <div className="flex items-center gap-2">
        <Typography.Text type="secondary">综合分</Typography.Text>
        <Progress
          percent={Math.round(suggestion.combined_score * 100)}
          size="small"
          className="mb-0! min-w-0 flex-1"
        />
      </div>

      {/* v3.1 M25（ADR-104 / VAL-15）：窗口级共现细粒度依据（正交计分，不进综合分）——
          仅作段落/行号下钻展示；他人私有文档只显示标题，locator 原样展示。 */}
      {suggestion.window_cooccurrence ? (
        <div className="space-y-1" data-testid={`window-cooccurrence-${suggestion.fingerprint}`}>
          <div className="flex items-center gap-2">
            <Typography.Text type="secondary">段落相邻</Typography.Text>
            <Typography.Text type="secondary" className="micro">
              共同段落 {suggestion.window_cooccurrence.shared_window_count}
            </Typography.Text>
          </div>
          <div className="space-y-1.5 rounded-lg p-2.5" style={{ background: token.colorBgLayout }}>
            {suggestion.window_cooccurrence.hits.map((hit) => (
              <div
                key={`${hit.document_id}|${hit.locator}|${hit.line}`}
                className="space-y-0.5"
                data-testid={`evidence-hit-${hit.document_id}-${hit.line}`}
              >
                <Typography.Text className="micro">
                  {hit.relative_path ? (
                    <>
                      {hit.title}（
                      <Tooltip title="在源文档中查看" trigger={["hover", "focus"]}>
                        <Typography.Text
                          className="micro cursor-pointer"
                          style={{ color: token.colorPrimary }}
                          onClick={() => onOpenHit?.(hit)}
                        >
                          {hit.locator}
                        </Typography.Text>
                      </Tooltip>
                      ）
                    </>
                  ) : (
                    hit.title
                  )}
                </Typography.Text>
                <Typography.Paragraph className="mb-0!" type="secondary">
                  {hit.excerpt}
                </Typography.Paragraph>
              </div>
            ))}
          </div>
        </div>
      ) : null}
    </>
  );
}
