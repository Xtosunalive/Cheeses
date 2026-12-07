import type { PiiConfig, PiiOrgDirectoryItem } from "@cheeses/shared";
import { Card, List, Space, Tag, Typography, theme } from "antd";

const FIELD_LABELS: ReadonlyArray<{ key: "name" | "alias" | "phone" | "email"; label: string }> = [
  { key: "name", label: "姓名" },
  { key: "alias", label: "花名" },
  { key: "phone", label: "手机号" },
  { key: "email", label: "邮箱" },
];

/**
 * 设置 → 隐私保护：组织主数据自动派生的只读 PII 词源卡（AC-R15-02 / 剧本 17）。
 * 词源与字段开关由组织同步唯一驱动，本卡片仅只读呈现，禁止人工直接修改。
 */
export function OrgPiiReadonlyCard({ pii }: { pii: PiiConfig }) {
  const { token } = theme.useToken();
  const fields = pii.org_derived_fields ?? {
    name: true,
    alias: true,
    phone: true,
    email: true,
  };
  const items: PiiOrgDirectoryItem[] = pii.org_directory_items ?? [];

  return (
    <Card
      size="small"
      title="组织目录派生词源（只读）"
      extra={<Tag data-testid="org-pii-count">{items.length} 条</Tag>}
      data-testid="pii-org-readonly-card"
    >
      <div className="space-y-3">
        <div className="flex flex-wrap items-center gap-2" data-testid="org-pii-field-switches">
          <Typography.Text type="secondary">派生字段：</Typography.Text>
          {FIELD_LABELS.map(({ key, label }) => (
            <Tag
              key={key}
              color={fields[key] ? "green" : "default"}
              data-testid={`org-pii-field-${key}`}
            >
              {label}：{fields[key] ? "已启用" : "已停用"}
            </Tag>
          ))}
        </div>

        {items.length === 0 ? (
          <div
            className="rounded-[6px] px-3 py-4 text-center"
            style={{ background: token.colorFillQuaternary, color: token.colorTextTertiary }}
            data-testid="org-pii-empty"
          >
            导入组织目录后自动派生只读隐私词源
          </div>
        ) : (
          <div className="max-h-[240px] overflow-y-auto" data-testid="org-pii-list">
            <List
              size="small"
              split
              dataSource={items}
              rowKey={(item) => item.id}
              renderItem={(item) => (
                <List.Item data-testid={`org-pii-item-${item.id}`}>
                  <div className="flex w-full items-center justify-between gap-2">
                    <Space size={6} wrap>
                      <Tag>{item.field}</Tag>
                      <Typography.Text strong>{item.name}</Typography.Text>
                      <Typography.Text type="secondary">{item.placeholder}</Typography.Text>
                    </Space>
                    <Tag color={item.enabled ? "green" : "default"}>
                      {item.enabled ? "生效中" : "已停用"}
                    </Tag>
                  </div>
                </List.Item>
              )}
            />
          </div>
        )}
      </div>
    </Card>
  );
}
