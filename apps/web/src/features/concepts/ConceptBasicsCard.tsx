import { Card, Input, theme } from "antd";
import { ChipListEditor, SummaryField } from "./ConceptFormFields";
import { RequiredMark, useFieldLabelStyle } from "./conceptFieldShared";

export interface ConceptBasicsCardProps {
  nameInputId: string;
  name: string;
  onNameChange: (next: string) => void;
  nameTestId: string;
  summary: string;
  onSummaryChange: (next: string) => void;
  summaryTestId: string;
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

/** 基本信息 Card shared by pending / certified concept editors. */
export function ConceptBasicsCard({
  nameInputId,
  name,
  onNameChange,
  nameTestId,
  summary,
  onSummaryChange,
  summaryTestId,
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
  const { token } = theme.useToken();

  return (
    <Card size="small" title="基本信息与简介">
      <div className="space-y-4">
        <div className="space-y-1.5">
          <label htmlFor={nameInputId} className="t-12 block font-medium" style={labelStyle}>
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
        />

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
    </Card>
  );
}
