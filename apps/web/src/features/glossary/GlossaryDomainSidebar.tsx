import { DOMAIN_COLOR_HEX } from "@/lib/antd-theme";
import { DEFAULT_DOMAIN_ID, type Domain } from "@cheeses/shared";
import { Badge, Button, Divider, Typography, theme } from "antd";
import { BookOpen, Clock, Folder, Inbox, Plus } from "lucide-react";

export type GlossaryScope =
  | { kind: "all" }
  | { kind: "pending" }
  | { kind: "unassigned" }
  | { kind: "domain"; domainId: string };

export interface GlossaryDomainSidebarProps {
  domains: readonly Domain[];
  scope: GlossaryScope;
  pendingCount: number;
  isOwner: boolean;
  onSelectScope: (next: GlossaryScope) => void;
  onCreateDomain: () => void;
}

/**
 * 概念库左域树（ADR-090）：
 * - 固定视图项：`全部概念` / `待我处理 (N)` / `未归域`
 * - 全部自定义知识域列表（`data-testid="glossary-domain-item"`, `data-domain-id={domain.id}`）
 * - Owner 可点击「新建域」打开 CreateZoneModal
 */
export function GlossaryDomainSidebar({
  domains,
  scope,
  pendingCount,
  isOwner,
  onSelectScope,
  onCreateDomain,
}: GlossaryDomainSidebarProps) {
  const { token } = theme.useToken();
  const customDomains = domains.filter((d) => d.id !== DEFAULT_DOMAIN_ID);

  const renderRow = (opts: {
    key: string;
    label: string;
    active: boolean;
    icon: React.ReactNode;
    testId: string;
    domainId?: string;
    trailing?: React.ReactNode;
    onClick: () => void;
  }) => (
    <button
      key={opts.key}
      type="button"
      onClick={opts.onClick}
      data-testid={opts.testId}
      data-domain-id={opts.domainId}
      aria-current={opts.active ? "page" : undefined}
      className="flex w-full cursor-pointer items-center justify-between gap-2 rounded-lg border-0 px-2.5 py-1.5 text-left transition-colors"
      style={{
        background: opts.active ? token.colorPrimaryBg : "transparent",
        color: opts.active ? token.colorPrimary : token.colorText,
        fontWeight: opts.active ? 500 : 400,
      }}
    >
      <span className="flex min-w-0 items-center gap-2">
        <span className="flex shrink-0 items-center justify-center" aria-hidden="true">
          {opts.icon}
        </span>
        <span className="truncate">{opts.label}</span>
      </span>
      {opts.trailing}
    </button>
  );

  return (
    <aside
      aria-label="知识域导航"
      data-testid="glossary-domain-sidebar"
      className="flex h-full w-[228px] shrink-0 flex-col overflow-y-auto px-2.5 py-3"
      style={{
        background: token.colorBgLayout,
        borderRight: `1px solid ${token.colorBorderSecondary}`,
      }}
    >
      <div className="space-y-0.5">
        {renderRow({
          key: "all",
          label: "全部概念",
          active: scope.kind === "all",
          icon: <BookOpen />,
          testId: "glossary-tree-all",
          onClick: () => onSelectScope({ kind: "all" }),
        })}
        {renderRow({
          key: "pending",
          label: "待我处理",
          active: scope.kind === "pending",
          icon: <Clock />,
          testId: "glossary-tree-pending",
          trailing:
            pendingCount > 0 ? (
              <Badge count={pendingCount} size="small" overflowCount={99} />
            ) : null,
          onClick: () => onSelectScope({ kind: "pending" }),
        })}
        {renderRow({
          key: "unassigned",
          label: "未归域",
          active: scope.kind === "unassigned",
          icon: <Inbox />,
          testId: "glossary-tree-unassigned",
          onClick: () => onSelectScope({ kind: "unassigned" }),
        })}
      </div>

      <Divider className="my-2.5!" />

      <div className="mb-1.5 flex items-center justify-between px-2">
        <Typography.Text type="secondary" className="micro font-medium">
          知识域（{customDomains.length}）
        </Typography.Text>
        {isOwner ? (
          <Button
            type="text"
            size="small"
            icon={<Plus />}
            aria-label="新建知识域"
            onClick={onCreateDomain}
            data-testid="btn-create-domain"
          />
        ) : null}
      </div>

      <div className="space-y-0.5">
        {customDomains.length === 0 ? (
          <div className="px-2 py-2">
            <Typography.Text type="secondary" className="micro">
              暂无自定义知识域
            </Typography.Text>
          </div>
        ) : (
          customDomains.map((domain) =>
            renderRow({
              key: domain.id,
              label: domain.name,
              active: scope.kind === "domain" && scope.domainId === domain.id,
              icon: (
                <span
                  className="inline-flex items-center gap-1.5"
                  style={{ color: DOMAIN_COLOR_HEX[domain.color] }}
                >
                  <Folder />
                </span>
              ),
              testId: "glossary-domain-item",
              domainId: domain.id,
              onClick: () => onSelectScope({ kind: "domain", domainId: domain.id }),
            }),
          )
        )}
      </div>
    </aside>
  );
}
