import { ApiClientError, apiClient } from "@/lib/api-client";
import { queryKeys } from "@/lib/query-keys";
import { toast } from "@/lib/toast";
import { useDirtySessionRegistration } from "@/lib/unsaved-guard";
import type { AiPreferences, AiStatusResponse, UpdateAiPreferencesRequest } from "@cheeses/shared";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Button, Card, Collapse, Input, Tooltip, theme } from "antd";
import { Save } from "lucide-react";
import { useEffect, useRef, useState } from "react";

/** 指令卡种类：概念提炼（扫描笔记）/ 概念综述（概念详情页起草正文）。 */
type AiPromptKind = "discovery" | "wiki";

interface AiPromptCardMeta {
  /** 卡名（antd Card title）。 */
  title: string;
  cardTestId: string;
  inputTestId: string;
  saveTestId: string;
  collapseTestId: string;
  /** 本卡独立的未保存守卫会话键与提示语（写明是哪张卡）。 */
  dirtySessionId: string;
  dirtySubject: string;
  ariaLabel: string;
  placeholder: string;
  /** 本卡唯一提交字段：保存只提交这一个字段，绝不夹带另一张指令卡的内容。 */
  buildPatch: (value: string) => UpdateAiPreferencesRequest;
  readValue: (preferences: AiPreferences) => string;
}

const PROMPT_CARD_META: Record<AiPromptKind, AiPromptCardMeta> = {
  discovery: {
    title: "概念提炼指令",
    cardTestId: "ai-prompt-card-discovery",
    inputTestId: "ai-discovery-prefix-input",
    saveTestId: "btn-save-ai-preferences",
    collapseTestId: "builtin-prompt-collapse-discovery",
    dirtySessionId: "ai-discovery-prompt-prefix",
    dirtySubject: "语义编译「概念提炼指令」的未保存修改",
    ariaLabel: "概念提炼系统提示词",
    placeholder:
      "例如：优先提取架构模式、核心指标与关键决策，忽略日程与会议寒暄；概念名尽量使用中文术语。",
    buildPatch: (value) => ({ discovery_prompt_prefix: value }),
    readValue: (preferences) => preferences.discovery_prompt_prefix,
  },
  wiki: {
    title: "概念综述指令",
    cardTestId: "ai-prompt-card-wiki",
    inputTestId: "ai-wiki-prefix-input",
    saveTestId: "btn-save-wiki-prompt",
    collapseTestId: "builtin-prompt-collapse-wiki",
    dirtySessionId: "ai-wiki-prompt-prefix",
    dirtySubject: "语义编译「概念综述指令」的未保存修改",
    ariaLabel: "概念综述系统提示词",
    placeholder:
      "例如：控制在 200 字以内，偏技术复盘风格，先给一句话定义，再列出适用场景与常见误区。",
    buildPatch: (value) => ({ wiki_prompt_prefix: value }),
    readValue: (preferences) => preferences.wiki_prompt_prefix,
  },
};

export interface AiPromptCardProps {
  kind: AiPromptKind;
  preferences: AiPreferences;
  /** 只读内置系统规则（服务端单源）；缺省时不渲染折叠区。 */
  builtinPrompt?: string;
}

/**
 * 语义编译 → 单张指令卡（ADR-058 成熟 Agent 风格；ADR-064 一卡一类）：
 * 同一组件渲染两次（概念提炼 / 概念综述），两张卡彼此独立——各自的草稿 / 基线 / 脏态、
 * 各自的未保存离开守卫、各自的保存（纯图标按钮，只提交本卡那一个字段）
 * 与「内置系统规则」折叠（只显示本卡文本）。
 */
export function AiPromptCard({ kind, preferences, builtinPrompt }: AiPromptCardProps) {
  const { token } = theme.useToken();
  const queryClient = useQueryClient();
  const meta = PROMPT_CARD_META[kind];
  const [baseline, setBaseline] = useState(() => meta.readValue(preferences));
  const [draft, setDraft] = useState(() => meta.readValue(preferences));
  const loadedRef = useRef(false);

  // 仅首次挂载时与服务端值同步一次；之后外部刷新不覆盖用户正在编辑的草稿。
  useEffect(() => {
    if (loadedRef.current) return;
    loadedRef.current = true;
    const synced = meta.readValue(preferences);
    setBaseline(synced);
    setDraft(synced);
  }, [meta, preferences]);

  useDirtySessionRegistration(meta.dirtySessionId, draft !== baseline, meta.dirtySubject);

  const saveMutation = useMutation({
    mutationFn: (value: string) => apiClient.updateAiPreferences(meta.buildPatch(value)),
    onSuccess: (res, value) => {
      toast.success("已保存");
      setBaseline(value);
      queryClient.setQueryData<AiStatusResponse>(queryKeys.aiStatus, (prev) =>
        prev ? { ...prev, ai_preferences: res.ai_preferences } : prev,
      );
    },
    onError: (err) => {
      toast.error(err instanceof ApiClientError ? err.message : "保存失败，请重试。");
    },
  });

  return (
    <Card
      size="small"
      title={meta.title}
      // 保存按钮收口在卡头右上角（与「保护内容清单」卡的 [+] 同款 extra 模式），
      // 避免在 textarea 与内置规则折叠之间悬一条孤立的按钮行。
      extra={
        <Tooltip title="保存" trigger={["hover", "focus"]}>
          <Button
            size="small"
            type="primary"
            aria-label="保存"
            icon={<Save />}
            disabled={draft === baseline}
            loading={saveMutation.isPending}
            onClick={() => saveMutation.mutate(draft)}
            data-testid={meta.saveTestId}
          />
        </Tooltip>
      }
      data-testid={meta.cardTestId}
    >
      <div className="space-y-3">
        <Input.TextArea
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          placeholder={meta.placeholder}
          autoSize={{ minRows: 2, maxRows: 6 }}
          maxLength={500}
          aria-label={meta.ariaLabel}
          data-testid={meta.inputTestId}
        />

        {builtinPrompt !== undefined ? (
          <Collapse
            size="small"
            defaultActiveKey={[]}
            data-testid={meta.collapseTestId}
            items={[
              {
                key: "builtin",
                label: "内置系统规则",
                children: (
                  <pre
                    className="m-0 whitespace-pre-wrap break-words rounded-[6px] p-2.5 font-sans"
                    style={{
                      background: token.colorFillQuaternary,
                      color: token.colorTextSecondary,
                    }}
                  >
                    {builtinPrompt}
                  </pre>
                ),
              },
            ]}
          />
        ) : null}
      </div>
    </Card>
  );
}
