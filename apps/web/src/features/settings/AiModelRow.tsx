import { ApiClientError, apiClient } from "@/lib/api-client";
import { queryKeys } from "@/lib/query-keys";
import { toast } from "@/lib/toast";
import {
  AI_MODEL_ENV_KEYS,
  type AiModelEntryView,
  type AiModelSlot,
  type AiTask,
  type UpdateAiModelsRequest,
} from "@cheeses/shared";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Button, Input, Tag, Tooltip, Typography, theme } from "antd";
import { Save } from "lucide-react";
import { useState } from "react";

const TASK_LABELS: Record<AiTask, string> = {
  discovery: "概念提炼",
  clustering: "同义归并",
  wiki: "综述起草",
  embedding: "语义检索模型",
};

const SOURCE_LABELS: Record<NonNullable<AiModelSlot["source"]>, string> = {
  ui_override: "已指定模型",
  ui_default: "统一模型",
  env: "环境变量",
  none: "未配置",
};

export interface AiModelRowProps {
  slot: AiModelSlot;
  overrideEntry?: AiModelEntryView;
}

/**
 * 单任务模型行（ADR-058）：
 * - 展示生效来源；独立覆盖 / 环境变量来源才展示端点与脱敏密钥态，
 *   跟随统一模型时不重复上方默认模型卡已有的端点与密钥信息（0 明文密钥）；
 * - 支持就地展开「单独覆盖」为该任务独立配置模型，或一键恢复跟随统一模型；
 * - 原地「测试连通」即时返回延迟或清晰错误（纯 .env 模式绝不静默回落）。
 */
export function AiModelRow({ slot, overrideEntry }: AiModelRowProps) {
  const queryClient = useQueryClient();
  const { token } = theme.useToken();
  const [rowError, setRowError] = useState<string | null>(null);
  const [rowOk, setRowOk] = useState<string | null>(null);
  const [editing, setEditing] = useState(false);
  const [baseUrl, setBaseUrl] = useState(overrideEntry?.base_url ?? "");
  const [model, setModel] = useState(overrideEntry?.model ?? "");
  const [apiKey, setApiKey] = useState("");

  const hasOverride = slot.source === "ui_override" || Boolean(overrideEntry);

  const openEditor = () => {
    setBaseUrl(overrideEntry?.base_url ?? (slot.source === "ui_override" ? slot.base_url : ""));
    setModel(overrideEntry?.model ?? (slot.source === "ui_override" ? slot.model : ""));
    setApiKey("");
    setEditing(true);
  };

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
      setRowError(
        err instanceof Error
          ? `${err.message}（涉及键位：${Object.values(AI_MODEL_ENV_KEYS[slot.task]).join(" / ")}）`
          : "连通测试失败，请重试。",
      );
    },
  });

  const saveOverrideMutation = useMutation({
    mutationFn: (payload: UpdateAiModelsRequest) => apiClient.updateAiModels(payload),
    onSuccess: async (res) => {
      toast.success("已保存模型配置");
      setEditing(false);
      setApiKey("");
      setRowError(null);
      setRowOk(null);
      queryClient.setQueryData(queryKeys.aiStatus, (prev: unknown) =>
        prev && typeof prev === "object"
          ? {
              ...(prev as Record<string, unknown>),
              models: res.models,
              ai_models_config: res.ai_models_config,
            }
          : prev,
      );
      await queryClient.invalidateQueries({ queryKey: queryKeys.aiStatus });
    },
    onError: (err) => {
      toast.error(err instanceof ApiClientError ? err.message : "保存失败，请检查配置格式。");
    },
  });

  // 统一模型时端点与密钥态已在上方默认模型卡表达，行内不再重复（同一信息只出现一次）。
  const followsDefault = slot.source === "ui_default";
  const keyStatus =
    !slot.enabled || followsDefault
      ? ""
      : slot.api_key_configured
        ? slot.api_key_var
          ? `密钥已配（\${${slot.api_key_var}}）`
          : slot.api_key_masked
            ? `密钥已配（${slot.api_key_masked}）`
            : "密钥已配"
        : "未填密钥";

  const sourceTag = slot.source ? SOURCE_LABELS[slot.source] : slot.enabled ? "已配置" : "未配置";

  return (
    <div
      className="space-y-2 rounded-[6px] px-3 py-2.5"
      style={{ background: token.colorFillQuaternary }}
      data-testid={`ai-model-row-${slot.task}`}
      data-task-enabled={slot.enabled ? "true" : "false"}
    >
      <div className="flex min-w-0 items-center justify-between gap-2">
        <div className="flex min-w-0 flex-wrap items-center gap-2">
          <Typography.Text strong>{TASK_LABELS[slot.task]}</Typography.Text>
          <Tag
            color={slot.enabled ? "processing" : "default"}
            style={{ marginInlineEnd: 0 }}
            data-testid={`ai-model-source-${slot.task}`}
          >
            {sourceTag}
          </Tag>
          {!followsDefault ? (
            <Typography.Text
              className="min-w-0 truncate"
              type={slot.enabled ? undefined : "secondary"}
            >
              {slot.enabled
                ? `${slot.base_url}｜${slot.model}`
                : slot.task === "embedding"
                  ? "点「指定模型」配置语义检索模型"
                  : "填写统一默认模型，或点「指定模型」"}
            </Typography.Text>
          ) : null}
          {keyStatus ? (
            <Typography.Text type={slot.api_key_configured ? "secondary" : "warning"}>
              {keyStatus}
            </Typography.Text>
          ) : null}
        </div>
        <div className="flex shrink-0 items-center gap-1.5">
          <Button
            size="small"
            onClick={() => (editing ? setEditing(false) : openEditor())}
            data-testid={`btn-override-model-${slot.task}`}
          >
            {editing ? "收起" : hasOverride ? "修改模型" : "指定模型"}
          </Button>
          <Button
            size="small"
            loading={testMutation.isPending}
            onClick={() => testMutation.mutate()}
            data-testid={`btn-test-model-${slot.task}`}
          >
            测试连通
          </Button>
        </div>
      </div>

      {editing ? (
        <AiModelOverrideForm
          slot={slot}
          overrideEntry={overrideEntry}
          hasOverride={hasOverride}
          baseUrl={baseUrl}
          model={model}
          apiKey={apiKey}
          onBaseUrlChange={setBaseUrl}
          onModelChange={setModel}
          onApiKeyChange={setApiKey}
          saving={saveOverrideMutation.isPending}
          onSave={(payload) => saveOverrideMutation.mutate(payload)}
          borderColor={token.colorBorderSecondary}
          bgColor={token.colorBgContainer}
        />
      ) : null}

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

function AiModelOverrideForm(props: {
  slot: AiModelSlot;
  overrideEntry?: AiModelEntryView;
  hasOverride: boolean;
  baseUrl: string;
  model: string;
  apiKey: string;
  onBaseUrlChange: (value: string) => void;
  onModelChange: (value: string) => void;
  onApiKeyChange: (value: string) => void;
  saving: boolean;
  onSave: (payload: UpdateAiModelsRequest) => void;
  borderColor: string;
  bgColor: string;
}) {
  const { slot, overrideEntry, hasOverride, baseUrl, model, apiKey, saving } = props;
  return (
    <div
      className="space-y-2 rounded-[6px] p-3"
      style={{
        background: props.bgColor,
        border: `1px solid ${props.borderColor}`,
      }}
      data-testid={`ai-model-override-form-${slot.task}`}
    >
      <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
        <Input
          size="small"
          value={baseUrl}
          onChange={(e) => props.onBaseUrlChange(e.target.value)}
          placeholder="接口地址，如 https://api.openai.com/v1"
          aria-label={`${TASK_LABELS[slot.task]}接口地址`}
          data-testid={`override-base-url-${slot.task}`}
        />
        <Input
          size="small"
          value={model}
          onChange={(e) => props.onModelChange(e.target.value)}
          placeholder="模型名称，如 gpt-4o-mini"
          aria-label={`${TASK_LABELS[slot.task]}模型名称`}
          data-testid={`override-model-${slot.task}`}
        />
      </div>
      <Input.Password
        size="small"
        value={apiKey}
        onChange={(e) => props.onApiKeyChange(e.target.value)}
        placeholder={
          overrideEntry?.api_key_configured
            ? `已保存（${overrideEntry.api_key_masked}），留空保持不变`
            : "API Key（本机 Ollama 等无鉴权服务可留空）"
        }
        aria-label={`${TASK_LABELS[slot.task]} API Key`}
        data-testid={`override-api-key-${slot.task}`}
      />
      <div className="flex flex-wrap items-center gap-2">
        <Tooltip title="保存模型" trigger={["hover", "focus"]}>
          <Button
            size="small"
            type="primary"
            aria-label="保存模型"
            icon={<Save />}
            loading={saving}
            onClick={() =>
              props.onSave({
                overrides: {
                  [slot.task]: {
                    base_url: baseUrl.trim(),
                    model: model.trim(),
                    ...(apiKey.trim() ? { api_key: apiKey.trim() } : {}),
                  },
                },
              })
            }
            data-testid={`btn-save-override-${slot.task}`}
          />
        </Tooltip>
        {hasOverride ? (
          <Button
            size="small"
            loading={saving}
            onClick={() =>
              props.onSave({
                overrides: { [slot.task]: null },
              })
            }
            data-testid={`btn-clear-override-${slot.task}`}
          >
            恢复默认
          </Button>
        ) : null}
      </div>
    </div>
  );
}
