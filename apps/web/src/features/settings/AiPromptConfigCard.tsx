import { ApiClientError, apiClient } from "@/lib/api-client";
import { queryKeys } from "@/lib/query-keys";
import { toast } from "@/lib/toast";
import { useDirtySessionRegistration } from "@/lib/unsaved-guard";
import type { AiPreferences, AiStatusResponse } from "@cheeses/shared";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Button, Card, Collapse, Input, Typography, theme } from "antd";
import { useEffect, useRef, useState } from "react";

interface PromptDraft {
  discovery: string;
  wiki: string;
}

export interface AiPromptConfigCardProps {
  preferences: AiPreferences;
  builtinPrompts?: { readonly discovery: string; readonly wiki: string };
}

/**
 * 语义编译 → 自定义系统提示词卡（ADR-058，成熟 Agent 风格）：
 * 区分「概念提炼（扫描笔记）」与「概念综述（概念详情页起草正文）」两块补充指令，
 * 附具体示例 placeholder 与可折叠只读「内置系统规则」。
 */
export function AiPromptConfigCard({ preferences, builtinPrompts }: AiPromptConfigCardProps) {
  const { token } = theme.useToken();
  const queryClient = useQueryClient();
  const [prefixBaseline, setPrefixBaseline] = useState<PromptDraft>({
    discovery: preferences.discovery_prompt_prefix,
    wiki: preferences.wiki_prompt_prefix,
  });
  const [prefixDraft, setPrefixDraft] = useState<PromptDraft>({
    discovery: preferences.discovery_prompt_prefix,
    wiki: preferences.wiki_prompt_prefix,
  });
  const prefixLoadedRef = useRef(false);

  useEffect(() => {
    if (prefixLoadedRef.current) return;
    prefixLoadedRef.current = true;
    const baseline = {
      discovery: preferences.discovery_prompt_prefix,
      wiki: preferences.wiki_prompt_prefix,
    };
    setPrefixBaseline(baseline);
    setPrefixDraft(baseline);
  }, [preferences]);

  const prefixDirty =
    prefixDraft.discovery !== prefixBaseline.discovery || prefixDraft.wiki !== prefixBaseline.wiki;

  useDirtySessionRegistration(
    "ai-discovery-prompt-prefix",
    prefixDirty,
    "语义编译的未保存系统提示词修改",
  );

  const savePrefixMutation = useMutation({
    mutationFn: (draft: PromptDraft) =>
      apiClient.updateAiPreferences({
        discovery_prompt_prefix: draft.discovery,
        wiki_prompt_prefix: draft.wiki,
      }),
    onSuccess: (res, draft) => {
      toast.success("已保存");
      setPrefixBaseline({ discovery: draft.discovery, wiki: draft.wiki });
      queryClient.setQueryData<AiStatusResponse>(queryKeys.aiStatus, (prev) =>
        prev ? { ...prev, ai_preferences: res.ai_preferences } : prev,
      );
    },
    onError: (err) => {
      toast.error(err instanceof ApiClientError ? err.message : "保存失败，请重试。");
    },
  });

  return (
    <Card size="small" data-testid="ai-prompt-prefix-card" title="自定义系统提示词">
      <div className="space-y-3">
        <Typography.Text type="secondary" className="block">
          作为补充指令注入系统提示词，控制提取侧重与综述风格（底层防幻觉与原文逐字核验规则保持锁定）。
        </Typography.Text>

        <div className="space-y-1">
          <Typography.Text strong className="block">
            概念提炼指令（语义编译扫描笔记时生效）
          </Typography.Text>
          <Input.TextArea
            value={prefixDraft.discovery}
            onChange={(e) => setPrefixDraft((prev) => ({ ...prev, discovery: e.target.value }))}
            placeholder="例如：优先提取架构模式、核心指标与关键决策，忽略日程与会议寒暄；概念名尽量使用中文术语。"
            autoSize={{ minRows: 2, maxRows: 6 }}
            maxLength={500}
            aria-label="概念提炼系统提示词"
            data-testid="ai-discovery-prefix-input"
          />
        </div>

        <div className="space-y-1">
          <Typography.Text strong className="block">
            概念综述指令（在概念详情页点「AI 起草综述」时生效）
          </Typography.Text>
          <Input.TextArea
            value={prefixDraft.wiki}
            onChange={(e) => setPrefixDraft((prev) => ({ ...prev, wiki: e.target.value }))}
            placeholder="例如：控制在 200 字以内，偏技术复盘风格，先给一句话定义，再列出适用场景与常见误区。"
            autoSize={{ minRows: 2, maxRows: 6 }}
            maxLength={500}
            aria-label="概念综述系统提示词"
            data-testid="ai-wiki-prefix-input"
          />
        </div>

        <div className="flex items-center gap-2">
          <Button
            size="small"
            type="primary"
            disabled={!prefixDirty}
            loading={savePrefixMutation.isPending}
            onClick={() => savePrefixMutation.mutate(prefixDraft)}
            data-testid="btn-save-ai-preferences"
          >
            保存
          </Button>
        </div>

        {builtinPrompts ? (
          <Collapse
            size="small"
            defaultActiveKey={[]}
            data-testid="builtin-prompts-collapse"
            items={[
              {
                key: "builtin",
                label: "查看内置系统规则（只读）",
                children: (
                  <div className="space-y-3">
                    <div className="space-y-1">
                      <Typography.Text strong className="block">
                        概念提炼内置规则
                      </Typography.Text>
                      <pre
                        className="m-0 whitespace-pre-wrap break-words rounded-[6px] p-2.5 font-sans"
                        style={{
                          background: token.colorFillQuaternary,
                          color: token.colorTextSecondary,
                        }}
                      >
                        {builtinPrompts.discovery}
                      </pre>
                    </div>
                    <div className="space-y-1">
                      <Typography.Text strong className="block">
                        概念综述内置规则
                      </Typography.Text>
                      <pre
                        className="m-0 whitespace-pre-wrap break-words rounded-[6px] p-2.5 font-sans"
                        style={{
                          background: token.colorFillQuaternary,
                          color: token.colorTextSecondary,
                        }}
                      >
                        {builtinPrompts.wiki}
                      </pre>
                    </div>
                  </div>
                ),
              },
            ]}
          />
        ) : null}
      </div>
    </Card>
  );
}
