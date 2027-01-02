import type { ConceptTypeDef } from "@cheeses/shared";
import { Collapse, Select, Typography, theme } from "antd";
import {
  ChipListEditor,
  KeyPointsEditor,
  PropertiesEditor,
  type PropertyRow,
} from "./ConceptFormFields";

export interface CreateConceptOptionalFieldsProps {
  conceptType: string | undefined;
  onConceptTypeChange: (next: string | undefined) => void;
  conceptTypes: ReadonlyArray<ConceptTypeDef>;
  domainIds: string[];
  onDomainIdsChange: (next: string[]) => void;
  domains: ReadonlyArray<{ readonly id: string; readonly name: string }>;
  keyPoints: string[];
  onKeyPointsChange: (next: string[]) => void;
  aliases: string[];
  onAliasesChange: (next: string[]) => void;
  tags: string[];
  onTagsChange: (next: string[]) => void;
  propertyRows: PropertyRow[];
  onPropertyRowsChange: (next: PropertyRow[]) => void;
  suggestedPropertyKeys: ReadonlyArray<string>;
  collapsedByDefault: boolean;
}

/**
 * 新建概念对话框的选填字段折叠组（概念类型、所属知识域、核心要点、别名、标签、自由属性）。
 * 划词/搜索摘录快速捕获场景默认折叠，常规全量新建保持展开以兼容现有工作流。
 */
export function CreateConceptOptionalFields({
  conceptType,
  onConceptTypeChange,
  conceptTypes,
  domainIds,
  onDomainIdsChange,
  domains,
  keyPoints,
  onKeyPointsChange,
  aliases,
  onAliasesChange,
  tags,
  onTagsChange,
  propertyRows,
  onPropertyRowsChange,
  suggestedPropertyKeys,
  collapsedByDefault,
}: CreateConceptOptionalFieldsProps) {
  const { token } = theme.useToken();

  return (
    <Collapse
      key={collapsedByDefault ? "collapsed" : "expanded"}
      size="small"
      defaultActiveKey={collapsedByDefault ? [] : ["more"]}
      items={[
        {
          key: "more",
          label: "更多选项（选填）",
          extra: (
            <Typography.Text type="secondary" className="micro">
              类型、知识域、要点、别名、标签与属性
            </Typography.Text>
          ),
          children: (
            <div className="space-y-4">
              <div className="space-y-1.5">
                <div className="font-medium" style={{ color: token.colorTextSecondary }}>
                  概念类型
                </div>
                <Select<string>
                  allowClear
                  className="w-full"
                  value={conceptType}
                  onChange={(val) => onConceptTypeChange(val ?? undefined)}
                  placeholder="未分类"
                  notFoundContent="暂无已注册类型"
                  options={conceptTypes.map((item) => ({
                    value: item.key,
                    label: item.label,
                  }))}
                  aria-label="概念类型"
                  data-testid="create-concept-type-select"
                />
              </div>

              <div className="space-y-1.5">
                <div className="font-medium" style={{ color: token.colorTextSecondary }}>
                  所属知识域
                </div>
                <Select
                  mode="multiple"
                  className="w-full"
                  value={domainIds}
                  onChange={onDomainIdsChange}
                  placeholder="选择所属知识域（选填，不选则归入默认域）"
                  options={domains.map((d) => ({
                    value: d.id,
                    label: d.name,
                  }))}
                  data-testid="create-concept-domains-select"
                />
              </div>

              <KeyPointsEditor
                items={keyPoints}
                onChange={onKeyPointsChange}
                testIdPrefix="create-keypoint"
              />

              <div className="grid grid-cols-1 gap-4 pt-1 sm:grid-cols-2">
                <ChipListEditor
                  label="别名"
                  items={aliases}
                  onChange={onAliasesChange}
                  placeholder="输入别名后回车"
                  addButtonLabel="别名"
                  testIdPrefix="create-alias"
                />

                <ChipListEditor
                  label="标签"
                  items={tags}
                  onChange={onTagsChange}
                  placeholder="输入标签后回车"
                  addButtonLabel="标签"
                  testIdPrefix="create-tag"
                />
              </div>

              <PropertiesEditor
                rows={propertyRows}
                onChange={onPropertyRowsChange}
                suggestedKeys={suggestedPropertyKeys}
                testIdPrefix="create-property"
              />
            </div>
          ),
        },
      ]}
    />
  );
}
