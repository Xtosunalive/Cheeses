import { SidePanelSection } from "@/components/shell/SidePanel";
import { ApiClientError, apiClient } from "@/lib/api-client";
import { useOptionalAuth } from "@/lib/auth-context";
import { queryKeys } from "@/lib/query-keys";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Alert, Button, Select, Typography } from "antd";
import { useState } from "react";

export interface DocumentAuthorSectionProps {
  documentId: string;
  authorUserId: string | null | undefined;
}

/**
 * 文档作者归属节（v2.0 M16 / ADR-094）：
 * - 未归私有目录的无主文档支持成员「认领为我的文档」或 Owner 指派；
 * - 落入 `member_source_dirs[]` 的文档修改作者会返回 `409 AUTHOR_LOCKED_BY_MEMBER_DIR`，此处优雅提示锁定原因。
 */
export function DocumentAuthorSection({ documentId, authorUserId }: DocumentAuthorSectionProps) {
  const queryClient = useQueryClient();
  const auth = useOptionalAuth();
  const currentUserId = auth?.status?.user?.user_id ?? null;
  const isOwner = auth === null ? true : auth.status?.account?.system_role === "owner";
  const [lockedError, setLockedError] = useState<string | null>(null);

  const orgUsersQuery = useQuery({
    queryKey: queryKeys.orgUsers,
    queryFn: apiClient.listOrgUsers,
    enabled: Boolean(auth?.status?.authenticated),
    staleTime: 60_000,
  });

  const authorMutation = useMutation({
    mutationFn: (nextAuthorUserId: string | null) =>
      apiClient.patchDocumentAuthor(documentId, { author_user_id: nextAuthorUserId }),
    onSuccess: () => {
      setLockedError(null);
      void queryClient.invalidateQueries({ queryKey: queryKeys.documentDetail(documentId) });
      void queryClient.invalidateQueries({ queryKey: ["documents-tree"] });
    },
    onError: (err) => {
      if (err instanceof ApiClientError && err.code === "AUTHOR_LOCKED_BY_MEMBER_DIR") {
        setLockedError("该文档位于成员私有目录中，作者由目录规则锁定，无法手动修改。");
        return;
      }
      setLockedError(err instanceof Error ? err.message : "更新文档作者失败");
    },
  });

  const ROLE_LABEL: Record<string, string> = {
    owner: "系统所有者",
    steward: "知识域维护者",
    contributor: "协作者",
  };
  const users = orgUsersQuery.data?.users ?? [];
  const accounts = orgUsersQuery.data?.accounts ?? [];
  const matchedUser = authorUserId ? users.find((u) => u.user_id === authorUserId) : undefined;
  const matchedAccount = authorUserId
    ? accounts.find((a) => a.user_id === authorUserId)
    : undefined;
  const roleLabel = matchedAccount
    ? (ROLE_LABEL[matchedAccount.system_role] ?? matchedAccount.system_role)
    : matchedUser?.role_title || matchedUser?.department_name || "";
  const authorLabel = authorUserId
    ? matchedUser
      ? roleLabel
        ? `${matchedUser.name}（${roleLabel}）`
        : matchedUser.name
      : "已指定作者"
    : "未认领";

  return (
    <SidePanelSection title="文档归属">
      <div className="space-y-2" data-testid="document-author-section">
        <div className="flex items-center justify-between gap-2">
          <Typography.Text type={authorUserId ? undefined : "secondary"} className="truncate">
            {authorLabel}
          </Typography.Text>
          {!authorUserId && currentUserId && !isOwner ? (
            <Button
              size="small"
              type="primary"
              loading={authorMutation.isPending}
              onClick={() => authorMutation.mutate(currentUserId)}
              data-testid="btn-claim-document-author"
            >
              认领为我的文档
            </Button>
          ) : null}
        </div>

        {isOwner && users.length > 0 ? (
          <Select
            size="small"
            className="w-full"
            allowClear
            placeholder="指派文档作者"
            value={authorUserId ?? undefined}
            loading={authorMutation.isPending}
            onChange={(val) => authorMutation.mutate(val ?? null)}
            options={users
              .filter((u) => u.status === "active")
              .map((u) => ({
                value: u.user_id,
                label: u.department_name ? `${u.name}（${u.department_name}）` : u.name,
              }))}
            data-testid="select-document-author"
          />
        ) : null}

        {lockedError ? (
          <Alert
            type="warning"
            showIcon
            closable
            title={lockedError}
            onClose={() => setLockedError(null)}
            data-testid="document-author-locked-alert"
          />
        ) : null}
      </div>
    </SidePanelSection>
  );
}
