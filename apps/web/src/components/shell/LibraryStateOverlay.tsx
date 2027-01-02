import { Alert, Button, Card, Empty, Space, Typography, theme } from "antd";

export function LoadErrorState({
  message,
  onRetry,
  onRebuildIndex,
  isRebuilding,
}: {
  message: string;
  onRetry: () => void;
  onRebuildIndex: () => void;
  isRebuilding: boolean;
}) {
  const { token } = theme.useToken();

  return (
    <div
      className="flex h-full items-center justify-center p-6"
      style={{ background: token.colorBgContainer }}
      data-testid="load-error-state"
    >
      <div className="w-full max-w-[540px]">
        <Alert
          type="error"
          showIcon
          title={<Typography.Title level={4}>知识库读取异常</Typography.Title>}
          description={
            <div className="space-y-3 pt-1">
              <Typography.Paragraph className="mb-0! break-words">{message}</Typography.Paragraph>
              <Typography.Text type="secondary">
                当前无法确认库内文档与概念状态，请先排查目录可读性或尝试重建索引。
              </Typography.Text>
              <Space>
                <Button onClick={onRetry} data-testid="btn-retry-load">
                  重试
                </Button>
                <Button
                  type="primary"
                  onClick={onRebuildIndex}
                  loading={isRebuilding}
                  data-testid="btn-error-rebuild"
                >
                  {isRebuilding ? "重建中..." : "重建索引"}
                </Button>
              </Space>
            </div>
          }
        />
      </div>
    </div>
  );
}

/**
 * 空库引导态（剧本 8：旧 register 导入入口已废除，实时监听取代手动登记）。
 */
export function EmptyLibraryState({
  onCreateConcept,
  onViewDocuments,
}: {
  onCreateConcept: () => void;
  onViewDocuments: () => void;
}) {
  const { token } = theme.useToken();

  return (
    <div
      className="flex h-full items-center justify-center p-6"
      style={{ background: token.colorBgContainer }}
      data-testid="empty-library-state"
    >
      <Card className="w-full max-w-[480px] text-center">
        <Empty
          description={
            <div className="space-y-1.5">
              <Typography.Title level={4}>目录中还没有 Markdown 笔记</Typography.Title>
              <Typography.Paragraph type="secondary" className="mb-0!">
                将 .md 笔记放入当前目录后会自动建立索引，随后即可搜索原文或连接 AI
                助手；也可以直接新建第一条概念。
              </Typography.Paragraph>
            </div>
          }
        >
          <Space wrap>
            <Button type="primary" onClick={onCreateConcept} data-testid="empty-create-concept">
              新建概念
            </Button>
            <Button onClick={onViewDocuments} data-testid="empty-view-documents">
              查看文档库
            </Button>
          </Space>
        </Empty>
      </Card>
    </div>
  );
}
