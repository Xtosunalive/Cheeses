import { QueryErrorState } from "@/components/shell/QueryErrorState";
import { ApiClientError } from "@/lib/api-client";
import { Button, Card, Spin, theme } from "antd";

/**
 * 概念详情四态之「加载中 / 请求失败」帧（AC-R7-07 诚实四态）：
 * 按 ApiClientError.status 分流 404（对象可能已被移除）与网络/服务错误（就近重试），
 * 供页面与抽屉两种形态复用。
 */
export function ConceptDetailLoading() {
  return (
    <div className="flex h-full min-h-[200px] items-center justify-center">
      <Spin />
    </div>
  );
}

export function ConceptDetailErrorCard({
  error,
  onRetry,
  onBackToOrigin,
  backLabel,
}: {
  error: unknown;
  onRetry: () => void;
  onBackToOrigin: () => void;
  backLabel: string;
}) {
  const { token } = theme.useToken();
  const isNotFound = error instanceof ApiClientError && error.status === 404;

  return (
    <div className="flex h-full items-center justify-center p-6">
      <Card className="w-full max-w-[420px] text-center">
        {isNotFound ? (
          <>
            <p className="mb-3" style={{ color: token.colorText }}>
              未找到该概念，可能已在本地目录中被移除。
            </p>
            <Button size="small" onClick={onBackToOrigin}>
              {backLabel}
            </Button>
          </>
        ) : (
          <QueryErrorState
            error={error}
            onRetry={onRetry}
            compact
            extraAction={{ label: backLabel, onClick: onBackToOrigin }}
          />
        )}
      </Card>
    </div>
  );
}
