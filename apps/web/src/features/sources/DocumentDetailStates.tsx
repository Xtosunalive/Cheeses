import { QueryErrorState } from "@/components/shell/QueryErrorState";
import { ApiClientError } from "@/lib/api-client";
import { Button, Card, Spin } from "antd";

export function DocumentDetailLoading() {
  return (
    <div className="flex h-full items-center justify-center">
      <Spin />
    </div>
  );
}

/**
 * AC-R7-07 诚实四态：按 `ApiClientError.status` 分流 404（对象不存在）与
 * 网络/服务错误（就近「重试」），绝不伪装空文档。
 */
export function DocumentDetailLoadError({
  error,
  onRetry,
  onBackToOverview,
  onReturnToMcpTest,
}: {
  error: unknown;
  onRetry: () => void;
  onBackToOverview: () => void;
  onReturnToMcpTest?: () => void;
}) {
  const isNotFound = error instanceof ApiClientError && error.status === 404;
  const isForbidden = error instanceof ApiClientError && error.status === 403;

  return (
    <div className="flex h-full items-center justify-center p-6">
      <Card className="w-full max-w-[420px] text-center">
        {isForbidden ? (
          <div className="space-y-3">
            <p className="m-0">
              该文档不在你的可见范围内。你可以查看本人名下文档，或联系系统所有者调整归属。
            </p>
            <div className="flex items-center justify-center gap-2">
              <Button size="small" onClick={onBackToOverview}>
                返回文档总览
              </Button>
            </div>
          </div>
        ) : isNotFound ? (
          <div className="space-y-3">
            <p className="m-0">该文档不存在或已被自动移出文档库。</p>
            <div className="flex items-center justify-center gap-2">
              {onReturnToMcpTest ? (
                <Button
                  size="small"
                  type="primary"
                  onClick={onReturnToMcpTest}
                  data-testid="btn-return-mcp-test"
                >
                  返回检索测试
                </Button>
              ) : null}
              <Button size="small" onClick={onBackToOverview}>
                返回文档总览
              </Button>
            </div>
          </div>
        ) : (
          <div className="space-y-3">
            <QueryErrorState
              error={error}
              onRetry={onRetry}
              compact
              extraAction={{ label: "返回文档总览", onClick: onBackToOverview }}
            />
            {onReturnToMcpTest ? (
              <div className="flex justify-center">
                <Button
                  size="small"
                  type="primary"
                  onClick={onReturnToMcpTest}
                  data-testid="btn-return-mcp-test"
                >
                  返回检索测试
                </Button>
              </div>
            ) : null}
          </div>
        )}
      </Card>
    </div>
  );
}
