import { ApiClientError, apiClient } from "@/lib/api-client";
import { queryKeys } from "@/lib/query-keys";
import { toast } from "@/lib/toast";
import { clearDirtySession, useDirtySessionRegistration } from "@/lib/unsaved-guard";
import type { ConceptDetailResponse, WikiDraftResponse } from "@cheeses/shared";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Button, Card, Input, Popconfirm, Radio, Tag, Tooltip, Typography } from "antd";
import { useState } from "react";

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
}

/** 浏览器原生 SHA-256（异步）；测试环境无 crypto.subtle 时抛错，由调用方提示用户。 */
async function sha256Hex(text: string): Promise<string> {
  if (!globalThis.crypto?.subtle) {
    throw new Error("当前环境无法计算微调指纹，请直接应用原文草稿");
  }
  const digest = await globalThis.crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return Array.from(new Uint8Array(digest))
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("");
}

/**
 * 已确认概念页的「AI 起草综述」区（M9 契约 07 §2.2，VAL-08 双指纹 CAS / ADR-058）：
 * - 单一可编辑预览区（消除预览与编辑上下重复两份正文）；
 * - 提交前按 `.trim()` 后文本计算 `draft_sha256`，避免首尾空白误触 409；
 * - 已有手写自由正文时自动选中并锁定「追加到现有正文末尾」，防止覆盖手写内容。
 */
export function WikiDraftSection({
  conceptId,
  conceptName,
  fileSha256,
  freeBodyMarkdown,
  isCertified,
  initialDraft,
  onConflict,
}: WikiDraftSectionProps) {
  const queryClient = useQueryClient();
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

  const dirty = draft !== null && editorValue !== draft.draft_markdown;
  useDirtySessionRegistration(
    `wiki-draft-${conceptId}`,
    dirty,
    `概念「${conceptName}」的未保存草稿微调`,
  );

  const draftMutation = useMutation({
    mutationFn: () => apiClient.draftWiki({ concept_id: conceptId }),
    onSuccess: async (res) => {
      setDraft(res);
      setEditorValue(res.draft_markdown);
      setMode(res.suggested_mode);
      await queryClient.invalidateQueries({ queryKey: queryKeys.conceptDetail(conceptId) });
    },
    onError: (err) => {
      toast.error(err instanceof ApiClientError ? err.message : "起草失败，请重试。");
    },
  });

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
    onSuccess: async () => {
      toast.success("综述已应用");
      clearDirtySession(`wiki-draft-${conceptId}`);
      setDraft(null);
      setEditorValue("");
      await queryClient.invalidateQueries();
    },
    onError: (err) => {
      if (err instanceof ApiClientError && err.status === 409) {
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

  return (
    <div data-testid="wiki-draft-section" data-has-free-body={hasFreeBody ? "true" : "false"}>
      <Card
        size="small"
        title="AI 起草综述"
        extra={
          <Button
            size="small"
            onClick={() => draftMutation.mutate()}
            loading={draftMutation.isPending}
            data-testid="btn-draft-wiki"
          >
            {draftMutation.isPending ? "起草中…" : draft === null ? "生成综述草稿" : "重新起草"}
          </Button>
        }
      >
        {draft === null ? (
          <Typography.Text type="secondary">
            基于要点与出处生成综述草稿，落盘前不会修改本地文件。
          </Typography.Text>
        ) : (
          <div className="space-y-3">
            {draftStale ? (
              <div>
                <Tag color="warning" data-testid="wiki-draft-stale-tag">
                  概念页已有更新，应用前请重新起草
                </Tag>
              </div>
            ) : null}

            <div className="space-y-1" data-testid="wiki-draft-preview">
              <Typography.Text type="secondary" className="block">
                综述草稿（可直接微调后再应用至下方自由正文区）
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
                  追加到现有正文末尾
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
                  {mode === "fill" ? "填充正文" : "追加到现有正文末尾"}
                </Button>
              </div>
            </div>
          </div>
        )}
      </Card>
    </div>
  );
}
