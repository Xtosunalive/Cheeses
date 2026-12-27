import { type ReactNode, createContext, useContext } from "react";
import { createPortal } from "react-dom";

interface MergedSubNavContextValue {
  hasProvider: boolean;
  hostEl: HTMLDivElement | null;
  collapsed: boolean;
}

const MergedSubNavContext = createContext<MergedSubNavContextValue>({
  hasProvider: false,
  hostEl: null,
  collapsed: false,
});

export interface MergedSubNavHostProviderProps {
  hostEl: HTMLDivElement | null;
  collapsed: boolean;
  children: ReactNode;
}

/**
 * 合并侧栏二级导航宿主上下文（v3.13 W2）：
 * 单一挂载点（`AppSideNav` 内 `merged-subnav-host`）与折叠状态供当前激活工作区 Portal 接入；
 * 无外层宿主（如独立组件单测）时由 `MergedSubNavPortal` 回落渲染 `fallback`。
 */
export function MergedSubNavHostProvider({
  hostEl,
  collapsed,
  children,
}: MergedSubNavHostProviderProps) {
  return (
    <MergedSubNavContext.Provider value={{ hasProvider: true, hostEl, collapsed }}>
      {children}
    </MergedSubNavContext.Provider>
  );
}

export interface MergedSubNavPortalProps {
  children: ReactNode;
  fallback: ReactNode;
}

/**
 * 将当前工作区的二级导航以单实例 Portal 投递至合并侧栏宿主：
 * - `!hasProvider`：渲染 `fallback`，保证独立渲染与单测 100% 兼容；
 * - `hasProvider && !hostEl`：返回 `null` 等待 ref commit，避免首帧回退 `fallback` 触发重挂；
 * - `hasProvider && hostEl`：始终投递 `children` 至 `hostEl`（由宿主 `hidden={collapsed}` 控制收起隐藏），保持单实例不卸载。
 */
export function MergedSubNavPortal({ children, fallback }: MergedSubNavPortalProps) {
  const { hasProvider, hostEl } = useContext(MergedSubNavContext);
  if (!hasProvider) {
    return <>{fallback}</>;
  }
  if (!hostEl) {
    return null;
  }
  return createPortal(children, hostEl);
}

/** 当前是否处于合并侧栏二级宿主上下文内，便于子侧栏隐藏固定外宽与重复折叠按钮。 */
export function useIsMergedSubNav(): boolean {
  return useContext(MergedSubNavContext).hasProvider;
}
