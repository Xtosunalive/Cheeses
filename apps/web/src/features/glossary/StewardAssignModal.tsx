import { apiClient } from "@/lib/api-client";
import { queryKeys } from "@/lib/query-keys";
import { toast } from "@/lib/toast";
import type { Domain } from "@cheeses/shared";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Alert, Modal, Select, Typography } from "antd";
import { useEffect, useState } from "react";

export interface StewardAssignModalProps {
  open: boolean;
  domain: Domain;
  onClose: () => void;
}

/**
 * 知识域 Steward 指派弹窗（仅 Owner，ADR-090）：
 * 调用 `PUT /api/domains/:id/stewards` 更新 `steward_user_ids[]`。
 */
export function StewardAssignModal({ open, domain, onClose }: StewardAssignModalProps) {
  const queryClient = useQueryClient();
  const [selectedUserIds, setSelectedUserIds] = useState<string[]>(domain.steward_user_ids ?? []);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  useEffect(() => {
    if (open) {
      setSelectedUserIds(domain.steward_user_ids ?? []);
      setErrorMsg(null);
    }
  }, [open, domain.steward_user_ids]);

  const orgUsersQuery = useQuery({
    queryKey: queryKeys.orgUsers,
    queryFn: apiClient.listOrgUsers,
    enabled: open,
    staleTime: 60_000,
  });

  const saveMutation = useMutation({
    mutationFn: (stewardUserIds: string[]) =>
      apiClient.putDomainStewards(domain.id, { steward_user_ids: stewardUserIds }),
    onSuccess: () => {
      toast.success("已更新 Domain Steward");
      void queryClient.invalidateQueries({ queryKey: queryKeys.domains });
      onClose();
    },
    onError: (err) => {
      setErrorMsg(err instanceof Error ? err.message : "指派 Steward 失败");
    },
  });

  const activeUsers = (orgUsersQuery.data?.users ?? []).filter((u) => u.status === "active");

  return (
    <Modal
      open={open}
      title={`指派「${domain.name}」的 Domain Steward`}
      okText="保存"
      cancelText="取消"
      confirmLoading={saveMutation.isPending}
      onOk={() => saveMutation.mutate(selectedUserIds)}
      onCancel={onClose}
      destroyOnHidden
      data-testid="steward-assign-modal"
    >
      <div className="space-y-3 py-2">
        <Typography.Text type="secondary" className="block">
          Domain Steward 负责审阅该知识域下概念的正式变更提案（ChangeProposal）。
        </Typography.Text>

        {errorMsg ? <Alert type="error" showIcon title={errorMsg} /> : null}

        <Select
          mode="multiple"
          className="w-full"
          placeholder="选择领域维护者（可多选）"
          loading={orgUsersQuery.isLoading}
          value={selectedUserIds}
          onChange={(vals) => setSelectedUserIds(vals)}
          optionFilterProp="label"
          options={activeUsers.map((u) => ({
            value: u.user_id,
            label: u.department_name
              ? `${u.name}（${u.department_name}）`
              : `${u.name} (${u.user_id})`,
          }))}
          data-testid="select-domain-stewards"
        />
      </div>
    </Modal>
  );
}
