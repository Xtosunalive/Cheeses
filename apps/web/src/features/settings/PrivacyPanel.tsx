import { QueryErrorState } from "@/components/shell/QueryErrorState";
import { apiClient } from "@/lib/api-client";
import { queryKeys } from "@/lib/query-keys";
import { toast } from "@/lib/toast";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Card, Radio, Space, Spin, Switch, Typography } from "antd";
import { OrgPiiReadonlyCard } from "./OrgPiiReadonlyCard";
import { PiiAllowlistCard } from "./PiiAllowlistCard";
import { PiiItemsCard } from "./PiiItemsCard";
import { patchSecurityAndRefresh } from "./pii-security-cache";

/**
 * 设置 → 隐私保护（ADR-056；ADR-064 一卡一类拆 3 卡，不再折叠）：
 * - 保护开关与处理方式：主开关（开启时扫描自动附加只读 PII 标记并保护云端出域；
 *   关闭跳过后续检测，已有标记保留）+ 云端发送方式单选（自动隐藏后还原 / 含隐私则跳过）；
 * - 保护内容清单（PiiItemsCard）：4 项内置勾选 + 自定义个人信息项 CRUD；
 * - 例外放行白名单（PiiAllowlistCard）：误报放行条目。
 */

const SECURITY_STALE_TIME_MS = 30_000;

export function PrivacyPanel() {
  const queryClient = useQueryClient();

  const securityQuery = useQuery({
    queryKey: queryKeys.securitySettings,
    queryFn: apiClient.getSecuritySettings,
    staleTime: SECURITY_STALE_TIME_MS,
  });
  const aiStatusQuery = useQuery({
    queryKey: queryKeys.aiStatus,
    queryFn: apiClient.getAiStatus,
    staleTime: SECURITY_STALE_TIME_MS,
  });

  const piiMutation = useMutation({
    mutationFn: (payload: Parameters<typeof apiClient.updatePiiSettings>[0]) =>
      apiClient.updatePiiSettings(payload),
    onSuccess: (res) => patchSecurityAndRefresh(queryClient, res),
    onError: (err) => {
      toast.error(err instanceof Error ? err.message : "保存失败，请重试。");
    },
  });

  if (securityQuery.isLoading) {
    return (
      <div className="flex justify-center py-12">
        <Spin />
      </div>
    );
  }

  if (securityQuery.isError) {
    return (
      <Card size="small">
        <QueryErrorState
          error={securityQuery.error}
          onRetry={() => void securityQuery.refetch()}
          compact
        />
      </Card>
    );
  }

  const security = securityQuery.data;
  if (!security) return null;
  const pii = security.pii;
  // 多槽位出网并集：任一已配置槽位出网为云端（或尚未配置任何模型）时展示云端处理方式
  const chatEgress = aiStatusQuery.data?.chat_egress;
  const embeddingEgress = aiStatusQuery.data?.embedding_egress;
  const isLocalOnly =
    (chatEgress === "local_loopback" || !chatEgress) &&
    (embeddingEgress === "local_loopback" || !embeddingEgress) &&
    Boolean(chatEgress || embeddingEgress);

  return (
    <div className="flex flex-col gap-4" data-testid="settings-privacy-panel">
      <Card
        size="small"
        title="保护开关与处理方式"
        extra={
          <Switch
            checked={pii.enabled_for_cloud}
            aria-label="个人信息保护总开关"
            onChange={(next) => piiMutation.mutate({ enabled_for_cloud: next })}
            data-testid="pii-master-switch"
          />
        }
        data-testid="pii-master-card"
      >
        {isLocalOnly ? (
          <Typography.Text type="secondary" data-testid="pii-loopback-hint">
            本地扫描自动标记敏感信息
          </Typography.Text>
        ) : (
          <div className="space-y-1.5">
            <Typography.Text strong>云端发送处理方式</Typography.Text>
            <div>
              <Radio.Group
                value={pii.mode}
                disabled={!pii.enabled_for_cloud}
                onChange={(event) => piiMutation.mutate({ mode: event.target.value })}
                aria-label="云端发送处理方式"
                data-testid="pii-mode-radio-group"
              >
                <Space orientation="vertical" size={4}>
                  <Radio value="redact_and_restore" data-testid="pii-mode-radio-redact">
                    自动隐藏后还原（云端发占位符，返回后在内存还原）
                  </Radio>
                  <Radio value="skip_document" data-testid="pii-mode-radio-skip">
                    含隐私则跳过（不发送至云端）
                  </Radio>
                </Space>
              </Radio.Group>
            </div>
          </div>
        )}
      </Card>

      <PiiItemsCard pii={pii} />
      <OrgPiiReadonlyCard pii={pii} />
      <PiiAllowlistCard pii={pii} />
    </div>
  );
}
