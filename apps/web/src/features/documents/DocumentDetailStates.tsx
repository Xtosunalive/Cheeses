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
}: {
  error: unknown;
  onRetry: () => void;
  onBackToOverview: () => void;
}) {
  const isNotFound = error instanceof ApiClientError && error.status === 404;

  return (
    <div className="flex h-full items-center justify-center p-6">
      <Card className="w-full max-w-[420px] text-center">
        {isNotFound ? (
          <div className="space-y-3">
            <p className="m-0">该文档不存在或已被自动移出文档库。</p>
            <Button size="small" onClick={onBackToOverview}>
              返回文档总览
            </Button>
          </div>
        ) : (
          <QueryErrorState
            error={error}
            onRetry={onRetry}
            compact
            extraAction={{ label: "返回文档总览", onClick: onBackToOverview }}
          />
        )}
      </Card>
    </div>
  );
}
