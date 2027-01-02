import { ManageLibrariesModal } from "@/components/shell/ManageLibrariesModal";
import { apiClient, getExpectedLibraryId, setExpectedLibraryId } from "@/lib/api-client";
import { queryKeys } from "@/lib/query-keys";
import { useUnsavedExitGuard } from "@/lib/unsaved-guard";
import { useLibraryActivation } from "@/lib/use-library-activation";
import { useQuery } from "@tanstack/react-query";
import { Button, Dropdown, type MenuProps, Tooltip, Typography } from "antd";
import { Check, ChevronDown, Settings2 } from "lucide-react";
import { useEffect, useState } from "react";

export interface LibrarySwitcherProps {
  libraryName?: string;
  onLibrarySwitched?: () => void;
  manageOpenRequest?: number;
}

const MANAGE_LIBRARIES_KEY = "__manage_libraries__";

/**
 * 顶栏知识库切换器（下拉快速切库 + 管理知识库弹窗入口）：
 * - 切库前经由 `useUnsavedExitGuard().confirmLeaveThrough` 拦截未保存修改；
 * - 切库成功后通过 `useLibraryActivation` 递增代际计数、清空旧库查询缓存并重拉认证态。
 */
export function LibrarySwitcher({
  libraryName,
  onLibrarySwitched,
  manageOpenRequest,
}: LibrarySwitcherProps) {
  const { confirmLeaveThrough } = useUnsavedExitGuard();

  const [manageOpen, setManageOpen] = useState(false);
  const [focusRegisterInput, setFocusRegisterInput] = useState(false);
  const [dropdownOpen, setDropdownOpen] = useState(false);

  const { switchingId, switchLibrary } = useLibraryActivation({
    onActivated: () => {
      setManageOpen(false);
      setFocusRegisterInput(false);
      onLibrarySwitched?.();
    },
  });

  const librariesQuery = useQuery({
    queryKey: queryKeys.libraries,
    queryFn: () =>
      apiClient.listLibraries?.() ?? Promise.resolve({ active_library_id: null, libraries: [] }),
  });

  const libraries = librariesQuery.data?.libraries ?? [];
  const activeId = librariesQuery.data?.active_library_id ?? null;
  const activeLibrary = libraries.find((lib) => lib.id === activeId) ?? null;
  const displayLabel = activeLibrary?.display_name ?? libraryName ?? "";

  useEffect(() => {
    if (activeId && getExpectedLibraryId() === null) {
      setExpectedLibraryId(activeId);
    }
  }, [activeId]);

  useEffect(() => {
    if (manageOpenRequest && manageOpenRequest > 0) {
      setFocusRegisterInput(true);
      setManageOpen(true);
    }
  }, [manageOpenRequest]);

  // 静态测试或无注册表数据时，延续原顶栏对默认库名 "cheeses" 的去重约定
  if (
    librariesQuery.data === undefined &&
    (!displayLabel || displayLabel.trim().toLowerCase() === "cheeses")
  ) {
    return null;
  }

  const handleRequestSwitch = (id: string) => {
    if (id === activeId || switchingId !== null) {
      return;
    }
    confirmLeaveThrough(() => {
      void switchLibrary(id);
    });
  };

  const menuItems: MenuProps["items"] = [
    ...libraries.map((lib) => {
      const isActive = lib.id === activeId;
      return {
        key: lib.id,
        label: (
          <div
            className="flex max-w-64 min-w-0 items-center justify-between gap-3"
            data-testid={`library-option-${lib.id}`}
          >
            <div className="flex min-w-0 flex-1 flex-col">
              <Typography.Text ellipsis className="min-w-0">
                {lib.display_name}
              </Typography.Text>
              <Typography.Text type="secondary" ellipsis className="min-w-0">
                {lib.root_path}
              </Typography.Text>
            </div>
            {isActive ? <Check className="shrink-0" aria-hidden="true" /> : null}
          </div>
        ),
      };
    }),
    ...(libraries.length > 0 ? [{ type: "divider" as const }] : []),
    {
      key: MANAGE_LIBRARIES_KEY,
      icon: <Settings2 aria-hidden="true" />,
      label: <span data-testid="open-manage-libraries">管理知识库</span>,
    },
  ];

  const handleMenuClick: MenuProps["onClick"] = ({ key }) => {
    if (key === MANAGE_LIBRARIES_KEY) {
      setFocusRegisterInput(false);
      setManageOpen(true);
      return;
    }
    handleRequestSwitch(key);
  };

  const triggerTooltip = activeLibrary
    ? `${displayLabel}（${activeLibrary.root_path}）`
    : displayLabel || "选择知识库";

  return (
    <>
      <Dropdown
        menu={{ items: menuItems, onClick: handleMenuClick }}
        trigger={["click"]}
        open={dropdownOpen}
        onOpenChange={setDropdownOpen}
      >
        <Tooltip
          title={triggerTooltip}
          trigger={["hover", "focus"]}
          open={dropdownOpen ? false : undefined}
        >
          <Button
            type="text"
            size="small"
            loading={switchingId !== null}
            className="max-w-44 min-w-0 shrink-0"
            data-testid="library-switcher-trigger"
          >
            <span className="flex min-w-0 items-center gap-1">
              <Typography.Text ellipsis className="min-w-0">
                {displayLabel || "选择知识库"}
              </Typography.Text>
              <ChevronDown className="shrink-0" aria-hidden="true" />
            </span>
          </Button>
        </Tooltip>
      </Dropdown>

      <ManageLibrariesModal
        open={manageOpen}
        onClose={() => {
          setManageOpen(false);
          setFocusRegisterInput(false);
        }}
        onSwitchLibrary={handleRequestSwitch}
        onLibraryActivated={onLibrarySwitched}
        switchingId={switchingId}
        focusRegisterInput={focusRegisterInput}
      />
    </>
  );
}
