import { Button, Card, Tooltip } from "antd";
import { Plus } from "lucide-react";
import { KeyPointsEditor, PropertiesEditor, type PropertyRow } from "./ConceptFormFields";
import { RequiredMark, useMutedStyle } from "./conceptFieldShared";

/** 核心要点 Card wrapper shared by concept editors. */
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
  const mutedStyle = useMutedStyle();

  return (
    <Card
      size="small"
      title={
        <span>
          核心要点
          <RequiredMark />
          <span className="ml-2 font-normal tabular-nums" style={mutedStyle}>
            （1–5 条）
          </span>
        </span>
      }
      extra={
        !disabled ? (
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
        ) : null
      }
    >
      <KeyPointsEditor
        items={items}
        onChange={onChange}
        disabled={disabled}
        hideLabel
        testIdPrefix="keypoint"
      />
    </Card>
  );
}

/** 自由属性 Card wrapper shared by concept editors. */
export function PropertiesCard({
  rows,
  onChange,
  disabled,
  addTestId,
}: {
  rows: PropertyRow[];
  onChange: (next: PropertyRow[]) => void;
  disabled?: boolean;
  addTestId: string;
}) {
  const mutedStyle = useMutedStyle();

  return (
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
      extra={
        !disabled ? (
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
        ) : null
      }
    >
      <PropertiesEditor
        rows={rows}
        onChange={onChange}
        disabled={disabled}
        hideLabel
        testIdPrefix="property"
      />
    </Card>
  );
}
