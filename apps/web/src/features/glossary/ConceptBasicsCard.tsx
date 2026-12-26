import { DetailSectionLabel } from "@/components/shell/DetailPrimitives";
import type { ConceptTypeDef } from "@cheeses/shared";
import { Input } from "antd";
import { ChipListEditor, SummaryField } from "./ConceptFormFields";
import { ConceptTypeSelectField } from "./ConceptTypeField";
import { RequiredMark, useFieldLabelStyle } from "./conceptFieldShared";

export interface ConceptBasicsCardProps {
  nameInputId: string;
  name: string;
  onNameChange: (next: string) => void;
  nameTestId: string;
  summary: string;
  onSummaryChange: (next: string) => void;
  summaryTestId: string;
  summaryGenerating?: boolean;
  showRegenerateSummary?: boolean;
  onRegenerateSummary?: () => void;
  summaryRegenerateTestId?: string;
  conceptType?: string | undefined;
  onConceptTypeChange?: (next: string | undefined) => void;
  conceptTypes?: ReadonlyArray<ConceptTypeDef>;
  conceptTypeTestId?: string;
  aliases: string[];
  onAliasesChange: (next: string[]) => void;
  aliasTestIdPrefix: string;
  showTagEditor: boolean;
  tags: string[];
  onTagsChange: (next: string[]) => void;
  tagTestIdPrefix: string;
  suggestedTags?: string[];
  tagSuggestionLabel?: string;
  disabled?: boolean;
}

/** 名称与简介文档流表单节（ADR-084 去卡化，与概念详情阅读态 / 编辑态同构）。 */
export function ConceptBasicsCard({
  nameInputId,
  name,
  onNameChange,
  nameTestId,
  summary,
  onSummaryChange,
  summaryTestId,
  summaryGenerating,
  showRegenerateSummary,
  onRegenerateSummary,
  summaryRegenerateTestId,
  conceptType,
  onConceptTypeChange,
  conceptTypes,
  conceptTypeTestId,
  aliases,
  onAliasesChange,
  aliasTestIdPrefix,
  showTagEditor,
  tags,
  onTagsChange,
  tagTestIdPrefix,
  suggestedTags,
  tagSuggestionLabel,
  disabled,
}: ConceptBasicsCardProps) {
  const labelStyle = useFieldLabelStyle();

  return (
    <section className="space-y-4">
      <DetailSectionLabel label="名称与简介" />
      <div className="space-y-4">
        <div className="space-y-1.5">
          <label htmlFor={nameInputId} className="block font-medium" style={labelStyle}>
            概念名称
            <RequiredMark />
          </label>
          <Input
            id={nameInputId}
            value={name}
            onChange={(e) => onNameChange(e.target.value)}
            disabled={disabled}
            data-testid={nameTestId}
          />
        </div>

        <SummaryField
          value={summary}
          onChange={onSummaryChange}
          disabled={disabled}
          testId={summaryTestId}
          generating={summaryGenerating}
          showRegenerate={showRegenerateSummary}
          onRegenerate={onRegenerateSummary}
          regenerateTestId={summaryRegenerateTestId}
        />

        {onConceptTypeChange ? (
          <ConceptTypeSelectField
            value={conceptType}
            onChange={onConceptTypeChange}
            conceptTypes={conceptTypes ?? []}
            disabled={disabled}
            testId={conceptTypeTestId}
          />
        ) : null}

        <ChipListEditor
          label="别名"
          items={aliases}
          onChange={onAliasesChange}
          placeholder="输入别名后回车"
          addButtonLabel="别名"
          disabled={disabled}
          testIdPrefix={aliasTestIdPrefix}
        />

        {showTagEditor ? (
          <ChipListEditor
            label="标签"
            items={tags}
            onChange={onTagsChange}
            placeholder="输入标签后回车"
            addButtonLabel="标签"
            disabled={disabled}
            suggestedItems={suggestedTags}
            suggestionLabel={tagSuggestionLabel}
            testIdPrefix={tagTestIdPrefix}
          />
        ) : null}
      </div>
    </section>
  );
}
