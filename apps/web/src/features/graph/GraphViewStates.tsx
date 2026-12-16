import { QueryErrorState } from "@/components/shell/QueryErrorState";
import { SemanticPageTitle } from "@/components/shell/SemanticPageTitle";
import { Button, Card, Empty, Spin, Typography, theme } from "antd";

export function GraphLoadingState() {
  return (
    <div className="flex h-full items-center justify-center">
      <Spin />
    </div>
  );
}

export function GraphErrorState(props: { error: unknown; onRetry: () => void }) {
  const { token } = theme.useToken();
  return (
    <div
      className="flex h-full items-center justify-center p-6"
      style={{ background: token.colorBgContainer }}
      data-testid="graph-error-state"
    >
      <Card className="w-full max-w-[440px]">
        <SemanticPageTitle title="图谱" />
        <QueryErrorState error={props.error} onRetry={props.onRetry} retryLabel="重试" />
      </Card>
    </div>
  );
}

export function GraphEmptyState(props: { onGoToConcepts: () => void }) {
  const { token } = theme.useToken();
  return (
    <div
      className="flex h-full items-center justify-center p-6"
      style={{ background: token.colorBgContainer }}
      data-testid="graph-empty-state"
    >
      <Card className="w-full max-w-[440px] text-center">
        <SemanticPageTitle title="图谱" />
        <Empty
          image={Empty.PRESENTED_IMAGE_SIMPLE}
          description={
            <div className="space-y-1">
              <Typography.Title level={4}>暂无已确认概念图谱</Typography.Title>
              <p style={{ color: token.colorTextSecondary }}>
                图谱仅展示已确认概念与人工建立的显式关系。请先确认或新建概念后再回来浏览。
              </p>
            </div>
          }
        >
          <div className="pb-2">
            <Button type="primary" onClick={props.onGoToConcepts}>
              前往概念库
            </Button>
          </div>
        </Empty>
      </Card>
    </div>
  );
}
