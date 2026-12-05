import { apiClient } from "@/lib/api-client";
import { toast } from "@/lib/toast";
import type { PiiConfig } from "@cheeses/shared";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Button, Card, Input, Space, Tag, Tooltip, Typography } from "antd";
import { Plus } from "lucide-react";
import { useState } from "react";
import { patchSecurityAndRefresh } from "./pii-security-cache";

export interface PiiAllowlistCardProps {
  pii: PiiConfig;
}

/**
 * 设置 → 隐私保护 →「例外放行白名单」卡（ADR-064 一卡一类，不再折叠）：
 * 误报放行条目以可关闭 chips 展示，输入后回车或点输入框后的纯图标「添加」追加（ADR-051 / ADR-063）。
 */
export function PiiAllowlistCard({ pii }: PiiAllowlistCardProps) {
  const queryClient = useQueryClient();
  const [allowlistInput, setAllowlistInput] = useState("");

  const allowlistMutation = useMutation({
    mutationFn: (payload: Parameters<typeof apiClient.updatePiiSettings>[0]) =>
      apiClient.updatePiiSettings(payload),
    onSuccess: (res) => patchSecurityAndRefresh(queryClient, res),
    onError: (err) => {
      toast.error(err instanceof Error ? err.message : "保存失败，请重试。");
    },
  });

  const addAllowlist = () => {
    const value = allowlistInput.trim();
    if (!value) return;
    setAllowlistInput("");
    allowlistMutation.mutate({ allowlist_add: [value] });
  };

  return (
    <Card size="small" title="例外放行白名单" data-testid="pii-allowlist-card">
      <div className="space-y-2" data-testid="pii-allowlist-section">
        <div className="flex flex-wrap items-center gap-1.5">
          {pii.allowlist.length === 0 ? (
            <Typography.Text type="secondary">暂无例外放行项</Typography.Text>
          ) : (
            pii.allowlist.map((entry) => (
              <Tag
                key={entry}
                closable
                onClose={(event) => {
                  event.preventDefault();
                  allowlistMutation.mutate({ allowlist_remove: [entry] });
                }}
                data-testid="pii-allowlist-chip"
                data-entry={entry}
              >
                {entry}
              </Tag>
            ))
          )}
        </div>
        <Space.Compact className="w-full max-w-[420px]">
          <Input
            value={allowlistInput}
            onChange={(event) => setAllowlistInput(event.target.value)}
            onPressEnter={addAllowlist}
            placeholder="输入允许放行的内容，如：demo@example.com"
            aria-label="例外放行白名单输入"
            data-testid="pii-allowlist-input"
          />
          <Tooltip title="添加" trigger={["hover", "focus"]}>
            <Button
              aria-label="添加"
              icon={<Plus />}
              onClick={addAllowlist}
              disabled={allowlistMutation.isPending}
              data-testid="btn-add-allowlist"
            />
          </Tooltip>
        </Space.Compact>
      </div>
    </Card>
  );
}
