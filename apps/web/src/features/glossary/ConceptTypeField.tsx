import { apiClient } from "@/lib/api-client";
import type { ConceptTypeDef } from "@cheeses/shared";
import { useQuery } from "@tanstack/react-query";
import { Select } from "antd";
import { useFieldLabelStyle } from "./conceptFieldShared";

/**
 * 读取已注册概念类型（v3.0 M24 / VAL-13）。
 * 旧库无类型或请求异常时安全降级为空列表，不阻断概念新建与编辑。
 */
export function useConceptTypesQuery(enabled = true) {
  return useQuery({
    queryKey: ["ontology-concept-types"],
    queryFn: async () => {
      if (typeof apiClient.listConceptTypes !== "function") {
        return { items: [], ontology_version: 1 };
      }
      try {
        return await apiClient.listConceptTypes();
      } catch {
        return { items: [], ontology_version: 1 };
      }
    },
    enabled,
    staleTime: 30_000,
    retry: false,
  });
}

export interface ConceptTypeSelectFieldProps {
  value: string | undefined;
  onChange: (next: string | undefined) => void;
  conceptTypes: ReadonlyArray<ConceptTypeDef>;
  disabled?: boolean;
  testId?: string;
}

/** 可选概念类型下拉选择器（省略即未分类；选择后驱动自由属性推荐键名提示）。 */
export function ConceptTypeSelectField({
  value,
  onChange,
  conceptTypes,
  disabled = false,
  testId = "concept-type-select",
}: ConceptTypeSelectFieldProps) {
  const labelStyle = useFieldLabelStyle();

  return (
    <div className="space-y-1.5">
      <div className="font-medium" style={labelStyle}>
        概念类型
      </div>
      <Select<string>
        allowClear
        className="w-full"
        value={value}
        onChange={(val) => onChange(val ?? undefined)}
        disabled={disabled}
        placeholder="未分类"
        notFoundContent="暂无已注册类型"
        options={conceptTypes.map((item) => ({
          value: item.key,
          label: item.label,
        }))}
        aria-label="概念类型"
        data-testid={testId}
      />
    </div>
  );
}
