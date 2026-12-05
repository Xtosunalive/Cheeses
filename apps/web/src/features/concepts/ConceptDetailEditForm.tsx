import { type Concept, MAX_KEY_POINTS, MAX_SUMMARY_LENGTH } from "@cheeses/shared";
import { AutoComplete, Button, Card, Form, Input, Select, Tooltip, theme } from "antd";
import type { FormInstance } from "antd";
import { Plus, Trash2 } from "lucide-react";
import { useState } from "react";
import { DuplicateNameAlert } from "./DuplicateNameAlert";
import { useMutedStyle } from "./conceptFieldShared";

export interface ConceptEditFormValues {
  name: string;
  summary: string;
  keyPoints: string[];
  aliases: string[];
  tags: string[];
  propertyRows: { key: string; value: string }[];
}

export function conceptEditFormValuesToRows(
  rows: ConceptEditFormValues["propertyRows"] | undefined,
): { id: string; key: string; value: string }[] {
  return (rows ?? []).map((row, index) => ({
    id: `prop-edit-${index}`,
    key: row?.key ?? "",
    value: row?.value ?? "",
  }));
}

export function buildInitialFormValues(concept: Concept): ConceptEditFormValues {
  return {
    name: concept.name,
    summary: concept.summary,
    keyPoints: concept.key_points.length > 0 ? concept.key_points : [""],
    aliases: concept.aliases,
    tags: concept.tags,
    propertyRows: Object.entries(concept.properties).map(([key, value]) => ({
      key,
      value: String(value),
    })),
  };
}

export function serializeFormValues(values: Partial<ConceptEditFormValues> | undefined): string {
  const v = values ?? {};
  return JSON.stringify({
    name: v.name ?? "",
    summary: v.summary ?? "",
    keyPoints: (v.keyPoints ?? []).map((point) => point ?? ""),
    aliases: (v.aliases ?? []).filter((alias) => Boolean(alias)),
    tags: (v.tags ?? []).filter((tag) => Boolean(tag)),
    propertyRows: (v.propertyRows ?? []).map((row) => ({
      key: row?.key ?? "",
      value: row?.value ?? "",
    })),
  });
}

export interface ConceptDetailEditFormProps {
  form: FormInstance<ConceptEditFormValues>;
  conceptId: string;
  knownPropertyKeys: string[];
  disabled?: boolean;
  onValuesChange: () => void;
}

/**
 * Edit-mode AntD Form of the concept detail page (ADR-037). Field-level errors are
 * intentionally delegated to `validateAndBuildConceptInput` at save time so the
 * validation truth stays in `conceptFormLogic.ts` (single source, no double rules).
 */
export function ConceptDetailEditForm({
  form,
  conceptId,
  knownPropertyKeys,
  disabled = false,
  onValuesChange,
}: ConceptDetailEditFormProps) {
  const { token } = theme.useToken();
  const mutedStyle = useMutedStyle();
  const watchedName = Form.useWatch("name", form) ?? "";
  const watchedAliases = Form.useWatch("aliases", form) ?? [];
  // AC-R2-01 草稿兜底：tags 模式 + open=false 时，未回车的输入停留在搜索框里，
  // 直接点保存会丢字——用受控 searchValue 在 onBlur 时并入表单字段值。
  const [aliasSearch, setAliasSearch] = useState("");
  const [tagSearch, setTagSearch] = useState("");
  const commitDraftToField = (field: "aliases" | "tags", draft: string) => {
    const value = draft.trim();
    if (!value) {
      return;
    }
    const current: string[] = form.getFieldValue(field) ?? [];
    if (!current.includes(value)) {
      form.setFieldValue(field, [...current, value]);
      onValuesChange();
    }
  };

  return (
    <Form
      form={form}
      layout="vertical"
      onValuesChange={onValuesChange}
      disabled={disabled}
      className="flex flex-col gap-4"
    >
      <Card size="small" title="名称与简介">
        <Form.Item label="概念名" name="name" required style={{ marginBottom: 16 }}>
          <Input placeholder="概念名" data-testid="edit-name-input" />
        </Form.Item>
        <DuplicateNameAlert
          className="mb-4"
          candidateName={watchedName}
          candidateAliases={watchedAliases}
          excludeConceptId={conceptId}
        />
        <Form.Item
          label="简介"
          name="summary"
          required
          extra={<span style={mutedStyle}>用一句话说明该概念的定义、核心机制或适用场景</span>}
          style={{ marginBottom: 0 }}
        >
          <Input.TextArea
            rows={2}
            showCount
            maxLength={MAX_SUMMARY_LENGTH}
            placeholder="用一句话说明该概念的定义、核心机制或适用场景"
            data-testid="edit-summary-input"
          />
        </Form.Item>
      </Card>

      <Card
        size="small"
        title={
          <span>
            核心要点
            <span className="ml-2 font-normal tabular-nums" style={mutedStyle}>
              （1–{MAX_KEY_POINTS} 条）
            </span>
          </span>
        }
      >
        <Form.List name="keyPoints">
          {(fields, { add, remove }) => (
            <div className="space-y-2">
              {fields.map((field) => (
                <div key={field.key} className="flex items-center gap-2">
                  <span
                    className="w-5 shrink-0 text-right tabular-nums"
                    style={mutedStyle}
                    aria-hidden="true"
                  >
                    {field.name + 1}.
                  </span>
                  <Form.Item
                    name={field.name}
                    className="min-w-0 flex-1"
                    style={{ marginBottom: 0 }}
                  >
                    <Input
                      placeholder="输入一条简明的核心结论或实践要点"
                      data-testid={`edit-keypoint-input-${field.name}`}
                    />
                  </Form.Item>
                  <Button
                    type="text"
                    size="small"
                    icon={<Trash2 />}
                    disabled={fields.length <= 1}
                    onClick={() => remove(field.name)}
                    aria-label={`删除第 ${field.name + 1} 条要点`}
                    data-testid={`btn-remove-edit-keypoint-${field.name}`}
                  />
                </div>
              ))}
              <Tooltip title="添加要点" trigger={["hover", "focus"]}>
                <Button
                  size="small"
                  aria-label="添加要点"
                  icon={<Plus />}
                  disabled={fields.length >= MAX_KEY_POINTS}
                  onClick={() => add("")}
                  data-testid="btn-add-edit-keypoint"
                />
              </Tooltip>
            </div>
          )}
        </Form.List>
      </Card>

      <Card size="small" title="别名与标签">
        <Form.Item
          label="别名"
          name="aliases"
          extra={<span style={mutedStyle}>直接输入新别名即可，草稿词保存时自动纳管</span>}
        >
          <Select
            mode="tags"
            open={false}
            tokenSeparators={[","]}
            placeholder="输入别名后回车（未回车的草稿词保存时自动纳管）"
            searchValue={aliasSearch}
            onSearch={setAliasSearch}
            onBlur={() => {
              commitDraftToField("aliases", aliasSearch);
              setAliasSearch("");
            }}
            data-testid="edit-alias-select"
          />
        </Form.Item>
        <Form.Item
          label="标签"
          name="tags"
          extra={<span style={mutedStyle}>未登记的草稿标签会在保存时自动纳管进标签色板</span>}
          style={{ marginBottom: 0 }}
        >
          <Select
            mode="tags"
            open={false}
            tokenSeparators={[","]}
            placeholder="输入标签后回车（未回车的草稿词保存时自动纳管）"
            searchValue={tagSearch}
            onSearch={setTagSearch}
            onBlur={() => {
              commitDraftToField("tags", tagSearch);
              setTagSearch("");
            }}
            data-testid="edit-tag-select"
          />
        </Form.Item>
      </Card>

      <Card
        size="small"
        title={
          <span>
            自由属性
            <span className="ml-2 font-normal" style={mutedStyle}>
              （选填，属性名唯一）
            </span>
          </span>
        }
      >
        <Form.List name="propertyRows">
          {(fields, { add, remove }) => (
            <div className="space-y-2">
              {fields.length === 0 ? (
                <div
                  className="rounded-[6px] px-3 py-2.5"
                  style={{
                    color: token.colorTextTertiary,
                    background: token.colorFillQuaternary,
                    border: `1px solid ${token.colorBorderSecondary}`,
                  }}
                  data-testid="edit-property-empty"
                >
                  暂无自由属性，示例：通信协议 = TCP
                </div>
              ) : null}
              {fields.map((field) => (
                <div key={field.key} className="grid grid-cols-[1fr_1.4fr_auto] items-center gap-2">
                  <Form.Item name={[field.name, "key"]} noStyle>
                    <AutoComplete
                      options={knownPropertyKeys.map((key) => ({ value: key }))}
                      filterOption
                      placeholder="属性名，如：通信协议"
                      data-testid={`edit-property-key-${field.name}`}
                    />
                  </Form.Item>
                  <Form.Item name={[field.name, "value"]} noStyle>
                    <Input
                      placeholder="属性值，如：TCP"
                      data-testid={`edit-property-value-${field.name}`}
                    />
                  </Form.Item>
                  <Button
                    type="text"
                    size="small"
                    icon={<Trash2 />}
                    onClick={() => remove(field.name)}
                    aria-label="删除属性"
                    data-testid={`btn-remove-edit-property-${field.name}`}
                  />
                </div>
              ))}
              <Tooltip title="添加属性" trigger={["hover", "focus"]}>
                <Button
                  size="small"
                  aria-label="添加属性"
                  icon={<Plus />}
                  onClick={() => add({ key: "", value: "" })}
                  data-testid="btn-add-edit-property"
                />
              </Tooltip>
            </div>
          )}
        </Form.List>
      </Card>
    </Form>
  );
}
