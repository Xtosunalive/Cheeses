import { ApiClientError, apiClient } from "@/lib/api-client";
import { useOptionalAuth } from "@/lib/auth-context";
import { queryKeys } from "@/lib/query-keys";
import { toast } from "@/lib/toast";
import type { EvidenceOrganizeStatus } from "@cheeses/shared";
import { useMutation, useQuery } from "@tanstack/react-query";
import { Alert, Button, Typography } from "antd";

/**
 * v3.7 W5 零组原因判别与真空态（自 OriginalComparison 拆出守文件行数红线）：
 * - 真空态（UI-R21-03 / AC-R22-04）：零条与不可见同文案「暂无可对照的原文」，零元数据外泄；
 * - 零组原因判别（UI-R9-01 / AC-R9-16）：仅按当前对象、当前读者与本人已可见配置区分
 *   「自动整理未开启 / 尚未配置模型 / 需重新允许 / 范围未允许 / 整理失败 / 确无匹配」——只有本人
 *   （Owner / local-only）读自动整理状态与整理失败标记；其他读者不读配置零提示（不外泄本人配置，
 *   隐藏资料不改变提示）。失败时提供就近重试（单次明确补跑，不开启持续许可）。
 */

/** 真空态：零条与不可见、404/403 同文案（与无权表现一致）。 */
export function ComparisonEmptyText() {
  return (
    <Typography.Text type="secondary" className="block" data-testid="comparison-empty">
      暂无可对照的原文
    </Typography.Text>
  );
}

/**
 * 零组原因映射（纯函数，仅本模块消费故不导出）：输入本人已可见的自动整理状态与当前
 * 文档路径，输出提示文案；null = 确无匹配（呈现纯真空态）。路径前缀口径与服务端
 * docInConsentScope 一致；云端单篇白名单客户端不可判定时不给误导提示（按确无匹配呈现）。
 */
function comparisonEmptyHint(status: EvidenceOrganizeStatus, relativePath: string): string | null {
  if (!status.enabled) return "自动整理未开启";
  if (!status.valid) {
    return status.status_reason.includes("模型") ? "尚未配置模型" : "自动整理需重新允许";
  }
  const prefixes =
    status.destination === "local_loopback" ? status.local_dir_prefixes : status.cloud_dir_prefixes;
  const docIdAllowlist = status.destination === "cloud_api" && status.cloud_doc_ids_count > 0;
  if (
    prefixes.length > 0 &&
    !prefixes.some((prefix) => {
      const clean = prefix.replace(/\/+$/, "");
      return clean !== "" && (relativePath === clean || relativePath.startsWith(`${clean}/`));
    }) &&
    !docIdAllowlist
  ) {
    return "当前目录未允许自动整理";
  }
  return null;
}

/** 当前读者是否本人（Owner / local-only；无认证上下文视为本机本人，与既有组件同口径）。 */
function isSelfReader(auth: ReturnType<typeof useOptionalAuth>): boolean {
  if (auth == null) return true;
  const status = auth.status;
  if (status?.auth_mode === "disabled_local_only") return true;
  return status?.account?.system_role === "owner";
}

/** 零组呈现：本人按配置与整理失败标记判别原因；其他读者纯真空态（零配置与作业查询）。 */
export function ComparisonEmptyState(props: {
  readonly path: string;
  readonly organizeFailed?: boolean;
  readonly onRetrySuccess?: () => void;
}) {
  const auth = useOptionalAuth();
  const self = isSelfReader(auth);
  const statusQuery = useQuery({
    queryKey: queryKeys.evidenceOrganizeStatus,
    queryFn: apiClient.getEvidenceOrganizeStatus,
    enabled: self,
    staleTime: 15_000,
  });
  const status = self ? statusQuery.data?.status : undefined;
  const retryMutation = useMutation({
    mutationFn: () => {
      const destination = status?.destination;
      if (!destination) {
        return Promise.reject(new Error("当前未配置自动整理去向，无法重试。"));
      }
      return apiClient.runOnceEvidenceOrganize({
        destination,
        local_dir_prefixes: destination === "local_loopback" ? [...status.local_dir_prefixes] : [],
      });
    },
    onSuccess: (res) => {
      toast.success(
        res.queued > 0
          ? `已排队 ${res.queued} 份（去重 ${res.deduplicated}）`
          : res.reason || "已提交重试",
      );
      props.onRetrySuccess?.();
    },
    onError: (err) => {
      toast.error(err instanceof ApiClientError ? err.message : "重试失败，请稍后再试。");
    },
  });
  const hint = status ? comparisonEmptyHint(status, props.path) : null;
  if (hint) {
    return (
      <Typography.Text type="secondary" className="block" data-testid="comparison-empty-hint">
        {hint}
      </Typography.Text>
    );
  }
  if (self && props.organizeFailed) {
    const canRetry = Boolean(status?.enabled && status.valid && status.destination);
    return (
      <Alert
        type="warning"
        title="整理失败"
        action={
          <Button
            size="small"
            loading={retryMutation.isPending}
            disabled={!canRetry}
            onClick={() => retryMutation.mutate()}
            data-testid="comparison-organize-retry"
          >
            重试
          </Button>
        }
        data-testid="comparison-organize-failed"
      />
    );
  }
  return <ComparisonEmptyText />;
}
