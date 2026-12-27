import { Typography, theme } from "antd";

export interface MetricItem {
  readonly label: string;
  readonly value: number;
  readonly hasWarning?: boolean;
}

export function V314StatusDot({ tone }: { readonly tone: "success" | "warning" | "error" }) {
  const { token } = theme.useToken();
  const color =
    tone === "success"
      ? token.colorSuccess
      : tone === "warning"
        ? token.colorWarning
        : token.colorError;
  return (
    <span
      aria-hidden="true"
      className="h-1.5 w-1.5 shrink-0 rounded-full"
      style={{ backgroundColor: color }}
    />
  );
}

export function V314MetricsStrip({ metrics }: { readonly metrics: readonly MetricItem[] }) {
  const { token } = theme.useToken();

  return (
    <div
      className="grid grid-cols-3 py-4"
      style={{ borderBottom: `1px solid ${token.colorBorderSecondary}` }}
    >
      {metrics.map((metric, index) => (
        <div
          key={metric.label}
          className={index > 0 ? "pl-5" : undefined}
          style={index > 0 ? { borderLeft: `1px solid ${token.colorBorderSecondary}` } : undefined}
        >
          <div
            className="micro flex items-center gap-1.5"
            style={{ color: token.colorTextTertiary }}
          >
            {metric.hasWarning ? <V314StatusDot tone="warning" /> : null}
            <span>{metric.label}</span>
          </div>
          <Typography.Title
            level={3}
            className="m-0 mt-1 tabular-nums"
            style={{ color: token.colorText }}
          >
            {metric.value}
          </Typography.Title>
        </div>
      ))}
    </div>
  );
}
