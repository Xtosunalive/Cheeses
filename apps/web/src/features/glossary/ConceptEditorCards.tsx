import { DetailSectionLabel } from "@/components/shell/DetailPrimitives";
import { Button, Tooltip } from "antd";
import { Plus } from "lucide-react";
import { KeyPointsEditor, PropertiesEditor, type PropertyRow } from "./ConceptFormFields";

/** 核心要点文档流表单节（ADR-084 去卡化）。 */
export function KeyPointsCard({
  items,
  onChange,
  disabled,
  addTestId,
}: {
  items: string[];
  onChange: (next: string[]) => void;
  disabled?: boolean;
  addTestId: string;
}) {
  return (
    <section className="space-y-3">
      <div className="flex items-center justify-between gap-2">
        <DetailSectionLabel label="核心要点" meta="0–5 条（选填）" />
        {!disabled ? (
          <Tooltip title="添加要点" trigger={["hover", "focus"]}>
            <Button
              size="small"
              aria-label="添加要点"
              icon={<Plus />}
              onClick={() => onChange([...items, ""])}
              disabled={items.length >= 5}
              data-testid={addTestId}
            />
          </Tooltip>
        ) : null}
      </div>
      <KeyPointsEditor
        items={items}
        onChange={onChange}
        disabled={disabled}
        hideLabel
        testIdPrefix="keypoint"
      />
    </section>
  );
}

/** 自由属性文档流表单节（ADR-084 去卡化）。 */
export function PropertiesCard({
  rows,
  onChange,
  disabled,
  suggestedKeys,
  addTestId,
}: {
  rows: PropertyRow[];
  onChange: (next: PropertyRow[]) => void;
  disabled?: boolean;
  suggestedKeys?: ReadonlyArray<string>;
  addTestId: string;
}) {
  return (
    <section className="space-y-3">
      <div className="flex items-center justify-between gap-2">
        <DetailSectionLabel label="自由属性" meta="选填，属性名唯一" />
        {!disabled ? (
          <Tooltip title="添加属性" trigger={["hover", "focus"]}>
            <Button
              size="small"
              aria-label="添加属性"
              icon={<Plus />}
              onClick={() =>
                onChange([...rows, { id: `prop-${Date.now()}-${rows.length}`, key: "", value: "" }])
              }
              data-testid={addTestId}
            />
          </Tooltip>
        ) : null}
      </div>
      <PropertiesEditor
        rows={rows}
        onChange={onChange}
        disabled={disabled}
        hideLabel
        suggestedKeys={suggestedKeys}
        testIdPrefix="property"
      />
    </section>
  );
}
