import { MAX_KEY_POINTS, MAX_SUMMARY_LENGTH, MIN_KEY_POINTS } from "@cheeses/shared";
import { AutoComplete, Button, Input, Tag, Tooltip, theme } from "antd";
import { Plus, Trash2, X } from "lucide-react";
import { useId, useRef, useState } from "react";
import { RequiredMark, useFieldLabelStyle, useMutedStyle } from "./conceptFieldShared";
import { type PropertyRow, nextRowId } from "./conceptFormLogic";

export { type PropertyRow, validateAndBuildConceptInput } from "./conceptFormLogic";

export function SummaryField({
  value,
  onChange,
  disabled,
  testId,
}: {
  value: string;
  onChange: (next: string) => void;
  disabled?: boolean;
  testId?: string;
}) {
  const inputId = useId();
  const labelStyle = useFieldLabelStyle();
  const { token } = theme.useToken();
  const length = Array.from(value.trim()).length;
  const overLimit = length > MAX_SUMMARY_LENGTH;

  return (
    <div className="space-y-1.5">
      <div className="flex items-center justify-between gap-2">
        <label htmlFor={inputId} className="font-medium" style={labelStyle}>
          简介
          <RequiredMark />
        </label>
        <span
          className="tabular-nums"
          style={{ color: overLimit ? token.colorError : token.colorTextTertiary }}
        >
          {length} / {MAX_SUMMARY_LENGTH} 字
        </span>
      </div>
      <Input.TextArea
        id={inputId}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        placeholder="用一句话说明该概念的定义、核心机制或适用场景"
        disabled={disabled}
        rows={2}
        data-testid={testId}
      />
    </div>
  );
}

export function KeyPointsEditor({
  items,
  onChange,
  disabled,
  hideLabel = false,
  testIdPrefix = "keypoint",
}: {
  items: string[];
  onChange: (next: string[]) => void;
  disabled?: boolean;
  hideLabel?: boolean;
  testIdPrefix?: string;
}) {
  const labelStyle = useFieldLabelStyle();
  const mutedStyle = useMutedStyle();
  const slotIdsRef = useRef<string[]>([]);
  while (slotIdsRef.current.length < items.length) slotIdsRef.current.push(nextRowId("kp"));
  slotIdsRef.current.length = items.length;
  const canAdd = items.length < MAX_KEY_POINTS && !disabled;
  const removePoint = (index: number) => {
    if (items.length <= 1) {
      onChange([""]);
      return;
    }
    slotIdsRef.current.splice(index, 1);
    onChange(items.filter((_, i) => i !== index));
  };

  return (
    <div className="space-y-2">
      {!hideLabel ? (
        <div className="flex items-center justify-between gap-2">
          <div className="font-medium" style={labelStyle}>
            核心要点
            <span className="ml-2 font-normal tabular-nums" style={mutedStyle}>
              （{MIN_KEY_POINTS}–{MAX_KEY_POINTS} 条，选填）
            </span>
          </div>
          {!disabled ? (
            <Tooltip title="添加要点" trigger={["hover", "focus"]}>
              <Button
                size="small"
                aria-label="添加要点"
                icon={<Plus />}
                onClick={() => {
                  slotIdsRef.current.push(nextRowId("kp"));
                  onChange([...items, ""]);
                }}
                disabled={!canAdd}
                data-testid={`btn-add-${testIdPrefix}`}
              />
            </Tooltip>
          ) : null}
        </div>
      ) : null}

      <div className="space-y-2">
        {items.map((point, index) => (
          <div
            key={slotIdsRef.current[index] ?? `${testIdPrefix}-slot`}
            className="flex items-center gap-2"
          >
            <span className="w-5 shrink-0 text-right tabular-nums" style={mutedStyle} aria-hidden>
              {index + 1}.
            </span>
            <Input
              value={point}
              onChange={(e) => {
                const next = [...items];
                next[index] = e.target.value;
                onChange(next);
              }}
              placeholder="输入一条简明的核心结论或实践要点"
              disabled={disabled}
              data-testid={`${testIdPrefix}-input-${index}`}
            />
            {!disabled ? (
              <Button
                type="text"
                size="small"
                icon={<Trash2 />}
                onClick={() => removePoint(index)}
                aria-label={`删除第 ${index + 1} 条要点`}
                data-testid={`btn-remove-${testIdPrefix}-${index}`}
              />
            ) : null}
          </div>
        ))}
      </div>
    </div>
  );
}

export function ChipListEditor({
  label,
  items,
  onChange,
  placeholder,
  addButtonLabel,
  disabled,
  suggestedItems,
  suggestionLabel = "推荐",
  testIdPrefix,
}: {
  label?: string;
  items: string[];
  onChange: (next: string[]) => void;
  placeholder: string;
  addButtonLabel: string;
  disabled?: boolean;
  suggestedItems?: string[];
  suggestionLabel?: string;
  testIdPrefix: string;
}) {
  const labelStyle = useFieldLabelStyle();
  const mutedStyle = useMutedStyle();
  const [draft, setDraft] = useState("");
  const remainingSuggestions = (suggestedItems ?? []).filter((s) => s.trim() && !items.includes(s));

  const addItem = () => {
    const trimmed = draft.trim();
    if (trimmed && !items.includes(trimmed)) onChange([...items, trimmed]);
    setDraft("");
  };
  const removeChip = (item: string) => onChange(items.filter((x) => x !== item));

  return (
    <div className="space-y-2">
      {label ? (
        <div className="font-medium" style={labelStyle}>
          {label}
        </div>
      ) : null}
      {items.length > 0 ? (
        <div className="flex flex-wrap gap-1.5">
          {items.map((item) => (
            <Tag
              key={item}
              closable={!disabled}
              onClose={(e) => {
                e.preventDefault();
                removeChip(item);
              }}
              closeIcon={
                <button
                  type="button"
                  aria-label={`移除 ${item}`}
                  data-testid={`btn-remove-${testIdPrefix}-${item}`}
                  onClick={(e) => {
                    e.stopPropagation();
                    removeChip(item);
                  }}
                  className="cursor-pointer border-0 bg-transparent p-0"
                >
                  <X aria-hidden="true" />
                </button>
              }
              style={{ marginInlineEnd: 0 }}
            >
              {item}
            </Tag>
          ))}
        </div>
      ) : (
        <div style={mutedStyle}>暂无</div>
      )}
      {!disabled ? (
        <div className="flex items-center gap-1.5">
          <Input
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            onPressEnter={(e) => {
              e.preventDefault();
              addItem();
            }}
            placeholder={placeholder}
            data-testid={`${testIdPrefix}-input`}
          />
          <Tooltip title={addButtonLabel} trigger={["hover", "focus"]}>
            <Button
              size="small"
              aria-label={addButtonLabel}
              icon={<Plus />}
              onClick={addItem}
              disabled={!draft.trim()}
              data-testid={`btn-add-${testIdPrefix}`}
            />
          </Tooltip>
        </div>
      ) : null}
      {!disabled && remainingSuggestions.length > 0 ? (
        <div
          className="flex flex-wrap items-center gap-1.5 pt-0.5"
          data-testid={`${testIdPrefix}-suggestions`}
        >
          <span style={mutedStyle}>{suggestionLabel}：</span>
          {remainingSuggestions.map((item) => (
            <Button
              key={item}
              type="dashed"
              size="small"
              onClick={() => !items.includes(item) && onChange([...items, item])}
              data-testid={`btn-suggest-${testIdPrefix}-${item}`}
            >
              {item}
            </Button>
          ))}
        </div>
      ) : null}
    </div>
  );
}

export function PropertiesEditor({
  rows,
  onChange,
  disabled,
  hideLabel = false,
  suggestedKeys,
  testIdPrefix = "property",
}: {
  rows: PropertyRow[];
  onChange: (next: PropertyRow[]) => void;
  disabled?: boolean;
  hideLabel?: boolean;
  suggestedKeys?: ReadonlyArray<string>;
  testIdPrefix?: string;
}) {
  const labelStyle = useFieldLabelStyle();
  const mutedStyle = useMutedStyle();
  const { token } = theme.useToken();
  const keyOptions = (suggestedKeys ?? [])
    .map((k) => k.trim())
    .filter(Boolean)
    .map((value) => ({ value }));
  const usedKeys = new Set(rows.map((r) => r.key.trim()).filter(Boolean));
  const remainingSuggested = keyOptions.map((o) => o.value).filter((k) => !usedKeys.has(k));

  const updateRow = (index: number, patch: Partial<PropertyRow>) => {
    const next = [...rows];
    const current = next[index];
    if (current) {
      next[index] = { ...current, ...patch };
      onChange(next);
    }
  };

  return (
    <div className="space-y-2">
      {!hideLabel ? (
        <div className="flex items-center justify-between gap-2">
          <div className="font-medium" style={labelStyle}>
            自由属性
            <span className="ml-2 font-normal" style={mutedStyle}>
              （选填，属性名唯一）
            </span>
          </div>
          {!disabled ? (
            <Tooltip title="添加属性" trigger={["hover", "focus"]}>
              <Button
                size="small"
                aria-label="添加属性"
                icon={<Plus />}
                onClick={() => onChange([...rows, { id: nextRowId("prop"), key: "", value: "" }])}
                data-testid={`btn-add-${testIdPrefix}`}
              />
            </Tooltip>
          ) : null}
        </div>
      ) : null}

      {rows.length === 0 ? (
        <div
          className="rounded-[6px] px-3 py-2.5"
          style={{
            color: token.colorTextTertiary,
            background: token.colorFillQuaternary,
            border: `1px solid ${token.colorBorderSecondary}`,
          }}
        >
          暂无自由属性
        </div>
      ) : (
        <div className="space-y-2">
          {rows.map((row, index) => (
            <div key={row.id} className="grid grid-cols-[1fr_1.4fr_auto] items-center gap-2">
              <AutoComplete
                value={row.key}
                options={keyOptions}
                filterOption
                onChange={(val) => updateRow(index, { key: val })}
                placeholder="属性名，如：通信协议"
                disabled={disabled}
                data-testid={`${testIdPrefix}-key-${index}`}
              />
              <Input
                value={row.value}
                onChange={(e) => updateRow(index, { value: e.target.value })}
                placeholder="属性值，如：TCP"
                disabled={disabled}
                data-testid={`${testIdPrefix}-value-${index}`}
              />
              {!disabled ? (
                <Button
                  type="text"
                  size="small"
                  icon={<Trash2 />}
                  onClick={() => onChange(rows.filter((r) => r.id !== row.id))}
                  aria-label="删除属性"
                  data-testid={`btn-remove-${testIdPrefix}-${index}`}
                />
              ) : null}
            </div>
          ))}
        </div>
      )}

      {!disabled && remainingSuggested.length > 0 ? (
        <div
          className="flex flex-wrap items-center gap-1.5 pt-0.5"
          data-testid={`${testIdPrefix}-suggestions`}
        >
          <span style={mutedStyle}>推荐属性：</span>
          {remainingSuggested.map((key) => (
            <Button
              key={key}
              type="dashed"
              size="small"
              onClick={() => onChange([...rows, { id: nextRowId("prop"), key, value: "" }])}
              data-testid={`btn-suggest-${testIdPrefix}-${key}`}
            >
              {key}
            </Button>
          ))}
        </div>
      ) : null}
    </div>
  );
}
