import { Card, Typography, theme } from "antd";
import { Check } from "lucide-react";

export interface McpStepItem {
  readonly num: number;
  readonly title: string;
  readonly done: boolean;
}

export interface McpStepIndicatorBarProps {
  readonly steps: readonly McpStepItem[];
}

/**
 * MCP 快速接入顶部 3 步状态指示条（v3.16）：
 * 实时反映「选择开放目录 → 生成访问令牌 → 测试查询效果」三步完成态。
 */
export function McpStepIndicatorBar({ steps }: McpStepIndicatorBarProps) {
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
            data-testid={`mcp-3step-item-${step.num}`}
            data-step-done={step.done ? "true" : "false"}
          >
            <span
              className="micro inline-flex size-5 shrink-0 items-center justify-center rounded-full font-medium tabular-nums"
              style={{
                background: step.done ? token.colorPrimary : token.colorBgContainer,
                color: step.done ? token.colorBgContainer : token.colorTextSecondary,
                border: `1px solid ${token.colorBorderSecondary}`,
              }}
            >
              {step.done ? <Check aria-hidden="true" className="size-3" /> : step.num}
            </span>
            <Typography.Text strong={step.done}>{step.title}</Typography.Text>
          </div>
        ))}
      </div>
    </Card>
  );
}
