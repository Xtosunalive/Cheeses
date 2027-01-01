import { type AliasGlossaryEntry, normalizeTerm } from "@cheeses/shared";
import { Alert, Button, Empty, Input, Popconfirm, Table, Tooltip, Typography, theme } from "antd";
import type { ColumnsType } from "antd/es/table";
import { ArrowUpRight, Pencil, Save, Trash2 } from "lucide-react";
import { useEffect, useState } from "react";
import { ChipListEditor } from "./ConceptFormFields";

export interface ConceptAliasSummaryItem {
  readonly id: string;
  readonly name: string;
  readonly aliases: readonly string[];
}

export interface AliasGlossaryDraft {
  canonical: string;
  aliases: string[];
  description: string;
}

export const EMPTY_ALIAS_GLOSSARY_DRAFT: AliasGlossaryDraft = {
  canonical: "",
  aliases: [],
  description: "",
};

export interface AliasGlossaryInlineFormProps {
  mode: "create" | "edit";
  initialDraft: AliasGlossaryDraft;
  saving: boolean;
  error: string | null;
  onDirtyChange: (dirty: boolean) => void;
  onSave: (draft: AliasGlossaryDraft) => void;
  onCancel: () => void;
}

/**
 * 别名词典抽屉内联新增/编辑子表单（v3.1 M25 / VAL-17）：
 * 编辑态规范词不可变（服务端以规范词定位表项），仅别名与说明可改；
 * 校验失败（本地必填校验与服务端 422）一律就地展示，不弹外部 Toast。
 */
export function AliasGlossaryInlineForm({
  mode,
  initialDraft,
  saving,
  error,
  onDirtyChange,
  onSave,
  onCancel,
}: AliasGlossaryInlineFormProps) {
  const { token } = theme.useToken();
  const [canonical, setCanonical] = useState(initialDraft.canonical);
  const [aliases, setAliases] = useState<string[]>(initialDraft.aliases);
  const [description, setDescription] = useState(initialDraft.description);
  const [localError, setLocalError] = useState<string | null>(null);

  useEffect(() => {
    onDirtyChange(
      canonical !== initialDraft.canonical ||
        description !== initialDraft.description ||
        JSON.stringify(aliases) !== JSON.stringify(initialDraft.aliases),
    );
  }, [canonical, aliases, description, initialDraft, onDirtyChange]);

  const submit = () => {
    const trimmedCanonical = canonical.trim();
    const trimmedAliases = Array.from(new Set(aliases.map((s) => s.trim()).filter(Boolean)));
    if (mode === "create" && !trimmedCanonical) {
      setLocalError("规范词不能为空。");
      return;
    }
    if (trimmedAliases.length === 0) {
      setLocalError("至少填写一个别名。");
      return;
    }
    setLocalError(null);
    onSave({
      canonical: trimmedCanonical,
      aliases: trimmedAliases,
      description: description.trim(),
    });
  };

  return (
    <div
      className="space-y-3 rounded-lg p-3"
      style={{
        background: token.colorBgLayout,
        border: `1px solid ${token.colorBorderSecondary}`,
      }}
      data-testid={mode === "create" ? "alias-glossary-create-form" : "alias-glossary-edit-form"}
    >
      {(localError ?? error) ? <Alert type="error" showIcon title={localError ?? error} /> : null}
      <div className="space-y-1">
        <Typography.Text type="secondary">
          规范词{mode === "create" ? <span style={{ color: token.colorError }}> *</span> : null}
        </Typography.Text>
        <Input
          value={canonical}
          disabled={mode === "edit" || saving}
          maxLength={120}
          onChange={(e) => setCanonical(e.target.value)}
          placeholder="例如：Apache Kafka"
          aria-label="规范词"
          data-testid="alias-glossary-input-canonical"
        />
      </div>

      <ChipListEditor
        label="别名（缩写 / 曾用名，至少一个）"
        items={aliases}
        onChange={setAliases}
        placeholder="输入别名后回车"
        addButtonLabel="添加别名"
        disabled={saving}
        testIdPrefix="alias-glossary-alias"
      />

      <div className="space-y-1">
        <Typography.Text type="secondary">说明</Typography.Text>
        <Input
          value={description}
          disabled={saving}
          maxLength={200}
          onChange={(e) => setDescription(e.target.value)}
          placeholder="简短描述适用范围（选填）"
          aria-label="说明"
          data-testid="alias-glossary-input-description"
        />
      </div>

      <div className="flex items-center justify-end gap-2 pt-1">
        <Button size="small" onClick={onCancel} disabled={saving}>
          取消
        </Button>
        <Tooltip title="保存" trigger={["hover", "focus"]}>
          <Button
            type="primary"
            size="small"
            aria-label="保存"
            icon={<Save />}
            loading={saving}
            onClick={submit}
            data-testid="btn-save-alias-glossary"
          />
        </Tooltip>
      </div>
    </div>
  );
}

function AliasChipList({ aliases }: { aliases: readonly string[] }) {
  const { token } = theme.useToken();
  return (
    <div className="flex flex-wrap gap-1">
      {aliases.map((alias) => (
        <Typography.Text
          key={alias}
          className="rounded px-1.5 py-px"
          style={{ background: token.colorFillQuaternary, color: token.colorTextSecondary }}
        >
          {alias}
        </Typography.Text>
      ))}
    </div>
  );
}

export function AliasGlossaryTable({
  items,
  existingConceptNames,
  isOwner,
  busy,
  onEdit,
  onDelete,
}: {
  items: readonly AliasGlossaryEntry[];
  existingConceptNames?: readonly string[];
  isOwner: boolean;
  busy: boolean;
  onEdit: (canonical: string) => void;
  onDelete: (canonical: string) => void;
}) {
  const { token } = theme.useToken();
  const existingConceptNameSet = new Set(
    (existingConceptNames ?? []).map(normalizeTerm).filter(Boolean),
  );
  const columns: ColumnsType<AliasGlossaryEntry> = [
    {
      title: "规范词",
      dataIndex: "canonical",
      key: "canonical",
      render: (canonical: string) => (
        <div className="min-w-0">
          <Typography.Text strong ellipsis={{ tooltip: canonical }}>
            {canonical}
          </Typography.Text>
          {existingConceptNameSet.has(normalizeTerm(canonical)) ? (
            <Typography.Text
              type="secondary"
              className="micro block"
              data-testid={`alias-glossary-concept-overlap-${canonical}`}
            >
              已存在同名概念，建议在概念页维护
            </Typography.Text>
          ) : null}
        </div>
      ),
    },
    {
      title: "别名",
      dataIndex: "aliases",
      key: "aliases",
      render: (aliases: string[]) => <AliasChipList aliases={aliases} />,
    },
    {
      title: "说明",
      dataIndex: "description",
      key: "description",
      render: (description: string | undefined) =>
        description ? (
          <Typography.Text type="secondary" ellipsis={{ tooltip: description }}>
            {description}
          </Typography.Text>
        ) : (
          <Typography.Text type="secondary">—</Typography.Text>
        ),
    },
    ...(isOwner
      ? [
          {
            title: "操作",
            key: "actions",
            align: "center" as const,
            width: 96,
            render: (_val: unknown, record: AliasGlossaryEntry) => (
              <div className="flex items-center justify-center gap-1">
                <Tooltip title={`编辑 ${record.canonical}`} trigger={["hover", "focus"]}>
                  <Button
                    type="text"
                    size="small"
                    aria-label={`编辑 ${record.canonical}`}
                    icon={<Pencil />}
                    disabled={busy}
                    onClick={() => onEdit(record.canonical)}
                    data-testid={`btn-edit-alias-glossary-${record.canonical}`}
                  />
                </Tooltip>
                <Popconfirm
                  title={`确认删除「${record.canonical}」的词典表项？`}
                  description="删除后该规范词的别名兜底召回立即失效，已写入概念的别名不会被改写。"
                  okText="确认删除"
                  cancelText="取消"
                  okButtonProps={{ danger: true }}
                  onConfirm={() => onDelete(record.canonical)}
                >
                  <Tooltip title={`删除 ${record.canonical}`} trigger={["hover", "focus"]}>
                    <Button
                      type="text"
                      size="small"
                      danger
                      aria-label={`删除 ${record.canonical}`}
                      icon={<Trash2 />}
                      disabled={busy}
                      data-testid={`btn-delete-alias-glossary-${record.canonical}`}
                    />
                  </Tooltip>
                </Popconfirm>
              </div>
            ),
          },
        ]
      : []),
  ];

  return (
    <div
      className="overflow-hidden rounded-lg"
      style={{ border: `1px solid ${token.colorBorderSecondary}` }}
    >
      <Table<AliasGlossaryEntry>
        size="small"
        rowKey={(record) => record.canonical}
        columns={columns}
        dataSource={[...items]}
        pagination={items.length > 20 ? { pageSize: 20, showSizeChanger: false } : false}
        onRow={(record) =>
          ({
            "data-testid": "alias-glossary-row",
            "data-canonical": record.canonical,
          }) as React.HTMLAttributes<HTMLTableRowElement>
        }
      />
    </div>
  );
}

export function ConceptAliasesReadOnlyTable({
  items,
  onOpenConcept,
}: {
  items: readonly ConceptAliasSummaryItem[];
  onOpenConcept?: (conceptId: string) => void;
}) {
  const { token } = theme.useToken();
  if (items.length === 0) {
    return <Empty description="暂无已登记别名的概念" data-testid="alias-glossary-concepts-empty" />;
  }
  const columns: ColumnsType<ConceptAliasSummaryItem> = [
    {
      title: "概念",
      dataIndex: "name",
      key: "name",
      render: (name: string, record) =>
        onOpenConcept ? (
          <button
            type="button"
            onClick={() => onOpenConcept(record.id)}
            className="inline-flex min-w-0 cursor-pointer items-center gap-1 border-0 bg-transparent p-0 text-left font-medium hover:underline"
            style={{ color: token.colorText }}
            data-testid={`alias-glossary-open-concept-${record.id}`}
          >
            <span className="truncate">{name}</span>
            <ArrowUpRight aria-hidden="true" />
          </button>
        ) : (
          <Typography.Text strong ellipsis={{ tooltip: name }}>
            {name}
          </Typography.Text>
        ),
    },
    {
      title: "别名（只读汇总）",
      dataIndex: "aliases",
      key: "aliases",
      render: (aliases: readonly string[]) => <AliasChipList aliases={aliases} />,
    },
  ];
  return (
    <div
      className="overflow-hidden rounded-lg"
      style={{ border: `1px solid ${token.colorBorderSecondary}` }}
      data-testid="alias-glossary-concepts-table"
    >
      <Table<ConceptAliasSummaryItem>
        size="small"
        rowKey={(record) => record.id}
        columns={columns}
        dataSource={[...items]}
        pagination={items.length > 20 ? { pageSize: 20, showSizeChanger: false } : false}
        onRow={(record) =>
          ({
            "data-testid": "alias-glossary-concept-row",
            "data-concept-id": record.id,
          }) as React.HTMLAttributes<HTMLTableRowElement>
        }
      />
    </div>
  );
}
