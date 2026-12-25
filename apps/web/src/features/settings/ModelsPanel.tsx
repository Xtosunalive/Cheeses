import { QueryErrorState } from "@/components/shell/QueryErrorState";
import { ApiClientError, apiClient } from "@/lib/api-client";
import { queryKeys } from "@/lib/query-keys";
import { toast } from "@/lib/toast";
import { useDirtySessionRegistration } from "@/lib/unsaved-guard";
import type { AiStatusResponse } from "@cheeses/shared";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Button, Card, Input, Spin, Tooltip, Typography } from "antd";
import { Save } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { AiModelRow } from "./AiModelRow";

/**
 * 设置 → 模型（ADR-056 / ADR-058；ADR-064 一卡一类）：
 * - 卡 1「统一默认模型」：填写一次即可供证据自动整理、L0/L1 分层摘要等任务共用，
 *   原子保存至本机 0600 私有安全文件（永不入 Git，接口 0 明文密钥回显）；
 * - 卡 2「各任务模型」：按任务查看生效来源（含语义检索模型），按需单独覆盖某一任务模型，
 *   并原地一键「测试连通」。
 * 加载 / 失败态为单卡，不设卡标题（页名由导航+面包屑承担）。
 */

const AI_STATUS_STALE_TIME_MS = 15_000;

export function ModelsPanel() {
  const queryClient = useQueryClient();
  const aiStatusQuery = useQuery({
    queryKey: queryKeys.aiStatus,
    queryFn: apiClient.getAiStatus,
    staleTime: AI_STATUS_STALE_TIME_MS,
  });

  const defaultConfig = aiStatusQuery.data?.ai_models_config?.default_model;
  const [baseUrl, setBaseUrl] = useState("");
  const [model, setModel] = useState("");
  const [apiKeyInput, setApiKeyInput] = useState("");
  const [baseline, setBaseline] = useState({ baseUrl: "", model: "" });
  const loadedRef = useRef(false);

  useEffect(() => {
    if (!defaultConfig || loadedRef.current) return;
    loadedRef.current = true;
    setBaseUrl(defaultConfig.base_url);
    setModel(defaultConfig.model);
    setBaseline({ baseUrl: defaultConfig.base_url, model: defaultConfig.model });
  }, [defaultConfig]);

  const isDirty =
    baseUrl !== baseline.baseUrl || model !== baseline.model || apiKeyInput.trim().length > 0;
  useDirtySessionRegistration("settings-ai-models", isDirty, "模型配置的未保存修改");

  const saveDefaultMutation = useMutation({
    mutationFn: (opts?: { clearKey?: boolean }) =>
      apiClient.updateAiModels({
        default_model: {
          base_url: baseUrl.trim(),
          model: model.trim(),
          ...(opts?.clearKey
            ? { clear_api_key: true }
            : apiKeyInput.trim()
              ? { api_key: apiKeyInput.trim() }
              : {}),
        },
      }),
    onSuccess: async (res) => {
      toast.success("模型配置已保存");
      const saved = res.ai_models_config.default_model;
      setBaseUrl(saved.base_url);
      setModel(saved.model);
      setBaseline({ baseUrl: saved.base_url, model: saved.model });
      setApiKeyInput("");
      queryClient.setQueryData<AiStatusResponse>(queryKeys.aiStatus, (prev) =>
        prev ? { ...prev, models: res.models, ai_models_config: res.ai_models_config } : prev,
      );
      await queryClient.invalidateQueries({ queryKey: queryKeys.aiStatus });
    },
    onError: (err) => {
      toast.error(err instanceof ApiClientError ? err.message : "保存失败，请检查地址格式后重试。");
    },
  });

  if (aiStatusQuery.isLoading) {
    return (
      <div className="flex flex-col gap-4" data-testid="settings-models-panel">
        <Card size="small" data-testid="ai-models-card">
          <div className="flex justify-center py-6">
            <Spin />
          </div>
        </Card>
      </div>
    );
  }

  if (aiStatusQuery.isError) {
    return (
      <div className="flex flex-col gap-4" data-testid="settings-models-panel">
        <Card size="small" data-testid="ai-models-card">
          <QueryErrorState
            error={aiStatusQuery.error}
            onRetry={() => void aiStatusQuery.refetch()}
            compact
          />
        </Card>
      </div>
    );
  }

  const models = aiStatusQuery.data?.models ?? [];
  const overrides = aiStatusQuery.data?.ai_models_config?.overrides ?? {};

  return (
    <div className="flex flex-col gap-4" data-testid="settings-models-panel">
      <Card
        size="small"
        title="统一默认模型"
        data-testid="ai-default-model-card"
        /* ADR-066：卡片级保存 / 提交类主按钮唯一位置 = 卡头右上 extra */
        extra={
          <Tooltip title="保存配置" trigger={["hover", "focus"]}>
            <Button
              size="small"
              type="primary"
              aria-label="保存配置"
              icon={<Save />}
              disabled={!isDirty}
              loading={saveDefaultMutation.isPending}
              onClick={() => saveDefaultMutation.mutate(undefined)}
              data-testid="btn-save-default-model"
            />
          </Tooltip>
        }
      >
        <div className="space-y-3">
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div className="space-y-1">
              <Typography.Text type="secondary">接口地址</Typography.Text>
              <Input
                value={baseUrl}
                onChange={(e) => setBaseUrl(e.target.value)}
                placeholder="例如：https://api.openai.com/v1"
                aria-label="统一默认模型接口地址"
                data-testid="default-model-base-url"
              />
            </div>
            <div className="space-y-1">
              <Typography.Text type="secondary">模型名称</Typography.Text>
              <Input
                value={model}
                onChange={(e) => setModel(e.target.value)}
                placeholder="例如：gpt-4o-mini 或 deepseek-chat"
                aria-label="统一默认模型名称"
                data-testid="default-model-name"
              />
            </div>
          </div>

          <div className="space-y-1">
            <Typography.Text type="secondary">API Key</Typography.Text>
            <Input.Password
              value={apiKeyInput}
              onChange={(e) => setApiKeyInput(e.target.value)}
              placeholder={
                defaultConfig?.api_key_configured
                  ? `已保存（${defaultConfig.api_key_masked}），留空保持不变`
                  : "粘贴你的 API Key（本机 Ollama 可留空）"
              }
              aria-label="统一默认模型 API Key"
              data-testid="default-model-api-key"
            />
          </div>

          <div className="flex flex-wrap items-center gap-2 pt-0.5">
            {defaultConfig?.api_key_configured ? (
              <Button
                size="small"
                loading={saveDefaultMutation.isPending}
                onClick={() => saveDefaultMutation.mutate({ clearKey: true })}
                data-testid="btn-clear-default-model-key"
              >
                清除已存密钥
              </Button>
            ) : null}
          </div>
        </div>
      </Card>

      <Card size="small" title="各任务模型" data-testid="ai-models-card">
        <div className="space-y-2">
          {models.map((slot) => (
            <AiModelRow key={slot.task} slot={slot} overrideEntry={overrides[slot.task]} />
          ))}
        </div>
      </Card>
    </div>
  );
}
