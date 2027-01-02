import type { ConceptStatusFilter } from "@cheeses/shared";
import { Button, Empty, Typography } from "antd";

/**
 * 概念列表空状态（v3.5 M32 / ADR-110，UI-CHECKLIST #19 诚实四态之「真空」）。
 * 三种形态（组卡 / 紧凑列表 / 表格）共用，严格区分「真空」「筛选无结果」与
 * 「待确认候选不在本页处理」；空态文字按钮属 #9 白名单，不新增写通道。
 */
export type ConceptEmptyVariant = "vacant" | "filtered" | "pending-elsewhere";

export interface ConceptEmptyStateProps {
  variant: ConceptEmptyVariant;
  /** 真空态所属作用域名；省略即「全部概念」。 */
  scopeLabel?: string;
  onCreateConcept?: () => void;
  onGoPending?: () => void;
  onResetFilters?: () => void;
  onGoSearch?: () => void;
  onTryDemo?: () => void;
  tryingDemo?: boolean;
  /** 表格视图沿用既有重置按钮锚点。 */
  resetButtonTestId?: string;
}

const DESCRIPTIONS: Record<ConceptEmptyVariant, (scopeLabel?: string) => string> = {
  vacant: (scopeLabel) => (scopeLabel ? `「${scopeLabel}」暂无概念` : "概念库暂无概念"),
  filtered: () => "没有符合当前筛选条件的概念",
  "pending-elsewhere": () => "待确认候选统一在「待我处理」处理",
};

/** 由列表状态推导空态形态：自定义域的「待确认」页签恒空（ADR-095 口径），优先指向「待我处理」。 */
export function resolveConceptEmptyVariant(input: {
  totalCount: number;
  status: ConceptStatusFilter;
  hasTag: boolean;
  hasQuery: boolean;
  inCustomDomain: boolean;
}): ConceptEmptyVariant {
  if (input.inCustomDomain && input.status === "pending") return "pending-elsewhere";
  if (input.totalCount === 0 && input.status === "all" && !input.hasTag && !input.hasQuery) {
    return "vacant";
  }
  return "filtered";
}

function WholeLibraryVacantCard({
  onGoSearch,
  onTryDemo,
  tryingDemo,
  onGoPending,
}: {
  onGoSearch?: () => void;
  onTryDemo?: () => void;
  tryingDemo?: boolean;
  onGoPending?: () => void;
}) {
  return (
    <div className="flex items-center justify-center py-4" data-testid="concept-empty-vacant">
      <div className="w-full max-w-[480px] text-center">
        <Empty
          image={Empty.PRESENTED_IMAGE_SIMPLE}
          description={
            <div className="space-y-2">
              <Typography.Title level={4} className="m-0!">
                暂无概念卡片
              </Typography.Title>
              <Typography.Paragraph type="secondary" className="mb-0!">
                当前目录未包含 [[双链]]，全文搜索、行号定位与 AI
                助手查询不受影响。在搜索结果中点「存为概念」即可添加到这里。
              </Typography.Paragraph>
            </div>
          }
        >
          <div className="flex flex-wrap items-center justify-center gap-2 pt-2">
            {onGoSearch ? (
              <Button type="primary" onClick={onGoSearch} data-testid="btn-empty-go-search">
                去搜索并存第一条
              </Button>
            ) : null}
            {onTryDemo ? (
              <Button onClick={onTryDemo} loading={tryingDemo} data-testid="btn-empty-try-demo">
                查看示例笔记
              </Button>
            ) : null}
            {onGoPending ? (
              <Button onClick={onGoPending} data-testid="btn-empty-go-pending">
                去待我处理
              </Button>
            ) : null}
          </div>
        </Empty>
      </div>
    </div>
  );
}

export function ConceptEmptyState({
  variant,
  scopeLabel,
  onCreateConcept,
  onGoPending,
  onResetFilters,
  onGoSearch,
  onTryDemo,
  tryingDemo,
  resetButtonTestId,
}: ConceptEmptyStateProps) {
  if (variant === "vacant" && !scopeLabel && (onGoSearch || onTryDemo)) {
    return (
      <WholeLibraryVacantCard
        onGoSearch={onGoSearch}
        onTryDemo={onTryDemo}
        tryingDemo={tryingDemo}
        onGoPending={onGoPending}
      />
    );
  }

  const actions: React.ReactNode[] = [];
  if (variant === "vacant" && onCreateConcept) {
    actions.push(
      <Button
        key="create"
        size="small"
        onClick={onCreateConcept}
        data-testid="btn-empty-create-concept"
      >
        新建概念
      </Button>,
    );
  }
  if ((variant === "vacant" || variant === "pending-elsewhere") && onGoPending) {
    actions.push(
      <Button key="pending" size="small" onClick={onGoPending} data-testid="btn-empty-go-pending">
        去待我处理
      </Button>,
    );
  }
  if (variant === "filtered" && onResetFilters) {
    actions.push(
      <Button
        key="reset"
        size="small"
        onClick={onResetFilters}
        data-testid={resetButtonTestId ?? "btn-empty-reset-filters"}
      >
        重置筛选
      </Button>,
    );
  }

  return (
    <Empty description={DESCRIPTIONS[variant](scopeLabel)} data-testid={`concept-empty-${variant}`}>
      {actions.length > 0 ? (
        <div className="flex items-center justify-center gap-2">{actions}</div>
      ) : null}
    </Empty>
  );
}
