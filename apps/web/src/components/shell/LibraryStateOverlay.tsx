import { BookOutlined, FileAddOutlined, ReloadOutlined, SyncOutlined } from "@ant-design/icons";
import { Alert, Button, Card, Empty, Space, theme } from "antd";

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
      style={{ background: token.colorBgLayout }}
      data-testid="load-error-state"
    >
      <div className="w-full max-w-[540px]">
        <Alert
          type="error"
          showIcon
          title={<span className="t-18 font-semibold">知识库读取异常</span>}
          description={
            <div className="space-y-3 pt-1">
              <p className="t-14 m-0 break-words">{message}</p>
              <p className="t-12 m-0" style={{ color: token.colorTextSecondary }}>
                当前无法确认库内文档与概念状态，请先排查目录可读性或尝试重建索引。
              </p>
              <Space>
                <Button icon={<SyncOutlined />} onClick={onRetry} data-testid="btn-retry-load">
                  重试
                </Button>
                <Button
                  type="primary"
                  icon={<ReloadOutlined />}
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

export function EmptyLibraryState({
  onImportDocument,
  onCreateConcept,
}: {
  onImportDocument: () => void;
  onCreateConcept: () => void;
}) {
  const { token } = theme.useToken();

  return (
    <div
      className="flex h-full items-center justify-center p-6"
      style={{ background: token.colorBgLayout }}
      data-testid="empty-library-state"
    >
      <Card className="w-full max-w-[480px] text-center">
        <Empty
          description={
            <div className="space-y-1.5">
              <div className="t-18 font-semibold" style={{ color: token.colorText }}>
                开始构建个人知识本体
              </div>
              <div className="t-14" style={{ color: token.colorTextSecondary }}>
                当前知识库还没有登记文档或概念。可以先导入库内已有笔记，或直接手动新建第一个概念。
              </div>
            </div>
          }
        >
          <Space wrap>
            <Button
              type="primary"
              icon={<FileAddOutlined />}
              onClick={onImportDocument}
              data-testid="empty-import-doc"
            >
              导入第一篇笔记
            </Button>
            <Button
              icon={<BookOutlined />}
              onClick={onCreateConcept}
              data-testid="empty-create-concept"
            >
              手动新建概念
            </Button>
          </Space>
        </Empty>
      </Card>
    </div>
  );
}
