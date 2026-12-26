import { QueryErrorState } from "@/components/shell/QueryErrorState";
import { apiClient } from "@/lib/api-client";
import { queryKeys } from "@/lib/query-keys";
import { useQuery } from "@tanstack/react-query";
import { Card, Spin } from "antd";
import { McpAuditLogsCard } from "./McpAuditLogsCard";
import { McpPassageExposureCard } from "./McpPassageExposureCard";
import { McpPreviewQueryCard } from "./McpPreviewQueryCard";
import { McpQuickConnectCard } from "./McpQuickConnectCard";
import { McpScopeCard } from "./McpScopeCard";
import { McpTokensCard } from "./McpTokensCard";
import { McpToolsCard } from "./McpToolsCard";

/**
 * 设置 → MCP（ADR-056 单职责独立子页，v1.0 M10 上线挂出；ADR-064 一卡一类拆 6 卡）：
 * 卡序（ADR-066：主视线优先，说明型内容靠后折叠）：
 * 开放范围 → 开放给外部助手的目录 → 命名令牌 → 命中测试 → 助手视角试查 → 只读工具（默认折叠）：
 * - 开放范围（McpScopeCard，v1.3 ADR-073 原地勾选）：Checkbox 多选清单勾选对 MCP 开放的
 *   非默认自定义知识域（写 `access_policy.mcp_exposure.allowed_domain_ids`，勾选即刻 PATCH）
 *   并联动刷新「开放已确认概念 N 个」实时计数；知识域与策略由该卡自查询；
 * - 开放给外部助手的目录（McpPassageExposureCard，v3.8 W5 / UI-R10-01）：总开关与目录树
 *   白名单配置 `access_policy.passage_exposure`，已排除目录禁选并明示对外隐藏；
 * - 命名令牌（McpTokensCard，v2.0 M18 / ADR-094 多命名令牌，替代旧单令牌卡——旧卡与
 *   rotate 入口已整链删除，零兼容层）：脱敏列表、签发（名称 + 开放域子集）、一次性明文弹窗
 *   与逐行独立吊销；明文令牌只在创建响应出现一次，列表/详情只出脱敏形态；
 * - 命中测试（McpCheckCard，UI 名按行业通用命名 ADR-067）：单行框直调确定性三态命中测试，绝不造聊天对话流（ADR-053）；
 * - 助手视角试查（McpPreviewQueryCard，v3.8 W5 / UI-R10-03）：按 L0/L1/L2 试查外部助手实际召回结果；
 * - 只读工具（McpToolsCard）：9 只读工具中文短名清单（零黑话，默认折叠）。
 * 连接信息加载 / 失败时以「开放范围」单卡承载 Spin / 就近重试，绝不伪装空数据。
 * 响应体内嵌真实令牌仅驻留内存用于复制，严禁落库真身文件或写日志（契约 07 §2.2）。
 */
export function McpPanel() {
  const infoQuery = useQuery({
    queryKey: queryKeys.mcpConnectionInfo,
    queryFn: apiClient.getConnectionInfo,
  });

  if (infoQuery.isPending) {
    return (
      <div className="flex flex-col gap-4" data-testid="settings-mcp-panel">
        <Card size="small" data-testid="mcp-scope-card">
          <div className="flex justify-center py-6">
            <Spin />
          </div>
        </Card>
      </div>
    );
  }

  if (infoQuery.isError) {
    return (
      <div className="flex flex-col gap-4" data-testid="settings-mcp-panel">
        <Card size="small" data-testid="mcp-scope-card">
          <QueryErrorState
            error={infoQuery.error}
            onRetry={() => void infoQuery.refetch()}
            compact
            testId="mcp-connection-error"
          />
        </Card>
      </div>
    );
  }

  const info = infoQuery.data;

  return (
    <div className="flex flex-col gap-4" data-testid="settings-mcp-panel">
      <McpScopeCard info={info} />
      <McpPassageExposureCard />
      <McpTokensCard />
      <McpQuickConnectCard info={info} />
      <McpPreviewQueryCard />
      <McpAuditLogsCard />
      <McpToolsCard tools={info.tools} />
    </div>
  );
}
