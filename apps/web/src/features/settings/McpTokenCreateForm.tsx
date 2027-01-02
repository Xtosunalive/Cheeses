import { ApiClientError, apiClient } from "@/lib/api-client";
import { queryKeys } from "@/lib/query-keys";
import type { ListDomainsResponse, McpTokenCreatedResponse } from "@cheeses/shared";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Alert, Button, Checkbox, Input, Segmented, Spin, Typography } from "antd";
import { Plus } from "lucide-react";
import { useState } from "react";

type TokenExpiryOption = 30 | 90 | 365 | "never";

const DEFAULT_EXPIRY_OPTION: TokenExpiryOption = 90;

const TOKEN_EXPIRY_OPTIONS: { label: string; value: TokenExpiryOption }[] = [
  { label: "30 天", value: 30 },
  { label: "90 天", value: 90 },
  { label: "365 天", value: 365 },
  { label: "永不过期", value: "never" },
];

export interface McpTokenCreateFormProps {
  /** 可绑定知识域清单（调用方已按 VAL-07 滤除默认域）。 */
  domains: Pick<ListDomainsResponse["domains"][number], "id" | "name">[];
  domainsLoading: boolean;
  /** 签发成功上抛一次性响应（明文 + 定制双传输配置），由卡片层弹一次性弹窗。 */
  onCreated: (created: McpTokenCreatedResponse) => void;
}

/**
 * 命名令牌签发表单（v3.16 支持 0 知识域签发纯目录原段只读令牌）：
 * 名称（≤60 字）+ 可选概念分组（知识域）多选（不选即 `scoped_domain_ids: []`）。
 */
export function McpTokenCreateForm({
  domains,
  domainsLoading,
  onCreated,
}: McpTokenCreateFormProps) {
  const queryClient = useQueryClient();
  const [name, setName] = useState("");
  const [selectedDomainIds, setSelectedDomainIds] = useState<string[]>([]);
  const [expiryOption, setExpiryOption] = useState<TokenExpiryOption>(DEFAULT_EXPIRY_OPTION);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const createMutation = useMutation({
    mutationFn: () =>
      apiClient.createToken({
        name: name.trim(),
        scoped_domain_ids: selectedDomainIds,
        expires_at:
          expiryOption === "never"
            ? null
            : new Date(Date.now() + expiryOption * 86_400_000).toISOString(),
      }),
    onSuccess: async (res) => {
      setErrorMsg(null);
      setName("");
      setSelectedDomainIds([]);
      setExpiryOption(DEFAULT_EXPIRY_OPTION);
      await queryClient.invalidateQueries({ queryKey: queryKeys.mcpTokens });
      onCreated(res);
    },
    onError: (err) => {
      setErrorMsg(err instanceof ApiClientError ? err.message : "签发令牌失败，请重试。");
    },
  });

  const handleToggle = (domainId: string, checked: boolean) => {
    setSelectedDomainIds((prev) =>
      checked ? [...prev, domainId] : prev.filter((id) => id !== domainId),
    );
  };

  const handleSubmit = () => {
    const trimmedName = name.trim();
    if (!trimmedName) {
      setErrorMsg("请填写令牌名称。");
      return;
    }
    setErrorMsg(null);
    createMutation.mutate();
  };

  return (
    <div className="space-y-2" data-testid="mcp-token-create-form">
      <Typography.Text strong>新建令牌</Typography.Text>
      <Input
        allowClear
        maxLength={60}
        placeholder="令牌名称（如：Claude Desktop）"
        value={name}
        onChange={(e) => setName(e.target.value)}
        data-testid="mcp-token-name-input"
      />
      {domainsLoading ? (
        <div className="flex justify-center py-2">
          <Spin size="small" />
        </div>
      ) : domains.length === 0 ? (
        <Typography.Text type="secondary" data-testid="mcp-token-create-no-domains">
          不选概念分组即可生成仅访问已开放目录的只读令牌
        </Typography.Text>
      ) : (
        <div className="flex flex-col items-start gap-1.5" data-testid="mcp-token-domain-checklist">
          {domains.map((domain) => (
            <Checkbox
              key={domain.id}
              checked={selectedDomainIds.includes(domain.id)}
              onChange={(e) => handleToggle(domain.id, e.target.checked)}
              data-testid={`mcp-token-domain-checkbox-${domain.id}`}
            >
              {domain.name}
            </Checkbox>
          ))}
        </div>
      )}

      <div className="flex flex-wrap items-center gap-2">
        <Typography.Text type="secondary">有效期：</Typography.Text>
        <Segmented<TokenExpiryOption>
          size="small"
          value={expiryOption}
          onChange={setExpiryOption}
          options={TOKEN_EXPIRY_OPTIONS}
          data-testid="mcp-token-expiry-select"
        />
      </div>

      {errorMsg ? (
        <Alert type="error" showIcon title={errorMsg} data-testid="mcp-token-create-error" />
      ) : null}

      <Button
        type="primary"
        size="small"
        icon={<Plus aria-hidden="true" />}
        loading={createMutation.isPending}
        disabled={domainsLoading}
        onClick={handleSubmit}
        data-testid="btn-create-mcp-token"
      >
        生成令牌
      </Button>
    </div>
  );
}
