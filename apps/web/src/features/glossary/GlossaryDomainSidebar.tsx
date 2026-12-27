import { useIsMergedSubNav } from "@/components/shell/MergedSubNavContext";
import { DOMAIN_COLOR_HEX } from "@/lib/antd-theme";
import { DEFAULT_DOMAIN_ID, type Domain } from "@cheeses/shared";
import { Badge, Button, Divider, Typography, theme } from "antd";
import { BookA, BookOpen, Clock, Folder, Plus, Shapes } from "lucide-react";

export type GlossaryScope =
  | { kind: "all" }
  | { kind: "pending" }
  | { kind: "domain"; domainId: string };

export interface GlossaryDomainSidebarProps {
  domains: readonly Domain[];
  scope: GlossaryScope;
  pendingCount: number;
  /** v3.5 M32：「全部概念」总数（复用工作区已有的概念计数查询，零新增请求）；未返回时不渲染。 */
  allCount?: number;
  isOwner: boolean;
  onSelectScope: (next: GlossaryScope) => void;
  onCreateDomain: () => void;
  /** v3.5 M32：全库配置入口（概念类型 / 别名词典），三个作用域位置一致；权限在抽屉内沿用既有 Owner 判定。 */
  onOpenConceptTypes: () => void;
  onOpenAliasGlossary: () => void;
  embedded?: boolean;
}

function SidebarCount({ value, testId }: { value: number; testId: string }) {
  const { token } = theme.useToken();
  return (
    <span className="tabular-nums" style={{ color: token.colorTextTertiary }} data-testid={testId}>
      {value}
    </span>
  );
}

/**
 * 概念库左域树（ADR-090）：
 * - 上半组「全局视图」：`全部概念` / `待我处理 (N)`（`ADR-095`：撤「未归域」入口，未归域候选并入待我处理）；
 * - 知识域列表：自定义知识域按注册序 + 默认知识域恒沉底（`ADR-095`，对齐契约 07 §4.1 线框；
 *   `data-testid="glossary-domain-item"`, `data-domain-id={domain.id}`），Owner 可点「新建域」；
 * - 底部（v3.5 M32 / ADR-110 ①）：分割线隔出全库配置入口「概念类型 / 别名词典」——两者是库级
 *   Schema 而非当前列表的操作，沉底后在三个作用域下位置一致；不设分组标题。
 */
export function GlossaryDomainSidebar({
  domains,
  scope,
  pendingCount,
  allCount,
  isOwner,
  onSelectScope,
  onCreateDomain,
  onOpenConceptTypes,
  onOpenAliasGlossary,
  embedded,
}: GlossaryDomainSidebarProps) {
  const { token } = theme.useToken();
  const isMergedSubNav = useIsMergedSubNav();
  const isEmbedded = embedded ?? isMergedSubNav;
  const customDomains = domains.filter((d) => d.id !== DEFAULT_DOMAIN_ID);
  const defaultDomain = domains.find((d) => d.id === DEFAULT_DOMAIN_ID);
  const treeDomains = defaultDomain ? [...customDomains, defaultDomain] : customDomains;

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
      className={`flex h-full flex-col overflow-y-auto ${
        isEmbedded ? "w-full px-0.5 py-1" : "w-[228px] shrink-0 px-2.5 py-3"
      }`}
      style={
        isEmbedded
          ? { background: "transparent" }
          : {
              background: token.colorBgLayout,
              borderRight: `1px solid ${token.colorBorderSecondary}`,
            }
      }
    >
      <div className="mb-1.5 px-2">
        <Typography.Text type="secondary" className="micro font-medium">
          全局视图
        </Typography.Text>
      </div>
      <div className="space-y-0.5">
        {renderRow({
          key: "all",
          label: "全部概念",
          active: scope.kind === "all",
          icon: <BookOpen />,
          testId: "glossary-tree-all",
          trailing:
            allCount === undefined ? null : (
              <SidebarCount value={allCount} testId="glossary-all-count" />
            ),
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
      </div>

      <Divider className="my-2.5!" />

      <div className="mb-1.5 flex items-center justify-between px-2">
        <Typography.Text type="secondary" className="micro font-medium">
          知识域 {treeDomains.length}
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
        {treeDomains.length === 0 ? (
          <div className="px-2 py-2">
            <Typography.Text type="secondary" className="micro">
              暂无自定义知识域
            </Typography.Text>
          </div>
        ) : (
          treeDomains.map((domain) =>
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

      <div className="mt-auto pt-1" data-testid="glossary-library-config">
        <Divider className="my-2.5!" />
        <div className="space-y-0.5">
          {renderRow({
            key: "concept-types",
            label: "概念类型",
            active: false,
            icon: <Shapes />,
            testId: "btn-open-concept-types-drawer",
            onClick: onOpenConceptTypes,
          })}
          {renderRow({
            key: "alias-glossary",
            label: "别名词典",
            active: false,
            icon: <BookA />,
            testId: "btn-open-alias-glossary-drawer",
            onClick: onOpenAliasGlossary,
          })}
        </div>
      </div>
    </aside>
  );
}
