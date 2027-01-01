import type { McpConnectionInfoResponse, McpToolName } from "@cheeses/shared";
import { Card, Collapse, List, Typography } from "antd";

/** 10 只读工具的中文短名（与 MCP_TOOL_NAMES 顺序一一对应；名称即语义，不再括号复述用途）。 */
const TOOL_LABELS: Record<McpToolName, string> = {
  check_readiness: "连接就绪探测",
  check_answerable: "命中测试",
  search_concepts: "概念搜索",
  get_concept: "概念详情",
  get_concept_relations: "概念关系",
  get_concept_evidence: "出处证据",
  get_source_excerpt: "原文片段",
  search_passages: "原段检索",
  get_passage_context: "原段上下文",
  search_memory: "证据记忆检索",
};

export interface McpToolsCardProps {
  tools: McpConnectionInfoResponse["tools"];
}

/**
 * 设置 → MCP →「只读工具」卡（ADR-064 一卡一类）：
 * 仅列 10 项白名单只读工具的英文标识与中文短名（零写工具、零黑话）。
 */
export function McpToolsCard({ tools }: McpToolsCardProps) {
  return (
    <Card size="small" title="只读工具" data-testid="mcp-tools-card">
      {/* ADR-066：说明型内容默认折叠，不占主视线；forceRender 保持工具项可被测试 / 读屏访问 */}
      <Collapse
        size="small"
        defaultActiveKey={[]}
        data-testid="mcp-tools-collapse"
        items={[
          {
            key: "tools",
            label: `${tools.length} 项只读工具（白名单，0 写工具）`,
            forceRender: true,
            children: (
              <List
                size="small"
                split
                dataSource={tools}
                renderItem={(toolName) => (
                  <List.Item
                    className="px-0! py-1!"
                    data-testid="mcp-tool-item"
                    data-tool={toolName}
                  >
                    <div className="flex min-w-0 items-center gap-3">
                      <Typography.Text code>{toolName}</Typography.Text>
                      <Typography.Text type="secondary" className="min-w-0 flex-1">
                        {TOOL_LABELS[toolName]}
                      </Typography.Text>
                    </div>
                  </List.Item>
                )}
              />
            ),
          },
        ]}
      />
    </Card>
  );
}
