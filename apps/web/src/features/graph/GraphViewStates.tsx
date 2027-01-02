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

export interface GraphEmptyStateProps {
  onGoToConcepts?: () => void;
  onGoSearch?: () => void;
  onTryDemo?: () => void;
  tryingDemo?: boolean;
}

export function GraphEmptyState(props: GraphEmptyStateProps) {
  const { token } = theme.useToken();
  const handlePrimary = props.onGoSearch ?? props.onGoToConcepts;

  return (
    <div
      className="flex h-full items-center justify-center p-6"
      style={{ background: token.colorBgContainer }}
      data-testid="graph-empty-state"
    >
      <Card
        className="w-full max-w-[480px] text-center"
        style={{ borderColor: token.colorBorderSecondary }}
      >
        <SemanticPageTitle title="图谱" />
        <Empty
          image={Empty.PRESENTED_IMAGE_SIMPLE}
          description={
            <div className="space-y-2">
              <Typography.Title level={4} className="m-0!">
                暂无概念关系图谱
              </Typography.Title>
              <Typography.Paragraph type="secondary" className="mb-0!">
                保存至少两条概念卡片并建立关联后，这里会展示它们的关系图谱。全文搜索与 AI
                助手查询不受影响。
              </Typography.Paragraph>
            </div>
          }
        >
          <div className="flex flex-wrap items-center justify-center gap-2 pt-2">
            {handlePrimary ? (
              <Button
                type="primary"
                onClick={handlePrimary}
                data-testid="btn-graph-empty-go-search"
              >
                去搜索并添加概念
              </Button>
            ) : null}
            {props.onTryDemo ? (
              <Button
                onClick={props.onTryDemo}
                loading={props.tryingDemo}
                data-testid="btn-graph-empty-try-demo"
              >
                查看示例笔记
              </Button>
            ) : null}
          </div>
        </Empty>
      </Card>
    </div>
  );
}
