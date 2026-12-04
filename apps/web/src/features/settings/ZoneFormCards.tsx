import { QueryErrorState } from "@/components/shell/QueryErrorState";
import { DOMAIN_COLOR_HEX } from "@/lib/antd-theme";
import { DOMAIN_COLORS, type DocumentTreeNode, type DomainColor } from "@cheeses/shared";
import { Card, Collapse, Input, Select, Spin, Tag, Typography, theme } from "antd";
import { ZoneDocTreePicker } from "./ZoneDocTreePicker";

export interface ZoneDraft {
  name: string;
  description: string;
  color: DomainColor;
  matchTags: string[];
  conceptIds: string[];
  linkedDocIds: string[];
  linkedDirPrefixes: string[];
}

export interface ZoneFormCardsProps {
  isDefault: boolean;
  draft: ZoneDraft;
  onPatchDraft: (patch: Partial<ZoneDraft>) => void;
  conceptOptions: Array<{ value: string; label: string; searchText: string }>;
  defaultFallbackConceptNames: readonly string[];
  conceptsLoading: boolean;
  tree: readonly DocumentTreeNode[];
  treeLoading: boolean;
  treeError: unknown;
  onRetryTree: () => void;
  onOpenDocument: (documentId: string) => void;
}

/** 知识域详情页表单分区（基本信息卡 + 关联知识范围卡），保持 `ZoneDetailPage.tsx` ≤ 400 行。 */
export function ZoneFormCards({
  isDefault,
  draft,
  onPatchDraft,
  conceptOptions,
  defaultFallbackConceptNames,
  conceptsLoading,
  tree,
  treeLoading,
  treeError,
  onRetryTree,
  onOpenDocument,
}: ZoneFormCardsProps) {
  const { token } = theme.useToken();

  return (
    <>
      <Card size="small" title="基本信息">
        <div className="space-y-3">
          <div className="space-y-1">
            <Typography.Text strong>
              名称 <span style={{ color: token.colorError }}>*</span>
            </Typography.Text>
            <Input
              value={draft.name}
              onChange={(e) => onPatchDraft({ name: e.target.value })}
              placeholder="如：工程笔记"
              aria-label="知识域名称"
              data-testid="name-input"
            />
          </div>

          <div className="space-y-1">
            <Typography.Text strong>知识域色</Typography.Text>
            <div className="flex items-center gap-2 pt-1">
              {DOMAIN_COLORS.map((c) => (
                <button
                  key={c}
                  type="button"
                  aria-label={`知识域色：${c}`}
                  aria-pressed={draft.color === c}
                  onClick={() => onPatchDraft({ color: c })}
                  className="h-6 w-6 cursor-pointer rounded-full border-0"
                  style={{
                    background: DOMAIN_COLOR_HEX[c],
                    outline: draft.color === c ? `2px solid ${token.colorPrimary}` : "none",
                    outlineOffset: 2,
                  }}
                  data-testid={`color-option-${c}`}
                />
              ))}
            </div>
          </div>

          <div className="space-y-1">
            <Typography.Text strong>简介</Typography.Text>
            <Input.TextArea
              value={draft.description}
              onChange={(e) => onPatchDraft({ description: e.target.value })}
              placeholder="一句话描述该知识空间的用途"
              rows={2}
              aria-label="知识域简介"
              data-testid="description-input"
            />
          </div>
        </div>
      </Card>

      <Card size="small" title="关联知识范围">
        <div className="space-y-4">
          <div className="space-y-1">
            <Typography.Text strong>按标签关联（匹配概念标签与原文标签）</Typography.Text>
            <Select
              mode="tags"
              value={draft.matchTags}
              onChange={(values) => onPatchDraft({ matchTags: values })}
              placeholder="输入标签后按回车，如：架构"
              style={{ width: "100%" }}
              aria-label="关联标签"
              open={false}
              tokenSeparators={[","]}
              data-testid="match-tags-select"
            />
          </div>

          <div className="space-y-1.5">
            <Typography.Text strong>按概念直接归属</Typography.Text>
            {isDefault ? (
              <div
                className="space-y-2 rounded-lg px-3 py-2.5"
                style={{
                  background: token.colorFillQuaternary,
                  border: `1px solid ${token.colorBorderSecondary}`,
                }}
                data-testid="default-zone-concepts-readonly"
              >
                <Typography.Paragraph className="mb-0!" type="secondary">
                  默认知识域自动兜底所有未归入其他自定义知识域的概念（当前共{" "}
                  {defaultFallbackConceptNames.length}{" "}
                  个）。如需按主题划分归属，请新建自定义知识域并在其中选择概念。
                </Typography.Paragraph>
                {defaultFallbackConceptNames.length > 0 ? (
                  <Collapse
                    size="small"
                    ghost
                    defaultActiveKey={[]}
                    items={[
                      {
                        key: "fallback-concepts",
                        // Z-08: the count stays in the description above; the collapse
                        // header no longer repeats it.
                        label: "查看当前兜底概念",
                        children: (
                          <div className="flex max-h-[160px] flex-wrap gap-1.5 overflow-y-auto pt-1">
                            {defaultFallbackConceptNames.map((name) => (
                              <Tag key={name} style={{ marginInlineEnd: 0 }}>
                                {name}
                              </Tag>
                            ))}
                          </div>
                        ),
                      },
                    ]}
                  />
                ) : null}
              </div>
            ) : (
              <Select
                mode="multiple"
                maxTagCount="responsive"
                value={draft.conceptIds}
                onChange={(values) => onPatchDraft({ conceptIds: values })}
                placeholder="选择已确认概念"
                style={{ width: "100%" }}
                optionFilterProp="searchText"
                aria-label="关联已确认概念"
                options={conceptOptions}
                loading={conceptsLoading}
                data-testid="linked-concepts-select"
              />
            )}
          </div>

          <Collapse
            size="small"
            defaultActiveKey={[]}
            items={[
              {
                key: "linked-tree",
                label: "关联文档与目录（可选，非物理互斥）",
                extra:
                  draft.linkedDocIds.length + draft.linkedDirPrefixes.length > 0 ? (
                    <Typography.Text type="secondary" className="text-xs">
                      已选 {draft.linkedDirPrefixes.length} 个目录、{draft.linkedDocIds.length}{" "}
                      篇文档
                    </Typography.Text>
                  ) : undefined,
                children: treeLoading ? (
                  <div className="flex justify-center py-6">
                    <Spin size="small" />
                  </div>
                ) : treeError ? (
                  <QueryErrorState error={treeError} onRetry={onRetryTree} compact />
                ) : (
                  <ZoneDocTreePicker
                    tree={tree}
                    linkedDocIds={draft.linkedDocIds}
                    linkedDirPrefixes={draft.linkedDirPrefixes}
                    onChange={({ linkedDocIds, linkedDirPrefixes }) =>
                      onPatchDraft({ linkedDocIds, linkedDirPrefixes })
                    }
                    onOpenDocument={onOpenDocument}
                  />
                ),
              },
            ]}
          />
        </div>
      </Card>
    </>
  );
}
