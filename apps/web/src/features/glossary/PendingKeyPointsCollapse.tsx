import { Button, Collapse, Tooltip } from "antd";
import { Plus } from "lucide-react";
import { useEffect, useState } from "react";
import { KeyPointsEditor } from "./ConceptFormFields";

interface PendingKeyPointsCollapseProps {
  items: string[];
  onChange: (items: string[]) => void;
  addTestId: string;
}

export function PendingKeyPointsCollapse({
  items,
  onChange,
  addTestId,
}: PendingKeyPointsCollapseProps) {
  const [expanded, setExpanded] = useState(false);
  const hasKeyPointContent = items.some((item) => item.trim());

  useEffect(() => {
    if (hasKeyPointContent) {
      setExpanded(true);
    }
  }, [hasKeyPointContent]);

  return (
    <Collapse
      ghost
      size="small"
      activeKey={expanded ? ["key-points"] : []}
      onChange={(activeKeys) => {
        setExpanded(activeKeys.includes("key-points"));
      }}
      items={[
        {
          key: "key-points",
          label: <span data-testid="pending-key-points-collapse">核心要点（选填）</span>,
          children: (
            <div className="space-y-2">
              <div className="flex justify-end">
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
              </div>
              <KeyPointsEditor
                items={items}
                onChange={onChange}
                hideLabel
                testIdPrefix="keypoint"
              />
            </div>
          ),
        },
      ]}
    />
  );
}
