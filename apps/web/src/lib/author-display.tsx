import { apiClient } from "@/lib/api-client";
import { useOptionalAuth } from "@/lib/auth-context";
import { queryKeys } from "@/lib/query-keys";
import { toast } from "@/lib/toast";
import type { DuplicateWarning, OrgUser } from "@cheeses/shared";
import { useQuery } from "@tanstack/react-query";
import { useCallback, useMemo } from "react";

/**
 * 部门+角色同名异人消歧单源（v2.0 M18 / R18 / AC-R18-01 / 剧本 21 ②）：
 * - 唯一数据源是 `GET /api/org/users`（全登录可读，组织通讯录一源四用），客户端联表
 *   `user_id → 姓名（部门 · 角色）`，绝不复制组织数据、绝不提供手填部门/角色输入
 *   （零人物软模板填表红线）；
 * - 缺部门或角色时逐段退化（`姓名（部门）` / `姓名（角色）` / `姓名`）；组织数据不可用
 *   或人员查不到时返回 null，由调用方退化为既有展示（绝不伪造部门/角色）。
 */

/** 纯格式化：`姓名（部门 · 角色）`，缺段逐级退化。供既有组织数据在手的调用方直接复用。 */
export function formatAuthorDisplay(
  user: Pick<OrgUser, "name" | "department_name" | "role_title">,
): string {
  const department = user.department_name?.trim() ?? "";
  const role = user.role_title?.trim() ?? "";
  if (department && role) return `${user.name}（${department} · ${role}）`;
  if (department) return `${user.name}（${department}）`;
  if (role) return `${user.name}（${role}）`;
  return user.name;
}

export interface AuthorDisplayLookup {
  /**
   * 按 user_id 解析消歧展示文案；不可解析（未登录完成 / 组织数据缺失 / 未知人员 /
   * id 为空）返回 null，调用方退化为既有展示。
   */
  displayAuthor: (userId: string | null | undefined) => string | null;
}

/**
 * 消歧联表 Hook：与仓内数据获取惯例一致（react-query + `queryKeys.orgUsers` 共享缓存，
 * 60s staleTime 与 DocumentAuthorSection 既有取数对齐）。仅在已完成登录后启用查询；
 * 组件测试未挂 `AuthProvider` 时自然禁用、退化为既有展示，零额外桩成本。
 */
export function useAuthorDisplay(): AuthorDisplayLookup {
  const auth = useOptionalAuth();
  const orgUsersQuery = useQuery({
    queryKey: queryKeys.orgUsers,
    queryFn: apiClient.listOrgUsers,
    enabled: Boolean(auth?.status?.authenticated),
    staleTime: 60_000,
  });

  const userById = useMemo(() => {
    const map = new Map<string, OrgUser>();
    for (const user of orgUsersQuery.data?.users ?? []) {
      map.set(user.user_id, user);
    }
    return map;
  }, [orgUsersQuery.data]);

  const displayAuthor = useCallback(
    (userId: string | null | undefined): string | null => {
      if (!userId) return null;
      const user = userById.get(userId);
      return user ? formatAuthorDisplay(user) : null;
    },
    [userById],
  );

  return { displayAuthor };
}

/**
 * 划词/新建撞名消歧提示（v2.0 M18 / R18 / 剧本 21 ②）：消费 VAL-01 同名 200 放行时
 * 服务端随附的 `duplicate_warning`（DuplicateConceptNotice[]，`owner_user_id` /
 * `created_by_user_id` 消歧锚点），联表 org/users 弹「「李明」作者：李明（研发部 ·
 * 架构师）vs 李明（财务部 · 会计）」形态警告；锚点缺失的条目按「作者待数据」诚实留白。
 * 走仓内既有 toast 告警通道（创建成功即跳转，弹窗态内联提示无法驻留），绝不伪造作者。
 */
export function notifyDuplicateWarningAuthors(
  warning: DuplicateWarning,
  displayAuthor: (userId: string | null | undefined) => string | null,
): void {
  const notices = warning.existing_concepts;
  if (notices.length === 0) return;
  const labels = notices.slice(0, 4).map((notice) => {
    const author = displayAuthor(notice.owner_user_id ?? notice.created_by_user_id);
    return author ? `「${notice.name}」作者：${author}` : `「${notice.name}」作者待数据`;
  });
  const suffix = notices.length > 4 ? ` 等 ${notices.length} 个` : "";
  toast.warning(`库内已有同名或别名重合概念${suffix}：${labels.join(" vs ")}`);
}
