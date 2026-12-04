import { QueryErrorState } from "@/components/shell/QueryErrorState";
import { apiClient } from "@/lib/api-client";
import { queryKeys } from "@/lib/query-keys";
import { useQuery } from "@tanstack/react-query";
import { Card, Spin } from "antd";
import { AiModelRow } from "./AiModelRow";

/**
 * 设置 → 模型（ADR-056 单职责独立子页）：
 * 仅展示按任务分配的模型配置（`.env` 脱敏状态 + 连通实测，0 明文密钥、绝不静默回落）。
 */

const AI_STATUS_STALE_TIME_MS = 15_000;

export function ModelsPanel() {
  const aiStatusQuery = useQuery({
    queryKey: queryKeys.aiStatus,
    queryFn: apiClient.getAiStatus,
    staleTime: AI_STATUS_STALE_TIME_MS,
  });

  const models = aiStatusQuery.data?.models ?? [];

  return (
    <div className="space-y-4" data-testid="settings-models-panel">
      <Card size="small" title="AI 模型配置" data-testid="ai-models-card">
        {aiStatusQuery.isLoading ? (
          <div className="flex justify-center py-6">
            <Spin />
          </div>
        ) : aiStatusQuery.isError ? (
          <QueryErrorState
            error={aiStatusQuery.error}
            onRetry={() => void aiStatusQuery.refetch()}
            compact
          />
        ) : (
          <div className="space-y-2">
            {models.map((slot) => (
              <AiModelRow key={slot.task} slot={slot} />
            ))}
          </div>
        )}
      </Card>
    </div>
  );
}
