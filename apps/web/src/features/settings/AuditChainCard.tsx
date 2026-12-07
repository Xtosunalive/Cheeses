import { apiClient } from "@/lib/api-client";
import { toast } from "@/lib/toast";
import type { AuditChainVerifyResponse } from "@cheeses/shared";
import { useMutation } from "@tanstack/react-query";
import { Alert, Button, Card, Descriptions, Typography } from "antd";
import { ShieldCheck } from "lucide-react";
import { useState } from "react";

/**
 * 设置 → 运行日志：哈希审计链完整性校验卡片（AC-R15-03 / 剧本 18）。
 */
export function AuditChainCard() {
  const [result, setResult] = useState<AuditChainVerifyResponse | null>(null);

  const verifyMutation = useMutation({
    mutationFn: apiClient.verifyAuditChain,
    onSuccess: (res) => {
      setResult(res);
      if (res.valid) {
        toast.success(`审计链校验通过（共 ${res.total_entries} 条）`);
      } else {
        toast.error(`审计链校验异常：第 ${res.broken_seq ?? "?"} 条断链`);
      }
    },
    onError: (err) => {
      toast.error(err instanceof Error ? err.message : "校验审计链失败，请重试。");
    },
  });

  return (
    <Card
      size="small"
      title="审计链完整性"
      extra={
        <Button
          size="small"
          icon={<ShieldCheck />}
          loading={verifyMutation.isPending}
          onClick={() => verifyMutation.mutate()}
          data-testid="btn-verify-audit-chain"
        >
          校验审计链完整性
        </Button>
      }
      data-testid="audit-chain-card"
    >
      {result ? (
        <div className="space-y-3" data-testid="audit-chain-result">
          <Alert
            type={result.valid ? "success" : "error"}
            showIcon
            message={
              result.valid
                ? `哈希链校验通过（共 ${result.total_entries} 条，链头 #${result.head_seq}）`
                : `检测到审计链断链（seq=${result.broken_seq ?? "未知"}${result.reason ? `：${result.reason}` : ""}）`
            }
            data-testid="audit-chain-status-alert"
          />
          <Descriptions size="small" column={2} bordered>
            <Descriptions.Item label="链条总条数">{result.total_entries}</Descriptions.Item>
            <Descriptions.Item label="链头序号">#{result.head_seq}</Descriptions.Item>
            <Descriptions.Item label="链头哈希" span={2}>
              <Typography.Text code>{result.head_hash || "-"}</Typography.Text>
            </Descriptions.Item>
            <Descriptions.Item label="外部锚点序号">
              {result.anchor_seq !== null ? `#${result.anchor_seq}` : "-"}
            </Descriptions.Item>
            <Descriptions.Item label="外部锚点哈希">
              <Typography.Text code>{result.anchor_hash ?? "-"}</Typography.Text>
            </Descriptions.Item>
          </Descriptions>
        </div>
      ) : (
        <Typography.Text type="secondary">
          点击右上角按钮核验 hash_audit_entries 哈希链与外部锚点是否连续一致。
        </Typography.Text>
      )}
    </Card>
  );
}
