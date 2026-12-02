import { Badge } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { Input, Textarea } from "@/components/ui/Field";
import { CloseOutlined, DeleteOutlined, PlusOutlined } from "@ant-design/icons";
import {
  type ConceptProperties,
  MAX_KEY_POINTS,
  MAX_SUMMARY_LENGTH,
  MIN_KEY_POINTS,
  RESERVED_CONCEPT_KEY_SET,
} from "@cheeses/shared";
import { useId, useRef, useState } from "react";

export interface PropertyRow {
  id: string;
  key: string;
  value: string;
}

let rowCounter = 0;
export function nextRowId(prefix: string): string {
  rowCounter += 1;
  return `${prefix}-${rowCounter}`;
}

export function propertiesToRows(properties: ConceptProperties): PropertyRow[] {
  return Object.entries(properties).map(([key, value]) => ({
    id: nextRowId("prop"),
    key,
    value: String(value),
  }));
}

export function validateAndBuildConceptInput(input: {
  name: string;
  summary: string;
  keyPoints: string[];
  aliases: string[];
  tags: string[];
  propertyRows: PropertyRow[];
}):
  | {
      ok: true;
      data: {
        name: string;
        summary: string;
        key_points: string[];
        aliases: string[];
        tags: string[];
        properties: ConceptProperties;
      };
    }
  | { ok: false; error: string } {
  const name = input.name.trim();
  if (!name) {
    return { ok: false, error: "概念名称不能为空。" };
  }

  const summary = input.summary.trim();
  if (!summary) {
    return { ok: false, error: "简介不能为空。" };
  }
  if (Array.from(summary).length > MAX_SUMMARY_LENGTH) {
    return { ok: false, error: `简介不能超过 ${MAX_SUMMARY_LENGTH} 字。` };
  }

  const cleanedKeyPoints = input.keyPoints.map((p) => p.trim()).filter(Boolean);
  if (cleanedKeyPoints.length < MIN_KEY_POINTS) {
    return { ok: false, error: `请至少填写 ${MIN_KEY_POINTS} 条核心要点。` };
  }
  if (cleanedKeyPoints.length > MAX_KEY_POINTS) {
    return { ok: false, error: `核心要点最多填写 ${MAX_KEY_POINTS} 条。` };
  }

  const properties: ConceptProperties = {};
  const seenKeys = new Set<string>();
  for (const row of input.propertyRows) {
    const key = row.key.trim();
    const val = row.value.trim();
    if (!key && !val) continue;
    if (!key) {
      return { ok: false, error: "自由属性存在未填写名称的行，请补齐或删除。" };
    }
    if (RESERVED_CONCEPT_KEY_SET.has(key)) {
      return { ok: false, error: `属性名「${key}」为系统保留字段，请更换其他名称。` };
    }
    if (seenKeys.has(key)) {
      return { ok: false, error: `自由属性名「${key}」重复，请保持属性名唯一。` };
    }
    seenKeys.add(key);
    properties[key] = val;
  }

  const aliases = Array.from(new Set(input.aliases.map((a) => a.trim()).filter(Boolean)));
  const tags = Array.from(new Set(input.tags.map((t) => t.trim()).filter(Boolean)));

  return {
    ok: true,
    data: {
      name,
      summary,
      key_points: cleanedKeyPoints,
      aliases,
      tags,
      properties,
    },
  };
}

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
  const length = Array.from(value.trim()).length;
  const overLimit = length > MAX_SUMMARY_LENGTH;

  return (
    <div className="space-y-1.5">
      <div className="flex items-center justify-between gap-2">
        <label htmlFor={inputId} className="t-12 font-medium text-[var(--text-secondary)]">
          简介<span style={{ color: "var(--red-10)" }}> *</span>
        </label>
        <span
          className="t-12 tabular-nums"
          style={{ color: overLimit ? "var(--red-11)" : "var(--text-muted)" }}
        >
          {length} / {MAX_SUMMARY_LENGTH} 字
        </span>
      </div>
      <Textarea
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
  const slotIdsRef = useRef<string[]>([]);
  while (slotIdsRef.current.length < items.length) {
    slotIdsRef.current.push(nextRowId("kp"));
  }
  if (slotIdsRef.current.length > items.length) {
    slotIdsRef.current.length = items.length;
  }

  const canAdd = items.length < MAX_KEY_POINTS && !disabled;

  return (
    <div className="space-y-2">
      {!hideLabel ? (
        <div className="flex items-center justify-between gap-2">
          <div className="t-12 font-medium text-[var(--text-secondary)]">
            核心要点<span style={{ color: "var(--red-10)" }}> *</span>
            <span className="ml-2 font-normal text-[var(--text-muted)] tabular-nums">
              （{MIN_KEY_POINTS}–{MAX_KEY_POINTS} 条）
            </span>
          </div>
          {!disabled ? (
            <Button
              variant="secondary"
              size="sm"
              icon={<PlusOutlined />}
              onClick={() => {
                slotIdsRef.current.push(nextRowId("kp"));
                onChange([...items, ""]);
              }}
              disabled={!canAdd}
              data-testid={`btn-add-${testIdPrefix}`}
            >
              要点
            </Button>
          ) : null}
        </div>
      ) : null}

      <div className="space-y-2">
        {items.map((point, index) => {
          const slotId = slotIdsRef.current[index] ?? `${testIdPrefix}-slot`;
          return (
            <div key={slotId} className="flex items-center gap-2">
              <span className="w-5 shrink-0 text-right t-12 tabular-nums text-[var(--text-muted)]">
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
                  variant="ghost"
                  size="icon"
                  icon={<DeleteOutlined />}
                  onClick={() => {
                    if (items.length <= 1) {
                      onChange([""]);
                    } else {
                      slotIdsRef.current.splice(index, 1);
                      onChange(items.filter((_, i) => i !== index));
                    }
                  }}
                  aria-label={`删除第 ${index + 1} 条要点`}
                  data-testid={`btn-remove-${testIdPrefix}-${index}`}
                />
              ) : null}
            </div>
          );
        })}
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
  const [draft, setDraft] = useState("");
  const remainingSuggestions = (suggestedItems ?? []).filter((s) => s.trim() && !items.includes(s));

  const addItem = () => {
    const trimmed = draft.trim();
    if (!trimmed) return;
    if (!items.includes(trimmed)) {
      onChange([...items, trimmed]);
    }
    setDraft("");
  };

  return (
    <div className="space-y-2">
      {label ? <div className="t-12 font-medium text-[var(--text-secondary)]">{label}</div> : null}

      {items.length > 0 ? (
        <div className="flex flex-wrap gap-1.5">
          {items.map((item) => (
            <Badge key={item} tone="slate" className="pr-1">
              <span>{item}</span>
              {!disabled ? (
                <button
                  type="button"
                  onClick={() => onChange(items.filter((x) => x !== item))}
                  className="ml-0.5 rounded-[3px] p-0.5 hover:bg-[var(--surface-hover)] cursor-pointer bg-transparent border-0"
                  aria-label={`移除 ${item}`}
                  data-testid={`btn-remove-${testIdPrefix}-${item}`}
                >
                  <CloseOutlined className="text-[10px]" aria-hidden="true" />
                </button>
              ) : null}
            </Badge>
          ))}
        </div>
      ) : (
        <div className="t-12 text-[var(--text-muted)]">暂无</div>
      )}

      {!disabled ? (
        <div className="flex items-center gap-1.5">
          <Input
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                e.preventDefault();
                addItem();
              }
            }}
            placeholder={placeholder}
            data-testid={`${testIdPrefix}-input`}
          />
          <Button
            variant="secondary"
            size="sm"
            icon={<PlusOutlined />}
            onClick={addItem}
            disabled={!draft.trim()}
            data-testid={`btn-add-${testIdPrefix}`}
          >
            {addButtonLabel}
          </Button>
        </div>
      ) : null}

      {!disabled && remainingSuggestions.length > 0 ? (
        <div
          className="flex flex-wrap items-center gap-1.5 pt-0.5"
          data-testid={`${testIdPrefix}-suggestions`}
        >
          <span className="t-12 text-[var(--text-muted)]">{suggestionLabel}：</span>
          {remainingSuggestions.map((item) => (
            <button
              key={item}
              type="button"
              onClick={() => {
                if (!items.includes(item)) {
                  onChange([...items, item]);
                }
              }}
              className="inline-flex items-center gap-1 rounded-[4px] border-hairline bg-[var(--surface-panel)] hover:bg-[var(--accent-soft)] hover:text-[var(--accent-text)] hover:border-[var(--accent-border)] px-2 py-0.5 t-12 text-[var(--text-secondary)] transition-colors cursor-pointer"
              data-testid={`btn-suggest-${testIdPrefix}-${item}`}
            >
              <PlusOutlined className="text-[10px]" aria-hidden="true" />
              <span>{item}</span>
            </button>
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
  testIdPrefix = "property",
}: {
  rows: PropertyRow[];
  onChange: (next: PropertyRow[]) => void;
  disabled?: boolean;
  hideLabel?: boolean;
  testIdPrefix?: string;
}) {
  return (
    <div className="space-y-2">
      {!hideLabel ? (
        <div className="flex items-center justify-between gap-2">
          <div className="t-12 font-medium text-[var(--text-secondary)]">
            自由属性
            <span className="ml-2 font-normal text-[var(--text-muted)]">（选填，属性名唯一）</span>
          </div>
          {!disabled ? (
            <Button
              variant="secondary"
              size="sm"
              icon={<PlusOutlined />}
              onClick={() => onChange([...rows, { id: nextRowId("prop"), key: "", value: "" }])}
              data-testid={`btn-add-${testIdPrefix}`}
            >
              添加属性
            </Button>
          ) : null}
        </div>
      ) : null}

      {rows.length === 0 ? (
        <div className="rounded-[6px] border-hairline bg-[var(--surface-panel)] px-3 py-2.5 t-12 text-[var(--text-muted)]">
          暂无自由属性
        </div>
      ) : (
        <div className="space-y-2">
          {rows.map((row, index) => (
            <div key={row.id} className="grid grid-cols-[1fr_1.4fr_auto] items-center gap-2">
              <Input
                value={row.key}
                onChange={(e) => {
                  const next = [...rows];
                  next[index] = { ...row, key: e.target.value };
                  onChange(next);
                }}
                placeholder="属性名，如：通信协议"
                disabled={disabled}
                data-testid={`${testIdPrefix}-key-${index}`}
              />
              <Input
                value={row.value}
                onChange={(e) => {
                  const next = [...rows];
                  next[index] = { ...row, value: e.target.value };
                  onChange(next);
                }}
                placeholder="属性值，如：TCP"
                disabled={disabled}
                data-testid={`${testIdPrefix}-value-${index}`}
              />
              {!disabled ? (
                <Button
                  variant="ghost"
                  size="icon"
                  icon={<DeleteOutlined />}
                  onClick={() => onChange(rows.filter((r) => r.id !== row.id))}
                  aria-label="删除属性"
                  data-testid={`btn-remove-${testIdPrefix}-${index}`}
                />
              ) : null}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
