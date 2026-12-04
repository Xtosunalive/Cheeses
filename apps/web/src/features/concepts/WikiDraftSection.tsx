import { ApiClientError, apiClient } from "@/lib/api-client";
import { queryKeys } from "@/lib/query-keys";
import { toast } from "@/lib/toast";
import { clearDirtySession, useDirtySessionRegistration } from "@/lib/unsaved-guard";
import type { ConceptDetailResponse, WikiDraftResponse } from "@cheeses/shared";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Button, Card, Input, Popconfirm, Radio, Tag, Typography, theme } from "antd";
import { useState } from "react";
import { useDetailTileStyle } from "./evidence-line";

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
 * 已确认概念页的「AI 起草综述」区（M9 契约 07 §2.2，VAL-08 双指纹 CAS）：
 * 起草仅生成只读预览草稿（落盘前磁盘零修改）；支持微调（按最终文本重算指纹提交）、
 * 填充 / 追加两种应用模式与放弃草稿。组件由父级以 key={conceptId} 保证跨概念重建，
 * 内部全部状态初始化自 props / 响应，绝不跨概念缓存。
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
  const { token } = theme.useToken();
  const queryClient = useQueryClient();
  const tileStyle = useDetailTileStyle();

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
  const [mode, setMode] = useState<"fill" | "append">(initialDraft?.suggested_mode ?? "fill");

  const dirty = draft !== null && editorValue !== draft.draft_markdown;
  // AC-R7-07：微调未应用/未放弃前注册全局脏会话（全出口拦截确认防丢稿）。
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
      // 草稿已在服务端持久化，仅同步本概念详情缓存（历史草稿刷新后仍可见）
      await queryClient.invalidateQueries({ queryKey: queryKeys.conceptDetail(conceptId) });
    },
    onError: (err) => {
      toast.error(err instanceof ApiClientError ? err.message : "起草失败，请重试。");
    },
  });

  const applyMutation = useMutation({
    mutationFn: async () => {
      if (!draft) throw new Error("当前没有可应用的草稿");
      const edited = editorValue !== draft.draft_markdown ? editorValue : undefined;
      // 服务端契约：提交指纹必须等于最终应用文本的指纹（微调时前端异步重算）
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
    <div
      data-testid="wiki-draft-section"
      data-has-free-body={freeBodyMarkdown.trim() ? "true" : "false"}
    >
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
            {draftMutation.isPending ? "起草中…" : "AI 起草综述"}
          </Button>
        }
      >
        {draft === null ? (
          <Typography.Text type="secondary">草稿仅预览，落盘前磁盘零修改</Typography.Text>
        ) : (
          <div className="space-y-3">
            {draftStale ? (
              <div>
                <Tag color="warning" data-testid="wiki-draft-stale-tag">
                  概念页已有更新，应用前请重新起草
                </Tag>
              </div>
            ) : null}

            <div>
              <Typography.Text type="secondary" className="mb-1! block">
                草稿预览
              </Typography.Text>
              <div data-testid="wiki-draft-preview">
                <pre
                  className="m-0 whitespace-pre-wrap break-words p-3.5 font-sans"
                  style={{ ...tileStyle, color: token.colorTextSecondary }}
                >
                  {draft.draft_markdown}
                </pre>
              </div>
            </div>

            <div className="space-y-1">
              <Typography.Text type="secondary">微调草稿（可直接修改后再应用）</Typography.Text>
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
                <Radio value="fill" data-testid="wiki-mode-radio-fill">
                  填充正文
                </Radio>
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
                  disabled={discardMutation.isPending}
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
