import { ZoneDocTreePicker } from "@/components/shell/ZoneDocTreePicker";
import { ApiClientError, apiClient } from "@/lib/api-client";
import { queryKeys } from "@/lib/query-keys";
import { toast } from "@/lib/toast";
import type {
  DocumentTreeNode,
  EvidenceOrganizeDestination,
  EvidenceOrganizeStatus,
} from "@cheeses/shared";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Alert, Button, Switch, Tooltip, Typography, theme } from "antd";
import { Save } from "lucide-react";
import { useMemo, useState } from "react";

/**
 * v3.7 W5 自动整理新笔记真实接线（UI-R13-01 / AC-R13-07 / ADR-122；签收样稿去演示化）：
 * - 先显示本库、已保存范围与去向（本机或云端服务及模型），默认关、升级同样关；
 * - 本机去向复用目录选择控件单独选本库目录（绝不写入云端范围）；**云端范围直接读
 *   「允许范围」的 ai_processing 已保存快照**（不依赖从未开启过的许可推导空范围）；
 * - 开关反映**服务端已存状态**；本机范围草稿未保存时开关暂不可动并以文字说明须先
 *   「保存并允许」——保存动作即明确同意（绝不暗中启用自动发送），扩大范围/切换去向/
 *   撤权重开均须重新允许；保存失败提示重试、丢弃草稿并回显服务端已保存值；
 * - 单次明确补跑只整理存量一次，不建持续许可、不改变开关：入口只要求已保存的合法
 *   范围（关闭持续许可时同样可用，完成后保持关闭），回执显示排队实数。
 */

const DESTINATION_LABELS: Record<EvidenceOrganizeDestination, string> = {
  local_loopback: "本机模型",
  cloud_api: "云端模型",
};

interface EvidenceOrganizeCardProps {
  /** 当前发现模型实际去向（未配置模型时面板整体已被上游拦截，不会渲染本卡）。 */
  readonly destination: EvidenceOrganizeDestination;
  /** 本机去向的目录树（documentsTree）；云端去向不渲染选择器。 */
  readonly directoryTree: readonly DocumentTreeNode[];
  /** 当前库显示名（先显示本库）。 */
  readonly libraryName: string;
}

export function EvidenceOrganizeCard({
  destination,
  directoryTree,
  libraryName,
}: EvidenceOrganizeCardProps) {
  const { token } = theme.useToken();
  const queryClient = useQueryClient();
  const statusQuery = useQuery({
    queryKey: queryKeys.evidenceOrganizeStatus,
    queryFn: apiClient.getEvidenceOrganizeStatus,
  });
  // 云端允许范围直接读「允许范围」已保存快照（不从未开启的许可推导）。
  const policyQuery = useQuery({
    queryKey: queryKeys.accessPolicy,
    queryFn: apiClient.getAccessPolicy,
    enabled: destination === "cloud_api",
  });
  const status: EvidenceOrganizeStatus | null = statusQuery.data?.status ?? null;
  const isLocal = destination === "local_loopback";
  // 本机目录草稿（null = 与服务端已保存一致）；云端范围即允许范围快照（只读展示）。
  const [localDraft, setLocalDraft] = useState<readonly string[] | null>(null);

  // 已存范围规范化（去尾斜杠）后再回显与比对：服务端可能存有手写尾斜杠条目，
  // 初始/保存成功/失败三种状态都必须按实际已存范围勾选显示（UI-R13-01）。
  const savedLocalPrefixes = useMemo(
    () => (status?.local_dir_prefixes ?? []).map((prefix) => prefix.replace(/\/+$/, "")),
    [status?.local_dir_prefixes],
  );
  const effectiveLocal = localDraft ?? savedLocalPrefixes;
  const scopeDirty = localDraft != null && serialize(localDraft) !== serialize(savedLocalPrefixes);
  const cloudPrefixes = policyQuery.data?.access_policy.ai_processing.allowed_dir_prefixes ?? [];
  const cloudDocCount = policyQuery.data?.access_policy.ai_processing.allowed_doc_ids.length ?? 0;
  const scopeEmpty = isLocal
    ? effectiveLocal.length === 0
    : cloudPrefixes.length === 0 && cloudDocCount === 0;
  const enabled = status?.enabled === true;
  // 开关反映服务端已存状态；范围草稿未保存（或范围空且未开启）时暂不可动，以文字引导。
  const switchDisabled =
    scopeDirty ||
    (!enabled && scopeEmpty) ||
    statusQuery.isPending ||
    (!isLocal && policyQuery.isLoading);

  const invalidate = () =>
    queryClient.invalidateQueries({ queryKey: queryKeys.evidenceOrganizeStatus });

  const enableMutation = useMutation({
    mutationFn: () =>
      apiClient.enableEvidenceOrganize({
        destination,
        local_dir_prefixes: isLocal ? [...effectiveLocal] : [],
      }),
    onSuccess: (res) => {
      setLocalDraft(null);
      queryClient.setQueryData(queryKeys.evidenceOrganizeStatus, res);
      toast.success("已保存并允许自动整理");
    },
    onError: (err) => {
      toast.error(err instanceof ApiClientError ? err.message : "保存失败，请重试。");
      // 保存失败即回显服务端已保存值（UI-R13-01）：丢弃未保存草稿并重取状态，
      // 界面绝不保留「看似已保存」的假范围。
      setLocalDraft(null);
      void invalidate();
    },
  });

  const disableMutation = useMutation({
    mutationFn: () => apiClient.disableEvidenceOrganize(),
    onSuccess: (res) => {
      setLocalDraft(null);
      queryClient.setQueryData(queryKeys.evidenceOrganizeStatus, res);
      toast.success("已关闭，后续自动整理已停止");
    },
    onError: (err) => {
      toast.error(err instanceof ApiClientError ? err.message : "保存失败，请重试。");
      setLocalDraft(null);
      void invalidate();
    },
  });

  const runOnceMutation = useMutation({
    mutationFn: () =>
      apiClient.runOnceEvidenceOrganize({
        destination,
        local_dir_prefixes: isLocal ? [...effectiveLocal] : [],
      }),
    onSuccess: (res) => {
      toast.success(
        res.queued > 0
          ? `已排队 ${res.queued} 份（去重 ${res.deduplicated}）`
          : res.reason || "没有需要补跑的存量",
      );
    },
    onError: (err) => {
      toast.error(err instanceof ApiClientError ? err.message : "补跑失败，请重试。");
    },
  });

  const statusHint = enabled
    ? scopeDirty
      ? "范围已修改，保存并允许后生效。"
      : status?.valid
        ? "从下次扫描起整理新增和改动的笔记；范围内的旧笔记可用「AI 发现」补跑。"
        : (status?.status_reason ?? "")
    : "从下次扫描起整理新增和改动的笔记。范围内的旧笔记可供对照，也可用「AI 发现」补跑。";

  return (
    <div className="flex flex-col gap-3" data-testid="evidence-organize-card">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <Typography.Text strong>当前库：{libraryName}</Typography.Text>
        <Typography.Text type="secondary" className="micro">
          去向：{DESTINATION_LABELS[destination]}
        </Typography.Text>
      </div>
      {isLocal ? (
        <LocalScopeEditor
          directoryTree={directoryTree}
          effectiveLocal={effectiveLocal}
          scopeDirty={scopeDirty}
          pending={enableMutation.isPending}
          onDraftChange={setLocalDraft}
          onSaveAllow={() => enableMutation.mutate()}
        />
      ) : (
        <Typography.Text type="secondary" className="micro">
          云端范围：
          {cloudScopeText(cloudPrefixes, cloudDocCount) || "暂无（先在「允许范围」加入目录）"}
        </Typography.Text>
      )}
      <div className="flex items-start justify-between gap-4">
        <div className="space-y-1">
          <Typography.Text strong className="block">
            自动整理新笔记
          </Typography.Text>
          <Typography.Text className="block" type="secondary">
            {statusHint}
          </Typography.Text>
          <output className="block micro" style={{ color: token.colorTextTertiary }}>
            {!enabled && scopeEmpty ? "请先选择并保存范围。" : ""}
            {!enabled && status?.status_reason && status.generation != null && !scopeEmpty
              ? status.status_reason
              : ""}
          </output>
          {statusQuery.isError ? (
            <Alert
              type="error"
              title="读取自动整理状态失败"
              action={
                <Button
                  size="small"
                  onClick={() => void invalidate()}
                  data-testid="evidence-organize-retry"
                >
                  重试
                </Button>
              }
            />
          ) : null}
        </div>
        <Switch
          aria-label="自动整理新笔记"
          checked={enabled}
          disabled={switchDisabled}
          loading={enableMutation.isPending || disableMutation.isPending}
          onChange={(next) => {
            if (next) enableMutation.mutate();
            else disableMutation.mutate();
          }}
          data-testid="evidence-organize-switch"
        />
      </div>
      {/* 单次补跑入口只要求已保存的合法范围（UI-R9-02：明确单次操作不建持续许可，
          无须开启持续许可；持续许可关闭时同样可用，完成后保持关闭）。 */}
      {!scopeDirty && !scopeEmpty && statusQuery.isSuccess ? (
        <div>
          <Button
            size="small"
            loading={runOnceMutation.isPending}
            onClick={() => runOnceMutation.mutate()}
            data-testid="evidence-organize-run-once"
          >
            补跑存量
          </Button>
        </div>
      ) : null}
    </div>
  );
}

/** 本机范围编辑子区（保存并允许自动整理＝明确同意；绝不暗中启用自动发送）。 */
function LocalScopeEditor(props: {
  readonly directoryTree: readonly DocumentTreeNode[];
  readonly effectiveLocal: readonly string[];
  readonly scopeDirty: boolean;
  readonly pending: boolean;
  readonly onDraftChange: (next: readonly string[]) => void;
  readonly onSaveAllow: () => void;
}) {
  return (
    <div className="flex flex-col gap-2">
      <div className="flex items-center justify-between">
        <Typography.Text>本机目录</Typography.Text>
        <Tooltip title="保存所选目录，并明确允许按此范围自动整理" trigger={["hover", "focus"]}>
          <Button
            size="small"
            aria-label="保存并允许自动整理"
            icon={<Save />}
            disabled={!props.scopeDirty}
            loading={props.pending}
            onClick={props.onSaveAllow}
            data-testid="evidence-organize-save-scope"
          />
        </Tooltip>
      </div>
      <ZoneDocTreePicker
        tree={props.directoryTree}
        linkedDocIds={[]}
        linkedDirPrefixes={[...props.effectiveLocal]}
        onChange={(next) => props.onDraftChange(next.linkedDirPrefixes)}
      />
      <Button
        size="small"
        type="primary"
        disabled={!props.scopeDirty}
        loading={props.pending}
        onClick={props.onSaveAllow}
        data-testid="evidence-organize-save-allow"
      >
        保存并允许自动整理
      </Button>
    </div>
  );
}

function serialize(prefixes: readonly string[]): string {
  return [...prefixes].sort().join("|");
}

function cloudScopeText(prefixes: readonly string[], docCount: number): string {
  const parts = [...prefixes];
  if (docCount > 0) parts.push(`单篇 ×${docCount}`);
  return parts.join("、");
}
