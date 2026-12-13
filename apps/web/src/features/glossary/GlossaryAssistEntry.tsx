import { apiClient } from "@/lib/api-client";
import { useQuery } from "@tanstack/react-query";
import { Button, Dropdown, type MenuProps, theme } from "antd";
import { ChevronDown } from "lucide-react";
import { useState } from "react";
import { CleanupListDrawer } from "./CleanupListDrawer";
import { DedupeCandidatesDrawer } from "./DedupeCandidatesDrawer";
import { RelationSuggestionsDrawer } from "./RelationSuggestionsDrawer";

export interface GlossaryAssistEntryProps {
  /** 域工作区内打开时限定扫描范围（缺省全库）。 */
  domainId?: string;
  /** 清理清单「去处理」直达概念详情。 */
  onOpenCertified?: (conceptId: string) => void;
  /** 建图建议证据 `L{n}` 行下钻（v3.1 返工轮 2，App 层路由 source-detail + line）。 */
  onOpenDocument?: (documentId: string, lineNo?: number) => void;
}

/** 菜单行右侧的副文案区；多段并排、零中点分隔（UI-CHECKLIST #16）。 */
function MenuHint({ children }: { children: React.ReactNode }) {
  return <span className="flex items-center gap-2">{children}</span>;
}

/**
 * 副文案文字：12px 微缩字档（全站字阶最小档，Rule 7 封口）+ 三级文字色——主题里最淡的
 * 可读档（对比度达标），与页签 / 侧栏计数同一灰度，只作辅助说明、不与菜单项争视觉权重。
 */
function MenuHintText({
  children,
  className,
  testId,
}: {
  children: React.ReactNode;
  className?: string;
  testId?: string;
}) {
  const { token } = theme.useToken();
  return (
    <span
      className={className ? `micro ${className}` : "micro"}
      style={{ color: token.colorTextTertiary }}
      data-testid={testId}
    >
      {children}
    </span>
  );
}

/**
 * 概念库胶囊工具条右侧的治理入口。v3.5 M32（ADR-110 ①）按作用域分层：
 * 概念类型 / 别名词典（全库配置）移至左侧二级栏底部，本入口只剩三项按需治理任务，
 * 收进「治理 ▾」下拉。折叠态 0 待处理角标——去重 / 建图仍只在打开面板时触发扫描
 * （守 AC-R3-11）；清理清单计数仅在菜单展开时查询（与抽屉共用缓存，失败不伪装 0）。
 * 工具是确定性的：命名与文案不使用「智能」，不出现向量 / 置信度 / 相似度等表述。
 */
export function GlossaryAssistEntry({
  domainId,
  onOpenCertified,
  onOpenDocument,
}: GlossaryAssistEntryProps) {
  const [menuOpen, setMenuOpen] = useState(false);
  const [dedupeOpen, setDedupeOpen] = useState(false);
  const [relationOpen, setRelationOpen] = useState(false);
  const [cleanupOpen, setCleanupOpen] = useState(false);
  const inDomain = Boolean(domainId);

  const cleanupQuery = useQuery({
    queryKey: ["assist-cleanup-list"],
    queryFn: () => apiClient.fetchCleanupList(),
    enabled: menuOpen,
    staleTime: 30_000,
  });

  const openByKey: Record<string, () => void> = {
    dedupe: () => setDedupeOpen(true),
    relation: () => setRelationOpen(true),
    cleanup: () => setCleanupOpen(true),
  };

  const scanHint = (
    <MenuHint>
      <MenuHintText>按需扫描</MenuHintText>
      {inDomain ? <MenuHintText>当前域</MenuHintText> : null}
    </MenuHint>
  );

  const menuItems: MenuProps["items"] = [
    {
      key: "dedupe",
      label: <span data-testid="btn-open-dedupe-drawer">去重候选</span>,
      extra: scanHint,
    },
    {
      key: "relation",
      label: <span data-testid="btn-open-relation-drawer">建图建议</span>,
      extra: scanHint,
    },
    {
      key: "cleanup",
      label: <span data-testid="btn-open-cleanup-drawer">清理清单</span>,
      // 清理清单接口只有全库口径：域内显式标「全库」，避免被误读为当前域
      extra: (
        <MenuHint>
          {inDomain ? <MenuHintText>全库</MenuHintText> : null}
          {cleanupQuery.isSuccess ? (
            <MenuHintText className="tabular-nums" testId="governance-cleanup-count">
              {cleanupQuery.data.total}
            </MenuHintText>
          ) : null}
        </MenuHint>
      ),
    },
  ];

  return (
    <>
      {/* 终验裁决 #64 硬伤 3：入口作为单一弹性单元参与外层排布，绝不折行跌落到第二行。 */}
      <div className="flex flex-nowrap items-center whitespace-nowrap">
        <Dropdown
          trigger={["click"]}
          // 入口贴在工具条右端：菜单右缘对齐触发器，左对齐会让菜单伸到内容栏之外
          placement="bottomRight"
          open={menuOpen}
          onOpenChange={setMenuOpen}
          menu={{ items: menuItems, onClick: ({ key }) => openByKey[key]?.() }}
        >
          <Button
            type="text"
            size="small"
            icon={<ChevronDown aria-hidden="true" />}
            iconPlacement="end"
            aria-label="治理"
            data-testid="btn-open-governance-menu"
          >
            治理
          </Button>
        </Dropdown>
      </div>
      <DedupeCandidatesDrawer
        open={dedupeOpen}
        onClose={() => setDedupeOpen(false)}
        domainId={domainId}
      />
      <RelationSuggestionsDrawer
        open={relationOpen}
        onClose={() => setRelationOpen(false)}
        domainId={domainId}
        onOpenDocument={onOpenDocument}
      />
      <CleanupListDrawer
        open={cleanupOpen}
        onClose={() => setCleanupOpen(false)}
        onOpenCertified={onOpenCertified ?? (() => undefined)}
      />
    </>
  );
}
