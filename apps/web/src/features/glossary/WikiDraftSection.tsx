import {
  isCachedSlotDisabled,
  isModelNotConfiguredError,
  notifyModelNotConfigured,
} from "@/lib/ai-discovery";
import { ApiClientError, apiClient } from "@/lib/api-client";
import { isProposalQueuedResponse } from "@/lib/api-client-m17";
import { queryKeys } from "@/lib/query-keys";
import { toast } from "@/lib/toast";
import { clearDirtySession, useDirtySessionRegistration } from "@/lib/unsaved-guard";
import type { ConceptDetailResponse, WikiDraftResponse } from "@cheeses/shared";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Button, Input, Popconfirm, Radio, Tag, Tooltip, Typography, theme } from "antd";
import { Sparkles } from "lucide-react";
import { useState } from "react";
import { DetailSectionLabel } from "./ConceptDetailReadSections";
import { WikiDraftConsentModal } from "./WikiDraftConsentModal";

type WikiDraftState = WikiDraftResponse;
type DetailWikiDraft = NonNullable<ConceptDetailResponse["wiki_draft"]>;

export interface WikiDraftSectionProps {
  conceptId: string;
  conceptName: string;
  /** 概念页当前磁盘指纹：与草稿基准不一致时提示重新起草（应用会被服务端拒绝）。 */
  fileSha256: string;
  freeBodyMarkdown: string;
  isCertified: boolean;
  /** 详情查询带回的历史未应用草稿（刷新后仍可见）。 */
  initialDraft?: DetailWikiDraft;
  /** 应用草稿遇到 409（概念页已被外部修改）时交由父级弹出冲突弹层。 */
  onConflict?: () => void;
  /**
   * v1.4（ADR-075）：页面态并入「说明与思考」文档流节——只读正文 + 节头起草工具栏
   * + 空正文内联引导条；抽屉态（缺省 false）保持纯「AI 起草综述」节。草稿 CAS 写通道零改动。
   */
  showFreeBody?: boolean;
  /** 空正文引导条文案的来源证据处数（页面态传入实数，绝不夸大）。 */
  evidenceCount?: number;
}

/** 浏览器原生 SHA-256（异步）；测试环境无 crypto.subtle 时抛错，由调用方提示用户。 */
async function sha256Hex(text: string): Promise<string> {
  if (!globalThis.crypto?.subtle) {
    throw new Error("当前环境无法计算微调指纹，请直接应用原文草稿");
  }
  const digest = await globalThis.crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  const hex = Array.from(new Uint8Array(digest))
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("");
  return `sha256:${hex}`;
}

/**
 * 已确认概念页的「AI 起草综述」区（M9 契约 07 §2.2，VAL-08 双指纹 CAS / ADR-058）：
 * - 单一可编辑预览区（消除预览与编辑上下重复两份正文）；
 * - 提交前按 `.trim()` 后文本计算 `draft_sha256`，避免首尾空白误触 409；
 * - 已有手写自由正文时自动选中并锁定「追加到末尾」，防止覆盖手写内容。
 */
export function WikiDraftSection({
  conceptId,
  conceptName,
  fileSha256,
  freeBodyMarkdown,
  isCertified,
  initialDraft,
  onConflict,
  showFreeBody,
  evidenceCount,
}: WikiDraftSectionProps) {
  const queryClient = useQueryClient();
  const { token } = theme.useToken();
  const hasFreeBody =
    freeBodyMarkdown
      .split(/\r?\n/)
      .filter((line) => !/^\s*##\s+说明与思考\s*$/.test(line))
      .join("\n")
      .trim().length > 0;

  const [draft, setDraft] = useState<WikiDraftState | null>(
    initialDraft
      ? {
          draft_id: initialDraft.draft_id,
          draft_markdown: initialDraft.draft_markdown,
          draft_sha256: initialDraft.draft_sha256,
          base_file_sha256: initialDraft.base_file_sha256,
          suggested_mode: initialDraft.suggested_mode,
        }
      : null,
  );
  const [editorValue, setEditorValue] = useState(initialDraft?.draft_markdown ?? "");
  const [mode, setMode] = useState<"fill" | "append">(
    initialDraft?.suggested_mode ?? (hasFreeBody ? "append" : "fill"),
  );
  // v1.3（AC-R13-06）：范围外概念起草命中 403 AI_CONSENT_REQUIRED 时就地弹单次确认窗
  const [consentRequired, setConsentRequired] = useState(false);

  const dirty = draft !== null && editorValue !== draft.draft_markdown;
  useDirtySessionRegistration(
    `wiki-draft-${conceptId}`,
    dirty,
    `概念「${conceptName}」的未保存草稿微调`,
  );

  const draftMutation = useMutation({
    mutationFn: (opts?: { oneTimeConsent?: boolean }) =>
      apiClient.draftWiki({
        concept_id: conceptId,
        ...(opts?.oneTimeConsent ? { one_time_consent: true } : {}),
      }),
    onSuccess: async (res) => {
      setConsentRequired(false);
      setDraft(res);
      setEditorValue(res.draft_markdown);
      setMode(res.suggested_mode);
      await queryClient.invalidateQueries({ queryKey: queryKeys.conceptDetail(conceptId) });
    },
    onError: (err) => {
      if (
        err instanceof ApiClientError &&
        err.status === 403 &&
        err.code === "AI_CONSENT_REQUIRED"
      ) {
        setConsentRequired(true);
        return;
      }
      if (isModelNotConfiguredError(err)) {
        notifyModelNotConfigured("wiki");
        return;
      }
      toast.error(err instanceof ApiClientError ? err.message : "起草失败，请重试。");
    },
  });

  const triggerDraft = (opts?: { oneTimeConsent?: boolean }) => {
    if (isCachedSlotDisabled(queryClient, "wiki")) {
      notifyModelNotConfigured("wiki");
      return;
    }
    draftMutation.mutate(opts);
  };

  const applyMutation = useMutation({
    mutationFn: async () => {
      if (!draft) throw new Error("当前没有可应用的草稿");
      const trimmedFinal = editorValue.trim();
      const edited = trimmedFinal !== draft.draft_markdown.trim() ? trimmedFinal : undefined;
      // P0-7：与服务端 command-wiki 保持同一 `.trim()` 口径算指纹，避免首尾空格/换行误报 409
      const draftSha256 = edited !== undefined ? await sha256Hex(edited) : draft.draft_sha256;
      return apiClient.applyWikiDraft(conceptId, {
        draft_id: draft.draft_id,
        draft_sha256: draftSha256,
        base_file_sha256: draft.base_file_sha256,
        mode,
        ...(edited !== undefined ? { edited_markdown: edited } : {}),
      });
    },
    onSuccess: async (res) => {
      if (isProposalQueuedResponse(res)) {
        toast.info("已提交应用综述申请，等待域维护者审批");
        await queryClient.invalidateQueries();
        return;
      }
      toast.success("综述已应用");
      clearDirtySession(`wiki-draft-${conceptId}`);
      setDraft(null);
      setEditorValue("");
      await queryClient.invalidateQueries();
    },
    onError: (err) => {
      if (
        err instanceof ApiClientError &&
        err.status === 409 &&
        err.code !== "ACTIVE_LIBRARY_CHANGED"
      ) {
        toast.error(err.message);
        onConflict?.();
        return;
      }
      toast.error(err instanceof Error ? err.message : "应用失败，请重试。");
    },
  });

  const discardMutation = useMutation({
    mutationFn: () => apiClient.discardWikiDraft(conceptId),
    onSuccess: async () => {
      toast.success("已放弃当前草稿");
      clearDirtySession(`wiki-draft-${conceptId}`);
      setDraft(null);
      setEditorValue("");
      await queryClient.invalidateQueries({ queryKey: queryKeys.conceptDetail(conceptId) });
    },
    onError: (err) => {
      toast.error(err instanceof ApiClientError ? err.message : "放弃草稿失败，请重试。");
    },
  });

  if (!isCertified) return null;

  const draftStale = draft !== null && fileSha256 !== draft.base_file_sha256;
  const showBody = showFreeBody === true;
  const hasBodyMarkdown = freeBodyMarkdown.trim().length > 0;
  // btn-draft-wiki 全节单实例：正文非空时由节头工具栏承担，正文空白时由内联引导条承担
  const headerDraftButton = !showBody || draft !== null || hasBodyMarkdown;

  return (
    <div data-testid="wiki-draft-section" data-has-free-body={hasFreeBody ? "true" : "false"}>
      <WikiDraftConsentModal
        open={consentRequired}
        conceptName={conceptName}
        confirming={draftMutation.isPending}
        onConsentOnce={() => triggerDraft({ oneTimeConsent: true })}
        onCancel={() => setConsentRequired(false)}
      />
      <section className="space-y-2.5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <DetailSectionLabel label={showBody ? "说明与思考" : "AI 起草综述"} />
          {headerDraftButton ? (
            <Button
              size="small"
              onClick={() => triggerDraft()}
              loading={draftMutation.isPending}
              data-testid="btn-draft-wiki"
            >
              {draftMutation.isPending ? "起草中…" : draft === null ? "生成综述草稿" : "重新起草"}
            </Button>
          ) : null}
        </div>

        {showBody ? (
          hasBodyMarkdown ? (
            <pre
              className="m-0 whitespace-pre-wrap break-words"
              style={{ color: token.colorText }}
              data-testid="free-body-readonly"
            >
              {freeBodyMarkdown}
            </pre>
          ) : draft === null ? (
            <Button
              size="small"
              icon={<Sparkles aria-hidden="true" />}
              onClick={() => triggerDraft()}
              loading={draftMutation.isPending}
              data-testid="btn-draft-wiki"
            >
              {evidenceCount !== undefined && evidenceCount > 0
                ? `基于 ${evidenceCount} 处来源证据生成综述草稿`
                : "基于要点生成综述草稿"}
            </Button>
          ) : null
        ) : draft === null ? (
          <Typography.Text type="secondary">
            基于要点与出处生成草稿，应用前不改本地文件。
          </Typography.Text>
        ) : null}

        {draft !== null ? (
          <div className="space-y-3">
            {draftStale ? (
              <div>
                <Tag color="warning" data-testid="wiki-draft-stale-tag">
                  概念页已更新，请重新起草
                </Tag>
              </div>
            ) : null}

            <div className="space-y-1" data-testid="wiki-draft-preview">
              <Typography.Text type="secondary" className="block">
                综述草稿
              </Typography.Text>
              <Input.TextArea
                value={editorValue}
                onChange={(e) => setEditorValue(e.target.value)}
                autoSize={{ minRows: 4, maxRows: 14 }}
                aria-label="综述草稿微调"
                data-testid="wiki-draft-editor"
              />
            </div>

            <div className="flex flex-wrap items-center gap-3">
              <Radio.Group
                value={mode}
                onChange={(e) => setMode(e.target.value as "fill" | "append")}
                data-testid="wiki-mode-radio-group"
              >
                <Tooltip
                  title={hasFreeBody ? "已有手写自由正文，为防覆盖请使用追加模式" : undefined}
                >
                  <Radio value="fill" disabled={hasFreeBody} data-testid="wiki-mode-radio-fill">
                    填充正文
                  </Radio>
                </Tooltip>
                <Radio value="append" data-testid="wiki-mode-radio-append">
                  追加到末尾
                </Radio>
              </Radio.Group>

              <div className="ml-auto flex items-center gap-2">
                <Popconfirm
                  title="放弃当前草稿？"
                  okText="放弃草稿"
                  okButtonProps={{ danger: true }}
                  cancelText="取消"
                  onConfirm={() => discardMutation.mutate()}
                >
                  <Button
                    size="small"
                    loading={discardMutation.isPending}
                    disabled={applyMutation.isPending}
                    data-testid="btn-discard-wiki"
                  >
                    放弃草稿
                  </Button>
                </Popconfirm>
                <Button
                  type="primary"
                  size="small"
                  loading={applyMutation.isPending}
                  disabled={discardMutation.isPending || editorValue.trim().length === 0}
                  onClick={() => applyMutation.mutate()}
                  data-testid="btn-apply-wiki"
                >
                  {/* 模式已由左侧 Radio 表达，按钮不再复述所选模式文案 */}
                  应用
                </Button>
              </div>
            </div>
          </div>
        ) : null}
      </section>
    </div>
  );
}
