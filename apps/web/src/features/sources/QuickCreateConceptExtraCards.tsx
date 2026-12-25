import {
  KeyPointsEditor,
  PropertiesEditor,
  type PropertyRow,
  useDetailTileStyle,
} from "@/features/glossary";
import { formatLocatorLabel } from "@/lib/obsidian";
import { MAX_KEY_POINTS, MIN_KEY_POINTS } from "@cheeses/shared";
import { Button, Card, Tooltip, theme } from "antd";
import { Plus } from "lucide-react";

interface QuickCreateConceptExtraCardsProps {
  keyPoints: string[];
  onKeyPointsChange: (next: string[]) => void;
  propertyRows: PropertyRow[];
  onPropertyRowsChange: (next: PropertyRow[]) => void;
  suggestedPropertyKeys: ReadonlyArray<string>;
  relativePath: string;
  locator: string;
  excerpt: string;
}

export function QuickCreateConceptExtraCards({
  keyPoints,
  onKeyPointsChange,
  propertyRows,
  onPropertyRowsChange,
  suggestedPropertyKeys,
  relativePath,
  locator,
  excerpt,
}: QuickCreateConceptExtraCardsProps) {
  const { token } = theme.useToken();
  const tileStyle = useDetailTileStyle();

  return (
    <>
      <Card
        size="small"
        title={
          <span>
            核心要点
            <span
              className="ml-2 font-normal tabular-nums"
              style={{ color: token.colorTextTertiary }}
            >
              （{MIN_KEY_POINTS}–{MAX_KEY_POINTS} 条，选填）
            </span>
          </span>
        }
        extra={
          <Tooltip title="添加要点" trigger={["hover", "focus"]}>
            <Button
              size="small"
              aria-label="添加要点"
              icon={<Plus />}
              onClick={() => onKeyPointsChange([...keyPoints, ""])}
              disabled={keyPoints.length >= MAX_KEY_POINTS}
              data-testid="btn-add-quick-keypoint"
            />
          </Tooltip>
        }
      >
        <KeyPointsEditor
          items={keyPoints}
          onChange={onKeyPointsChange}
          hideLabel
          testIdPrefix="quick-keypoint"
        />
      </Card>

      <Card
        size="small"
        title={
          <span>
            自由属性
            <span className="ml-2 font-normal" style={{ color: token.colorTextTertiary }}>
              （选填，属性名唯一）
            </span>
          </span>
        }
        extra={
          <Tooltip title="添加属性" trigger={["hover", "focus"]}>
            <Button
              size="small"
              aria-label="添加属性"
              icon={<Plus />}
              onClick={() =>
                onPropertyRowsChange([
                  ...propertyRows,
                  { id: `prop-${Date.now()}-${propertyRows.length}`, key: "", value: "" },
                ])
              }
              data-testid="btn-add-quick-property"
            />
          </Tooltip>
        }
      >
        <PropertiesEditor
          rows={propertyRows}
          onChange={onPropertyRowsChange}
          hideLabel
          suggestedKeys={suggestedPropertyKeys}
          testIdPrefix="quick-property"
        />
      </Card>

      <Card
        size="small"
        title="自动绑定出处"
        extra={<span style={{ color: token.colorTextTertiary }}>只读溯源，不改原文</span>}
      >
        <div className="space-y-1.5 p-3" style={tileStyle}>
          <div className="flex items-center gap-2" style={{ color: token.colorTextSecondary }}>
            <span>{relativePath}</span>
            <span style={{ color: token.colorTextTertiary }}>{formatLocatorLabel(locator)}</span>
          </div>
          <p className="m-0" style={{ color: token.colorText }}>
            {excerpt}
          </p>
        </div>
      </Card>
    </>
  );
}
