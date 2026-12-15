import { SidePanelSection } from "@/components/shell/SidePanel";
import type { DocumentDomainReason, DocumentResolvedDomain, Domain } from "@cheeses/shared";
import { Button, Checkbox, Popover, Tooltip, Typography, theme } from "antd";
import { Plus, X } from "lucide-react";

/** 逐域来源短词（契约 07 §三.9：挂载 / 目录 / 标签 / 概念 ↔ linked_doc / linked_dir / source_tag / concept_ref）。 */
const REASON_SHORT_LABEL: Record<DocumentDomainReason["kind"], string> = {
  linked_doc: "挂载",
  linked_dir: "目录",
  source_tag: "标签",
  concept_ref: "概念",
};

export interface DocumentDomainsSectionProps {
  /** 文档纯主题归属逐域条目（`GET /api/documents/:id#resolved_domains`，零命中为空数组）。 */
  resolvedDomains: DocumentResolvedDomain[];
  /** 全部自定义知识域（挂载浮层数据源，不含默认域；只读模式下可省略）。 */
  customDomains?: Domain[];
  /** 正在提交挂载/移出变更的域 ID（行内按钮与浮层勾选进入加载态）。 */
  domainTogglePendingId?: string | null;
  onOpenZone?: (zoneId: string) => void;
  /** 原地挂载/移出：仅写对应域 `linked_doc_ids`，零安全副作用（AC-R13-05）。 */
  onToggleDocumentDomain?: (domain: Domain, nextLinked: boolean) => void;
  /** 只读模式（如搜索页右侧预览）：隐藏挂载与移出动作，仅保留展示与跳转。 */
  readOnly?: boolean;
  /** v2.0 M18 增补（ADR-098）：文档侧栏轻量形态透传（撤厚卡边框改细分隔线）。 */
  variant?: "flush";
}

function isManuallyLinked(
  resolvedDomains: readonly DocumentResolvedDomain[],
  domainId: string,
): boolean {
  return resolvedDomains.some(
    (entry) =>
      entry.id === domainId && entry.reasons.some((reason) => reason.kind === "linked_doc"),
  );
}

function buildReasonsTooltip(entry: DocumentResolvedDomain): string {
  return entry.reasons
    .map((reason) => `${REASON_SHORT_LABEL[reason.kind]}：${reason.detail}`)
    .join("\n");
}

function MountDomainsPopoverContent({
  customDomains,
  resolvedDomains,
  pendingDomainId,
  onToggleDocumentDomain,
}: {
  customDomains: readonly Domain[];
  resolvedDomains: readonly DocumentResolvedDomain[];
  pendingDomainId: string | null;
  onToggleDocumentDomain: (domain: Domain, nextLinked: boolean) => void;
}) {
  if (customDomains.length === 0) {
    // 诚实空态：尚无自定义知识域时不给假清单，引导前往新建（契约 07 §三.9）
    return (
      <div className="max-w-[240px] space-y-1.5 py-1" data-testid="mount-domains-empty">
        <Typography.Text type="secondary" className="block">
          尚无自定义知识域
        </Typography.Text>
        <Button type="link" size="small" className="px-0!" href="#/glossary">
          前往新建知识域
        </Button>
      </div>
    );
  }

  return (
    <div className="flex max-h-[220px] w-[220px] flex-col items-start gap-2 overflow-y-auto py-1">
      {customDomains.map((domain) => (
        <Checkbox
          key={domain.id}
          checked={isManuallyLinked(resolvedDomains, domain.id)}
          disabled={pendingDomainId === domain.id}
          onChange={(e) => onToggleDocumentDomain(domain, e.target.checked)}
          data-testid={`mount-domain-checkbox-${domain.id}`}
        >
          {domain.name}
        </Checkbox>
      ))}
    </div>
  );
}

/**
 * 文档详情右侧 SidePanel「所属知识域」节（v1.3 ADR-073 / 契约 07 §三.9，AC-R13-05）：
 * 恒在紧凑节（316px 窄栏高度预算 60–90px）：每域一行 = 8px 域色点 + 域名（截断，点击跳
 * `#/settings/zones/:id`）+ 右侧来源短词 + 命中依据 Tooltip；仅来源含 `linked_doc` 的
 * 手工挂载行显移出钮，规则命中行绝不放假删除钮；无命中显单行「未归类」；节头右上 `+`
 * 纯图标挂载钮弹 `Popover + Checkbox` 多选浮层（仅自定义域，不含默认域）。
 */
export function DocumentDomainsSection({
  resolvedDomains,
  customDomains = [],
  domainTogglePendingId = null,
  onOpenZone,
  onToggleDocumentDomain,
  readOnly = false,
  variant,
}: DocumentDomainsSectionProps) {
  const { token } = theme.useToken();
  const canMutate = !readOnly && Boolean(onToggleDocumentDomain);

  return (
    <SidePanelSection
      title="所属知识域"
      count={resolvedDomains.length}
      testId="document-resolved-domains"
      variant={variant}
      extra={
        canMutate && onToggleDocumentDomain ? (
          <Popover
            trigger={["click"]}
            placement="bottomRight"
            content={
              <MountDomainsPopoverContent
                customDomains={customDomains}
                resolvedDomains={resolvedDomains}
                pendingDomainId={domainTogglePendingId}
                onToggleDocumentDomain={onToggleDocumentDomain}
              />
            }
          >
            <Tooltip title="挂载知识域" trigger={["hover", "focus"]}>
              <Button
                type="text"
                size="small"
                icon={<Plus />}
                aria-label="挂载知识域"
                data-testid="btn-mount-document-domain"
              />
            </Tooltip>
          </Popover>
        ) : undefined
      }
    >
      {resolvedDomains.length === 0 ? (
        <Typography.Text type="secondary" className="block" data-testid="document-domains-empty">
          未归类
        </Typography.Text>
      ) : (
        <div className="flex flex-col gap-0.5">
          {resolvedDomains.map((entry) => {
            const linkedDomain = customDomains.find((domain) => domain.id === entry.id);
            const manual = isManuallyLinked(resolvedDomains, entry.id);
            return (
              <div
                key={entry.id}
                className="flex min-h-6 items-center gap-1.5"
                data-testid="document-domain-row"
                data-domain-id={entry.id}
              >
                {onOpenZone ? (
                  <Tooltip title={`打开知识域「${entry.name}」`} trigger={["hover", "focus"]}>
                    <button
                      type="button"
                      onClick={() => onOpenZone(entry.id)}
                      className="min-w-0 flex-1 cursor-pointer truncate border-0 bg-transparent p-0 text-left hover:underline"
                      style={{ color: token.colorText }}
                    >
                      {entry.name}
                    </button>
                  </Tooltip>
                ) : (
                  <span className="min-w-0 flex-1 truncate" style={{ color: token.colorText }}>
                    {entry.name}
                  </span>
                )}
                {/* ADR-078 圆点语义收敛：域色点移除，来源短词改 12px 极浅灰圆角徽章 */}
                <Tooltip title={buildReasonsTooltip(entry)} trigger={["hover", "focus"]}>
                  <span
                    className="shrink-0 rounded-full px-1.5 micro leading-4"
                    style={{
                      background: token.colorFillQuaternary,
                      color: token.colorTextTertiary,
                    }}
                  >
                    {REASON_SHORT_LABEL[entry.reasons[0]!.kind]}
                  </span>
                </Tooltip>
                {/* 仅手工挂载行显移出钮；规则命中行零假删除钮（防误删规则命中归属） */}
                {canMutate && onToggleDocumentDomain && manual && linkedDomain ? (
                  <Tooltip title={`移出知识域「${entry.name}」`} trigger={["hover", "focus"]}>
                    <Button
                      type="text"
                      size="small"
                      icon={<X />}
                      aria-label={`移出知识域 ${entry.name}`}
                      disabled={domainTogglePendingId === entry.id}
                      onClick={() => onToggleDocumentDomain(linkedDomain, false)}
                      data-testid={`btn-unmount-document-domain-${entry.id}`}
                    />
                  </Tooltip>
                ) : null}
              </div>
            );
          })}
        </div>
      )}
    </SidePanelSection>
  );
}
