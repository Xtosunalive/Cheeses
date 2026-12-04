import { apiClient } from "@/lib/api-client";
import { queryKeys } from "@/lib/query-keys";
import { AI_MODEL_ENV_KEYS, type AiModelSlot, type AiTask } from "@cheeses/shared";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Button, Tag, Typography, theme } from "antd";
import { useState } from "react";

const TASK_LABELS: Record<AiTask, string> = {
  discovery: "语义发现",
  clustering: "同义归并",
  wiki: "综述起草",
};

/**
 * 单任务模型行（契约 07 §1.2 卡 1）：端点主机 + 模型名 + `.env` 脱敏密钥状态 +
 * 「测试连通」（成功就近反馈延迟；失败展示后端错误与出错键位，绝不静默回落）。
 */
export function AiModelRow({ slot }: { slot: AiModelSlot }) {
  const queryClient = useQueryClient();
  const { token } = theme.useToken();
  const [rowError, setRowError] = useState<string | null>(null);
  const [rowOk, setRowOk] = useState<string | null>(null);

  const testMutation = useMutation({
    mutationFn: () => apiClient.testAiModel({ task: slot.task }),
    onSuccess: async (res) => {
      setRowError(null);
      if (res.ok) {
        setRowOk(`连通正常：${res.model}（${res.latency_ms} ms）`);
        await queryClient.invalidateQueries({ queryKey: queryKeys.aiStatus });
      } else {
        setRowOk(null);
        setRowError(res.error ?? "连通测试失败，请检查模型配置。");
      }
    },
    onError: (err) => {
      setRowOk(null);
      // 失败展示后端错误与出错键位，绝不静默
      setRowError(
        err instanceof Error
          ? `${err.message}（涉及键位：${Object.values(AI_MODEL_ENV_KEYS[slot.task]).join(" / ")}）`
          : "连通测试失败，请重试。",
      );
    },
  });

  // 任务关闭时正文已表达「未配置（已关闭 / 不回落其他任务模型）」，密钥状态不再重复同一信息
  const keyStatus = !slot.enabled
    ? ""
    : slot.api_key_configured
      ? `密钥已配（\${${slot.api_key_var}}）`
      : "密钥未配置";

  return (
    <div
      className="space-y-1.5 rounded-[6px] px-3 py-2"
      style={{ background: token.colorFillQuaternary }}
      data-testid={`ai-model-row-${slot.task}`}
      data-task-enabled={slot.enabled ? "true" : "false"}
    >
      <div className="flex min-w-0 items-center justify-between gap-2">
        <div className="flex min-w-0 flex-wrap items-center gap-2">
          <Tag color="default" style={{ marginInlineEnd: 0 }}>
            {TASK_LABELS[slot.task]}
          </Tag>
          <Typography.Text className="min-w-0 truncate">
            {slot.enabled
              ? `${slot.base_url}｜${slot.model}`
              : "未配置（已关闭 / 不回落其他任务模型）"}
          </Typography.Text>
          {keyStatus ? (
            <Typography.Text type={slot.api_key_configured ? "secondary" : "warning"}>
              {keyStatus}
            </Typography.Text>
          ) : null}
        </div>
        <Button
          size="small"
          className="shrink-0"
          loading={testMutation.isPending}
          onClick={() => testMutation.mutate()}
          data-testid={`btn-test-model-${slot.task}`}
        >
          测试连通
        </Button>
      </div>
      {rowOk ? (
        <Typography.Text
          type="success"
          className="block"
          data-testid={`ai-model-test-ok-${slot.task}`}
        >
          {rowOk}
        </Typography.Text>
      ) : null}
      {rowError ? (
        <Typography.Text
          type="danger"
          className="block"
          data-testid={`ai-model-test-error-${slot.task}`}
        >
          {rowError}
        </Typography.Text>
      ) : null}
    </div>
  );
}
