import { ApiClientError, apiClient } from "@/lib/api-client";
import { queryKeys } from "@/lib/query-keys";
import { toast } from "@/lib/toast";
import { useDirtySessionRegistration } from "@/lib/unsaved-guard";
import type {
  AiModelEntryPatch,
  AiModelEntryView,
  AiStatusResponse,
  AiTask,
  UpdateAiModelsRequest,
} from "@cheeses/shared";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Button, Card, Input, Tooltip, Typography, theme } from "antd";
import { Save } from "lucide-react";
import { useEffect, useRef, useState } from "react";

export function toChineseModelError(raw: string | undefined, fallback: string): string {
  const trimmed = raw?.trim();
  if (!trimmed) return fallback;
  if (/^[A-Za-z0-9_:\s().-]+$/.test(trimmed)) return fallback;
  return trimmed;
}

export function StatusDot({
  color,
  label,
  testId,
}: { color: string; label: string; testId?: string }) {
  return (
    <span className="inline-flex items-center gap-1.5" data-testid={testId}>
      <span
        aria-hidden="true"
        className="inline-block h-1.5 w-1.5 shrink-0 rounded-full"
        style={{ backgroundColor: color }}
      />
      <Typography.Text type="secondary">{label}</Typography.Text>
    </span>
  );
}

export interface ModelSlotPrefillDraft {
  readonly seq: number;
  readonly baseUrl: string;
  readonly model: string;
}

export interface ModelSlotCardProps {
  readonly title: string;
  readonly cardTestId: string;
  readonly testIdPrefix: string;
  readonly saveTestId: string;
  readonly clearKeyTestId: string;
  readonly task: AiTask;
  readonly dirtySessionKey: string;
  readonly dirtyLabel: string;
  readonly config?: AiModelEntryView;
  readonly prefillDraft?: ModelSlotPrefillDraft | null;
  readonly baseUrlPlaceholder: string;
  readonly modelPlaceholder: string;
  readonly emptyKeyPlaceholder: string;
  readonly buildSavePayload: (patch: AiModelEntryPatch) => UpdateAiModelsRequest;
  readonly extractSavedEntry: (res: {
    ai_models_config: {
      default_model: AiModelEntryView;
      overrides: { embedding?: AiModelEntryView };
    };
  }) => AiModelEntryView | undefined;
  readonly onSaved?: () => void;
  readonly children?: React.ReactNode;
}

export function ModelSlotCard(props: ModelSlotCardProps) {
  const { token } = theme.useToken();
  const queryClient = useQueryClient();
  const [baseUrl, setBaseUrl] = useState("");
  const [model, setModel] = useState("");
  const [apiKeyInput, setApiKeyInput] = useState("");
  const [baseline, setBaseline] = useState({ baseUrl: "", model: "" });
  const [testResult, setTestResult] = useState<{ ok: boolean; label: string } | null>(null);
  const loadedRef = useRef(false);
  const lastAppliedPrefillSeqRef = useRef<number | null>(null);

  useEffect(() => {
    if (loadedRef.current) return;
    if (!props.config) return;
    loadedRef.current = true;
    setBaseUrl(props.config.base_url);
    setModel(props.config.model);
    setBaseline({ baseUrl: props.config.base_url, model: props.config.model });
  }, [props.config]);

  useEffect(() => {
    if (!props.prefillDraft) return;
    if (lastAppliedPrefillSeqRef.current === props.prefillDraft.seq) return;
    lastAppliedPrefillSeqRef.current = props.prefillDraft.seq;
    setBaseUrl(props.prefillDraft.baseUrl);
    setModel(props.prefillDraft.model);
    setTestResult(null);
  }, [props.prefillDraft]);

  const isDirty =
    baseUrl !== baseline.baseUrl || model !== baseline.model || apiKeyInput.trim().length > 0;
  useDirtySessionRegistration(props.dirtySessionKey, isDirty, props.dirtyLabel);

  const saveMutation = useMutation({
    mutationFn: (opts?: { clearKey?: boolean }) =>
      apiClient.updateAiModels(
        props.buildSavePayload({
          base_url: baseUrl.trim(),
          model: model.trim(),
          ...(opts?.clearKey
            ? { clear_api_key: true }
            : apiKeyInput.trim()
              ? { api_key: apiKeyInput.trim() }
              : {}),
        }),
      ),
    onSuccess: async (res) => {
      toast.success("模型配置已保存");
      const saved = props.extractSavedEntry(res);
      const nextBaseUrl = saved?.base_url ?? baseUrl.trim();
      const nextModel = saved?.model ?? model.trim();
      setBaseUrl(nextBaseUrl);
      setModel(nextModel);
      setBaseline({ baseUrl: nextBaseUrl, model: nextModel });
      setApiKeyInput("");
      setTestResult(null);
      queryClient.setQueryData<AiStatusResponse>(queryKeys.aiStatus, (prev) =>
        prev
          ? {
              ...prev,
              models: res.models,
              ai_models_config: res.ai_models_config,
              ...(res.embedding_index_enabled !== undefined
                ? { embedding_index_enabled: res.embedding_index_enabled }
                : {}),
            }
          : prev,
      );
      await queryClient.invalidateQueries({ queryKey: queryKeys.aiStatus });
      props.onSaved?.();
    },
    onError: (err) => {
      const msg = err instanceof ApiClientError ? err.message : undefined;
      toast.error(toChineseModelError(msg, "保存失败，请检查配置格式后重试。"));
    },
  });

  const testMutation = useMutation({
    mutationFn: () => apiClient.testAiModel({ task: props.task }),
    onSuccess: async (res) => {
      if (res.ok) {
        setTestResult({ ok: true, label: `连通正常（${res.latency_ms} ms）` });
        await queryClient.invalidateQueries({ queryKey: queryKeys.aiStatus });
        return;
      }
      setTestResult({
        ok: false,
        label: toChineseModelError(res.error, "连通测试失败，请检查模型配置。"),
      });
    },
    onError: (err) => {
      const msg = err instanceof Error ? err.message : undefined;
      setTestResult({
        ok: false,
        label: toChineseModelError(msg, "连通测试失败，请检查模型配置。"),
      });
    },
  });

  return (
    <Card
      size="small"
      title={props.title}
      data-testid={props.cardTestId}
      extra={
        <Tooltip title="保存配置" trigger={["hover", "focus"]}>
          <Button
            size="small"
            type="primary"
            aria-label="保存配置"
            icon={<Save />}
            disabled={!isDirty}
            loading={saveMutation.isPending}
            onClick={() => saveMutation.mutate(undefined)}
            data-testid={props.saveTestId}
          />
        </Tooltip>
      }
    >
      <div className="flex flex-col gap-3">
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <div className="space-y-1">
            <Typography.Text type="secondary" className="micro block">
              接口地址
            </Typography.Text>
            <Input
              value={baseUrl}
              onChange={(e) => setBaseUrl(e.target.value)}
              placeholder={props.baseUrlPlaceholder}
              aria-label={`${props.title}接口地址`}
              data-testid={`${props.testIdPrefix}-base-url`}
            />
          </div>
          <div className="space-y-1">
            <Typography.Text type="secondary" className="micro block">
              模型名称
            </Typography.Text>
            <Input
              value={model}
              onChange={(e) => setModel(e.target.value)}
              placeholder={props.modelPlaceholder}
              aria-label={`${props.title}模型名称`}
              data-testid={`${props.testIdPrefix}-name`}
            />
          </div>
        </div>

        <ModelSlotKeyAndTestRow
          slotProps={props}
          apiKeyInput={apiKeyInput}
          onApiKeyInputChange={setApiKeyInput}
          savePending={saveMutation.isPending}
          onClearKey={() => saveMutation.mutate({ clearKey: true })}
          testResult={testResult}
          testPending={testMutation.isPending}
          onTest={() => testMutation.mutate()}
        />
        {props.children}
      </div>
    </Card>
  );
}

interface ModelSlotKeyRowProps {
  readonly slotProps: ModelSlotCardProps;
  readonly apiKeyInput: string;
  readonly onApiKeyInputChange: (value: string) => void;
  readonly savePending: boolean;
  readonly onClearKey: () => void;
  readonly testResult: { ok: boolean; label: string } | null;
  readonly testPending: boolean;
  readonly onTest: () => void;
}

function ModelSlotKeyAndTestRow(p: ModelSlotKeyRowProps) {
  const { token } = theme.useToken();
  const { slotProps, testResult } = p;
  return (
    <div className="flex flex-wrap items-center justify-between gap-3">
      <div className="flex min-w-0 flex-1 flex-wrap items-center gap-2">
        <Input.Password
          value={p.apiKeyInput}
          onChange={(e) => p.onApiKeyInputChange(e.target.value)}
          placeholder={
            slotProps.config?.api_key_configured
              ? `已保存（${slotProps.config.api_key_masked}），留空保持不变`
              : slotProps.emptyKeyPlaceholder
          }
          aria-label={`${slotProps.title} API Key`}
          className="max-w-md"
          data-testid={`${slotProps.testIdPrefix}-api-key`}
        />
        {slotProps.config?.api_key_configured ? (
          <Button
            size="small"
            loading={p.savePending}
            onClick={p.onClearKey}
            data-testid={slotProps.clearKeyTestId}
          >
            清除已存密钥
          </Button>
        ) : null}
      </div>
      <div className="flex flex-wrap items-center gap-2">
        {testResult ? (
          <StatusDot
            color={testResult.ok ? token.colorSuccess : token.colorError}
            label={testResult.label}
            testId={
              testResult.ok
                ? `ai-model-test-ok-${slotProps.task}`
                : `ai-model-test-error-${slotProps.task}`
            }
          />
        ) : null}
        <Button
          size="small"
          loading={p.testPending}
          onClick={p.onTest}
          data-testid={`btn-test-model-${slotProps.task}`}
        >
          测试连通
        </Button>
      </div>
    </div>
  );
}
