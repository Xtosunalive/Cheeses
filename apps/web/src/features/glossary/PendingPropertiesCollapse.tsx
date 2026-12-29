import { Button, Collapse, Tooltip } from "antd";
import { Plus } from "lucide-react";
import { useEffect, useState } from "react";
import { PropertiesEditor, type PropertyRow } from "./ConceptFormFields";

interface PendingPropertiesCollapseProps {
  rows: PropertyRow[];
  onChange: (rows: PropertyRow[]) => void;
  suggestedKeys: string[];
  addTestId: string;
}

export function PendingPropertiesCollapse({
  rows,
  onChange,
  suggestedKeys,
  addTestId,
}: PendingPropertiesCollapseProps) {
  const [expanded, setExpanded] = useState(false);
  const hasPropertyContent =
    rows.some((row) => row.key.trim() || row.value.trim()) || suggestedKeys.length > 0;

  useEffect(() => {
    if (hasPropertyContent) {
      setExpanded(true);
    }
  }, [hasPropertyContent]);

  return (
    <Collapse
      ghost
      size="small"
      activeKey={expanded ? ["properties"] : []}
      onChange={(activeKeys) => {
        setExpanded(activeKeys.includes("properties"));
      }}
      items={[
        {
          key: "properties",
          label: <span data-testid="pending-properties-collapse">自由属性（选填）</span>,
          children: (
            <div className="space-y-2">
              <div className="flex justify-end">
                <Tooltip title="添加属性" trigger={["hover", "focus"]}>
                  <Button
                    size="small"
                    aria-label="添加属性"
                    icon={<Plus />}
                    onClick={() =>
                      onChange([
                        ...rows,
                        { id: `prop-${Date.now()}-${rows.length}`, key: "", value: "" },
                      ])
                    }
                    data-testid={addTestId}
                  />
                </Tooltip>
              </div>
              <PropertiesEditor
                rows={rows}
                onChange={onChange}
                hideLabel
                suggestedKeys={suggestedKeys}
              />
            </div>
          ),
        },
      ]}
    />
  );
}
