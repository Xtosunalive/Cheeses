import type { Locator, Page } from "@playwright/test";
import { expect, test } from "@playwright/test";
import { type IsolatedFullStackHandle, startIsolatedFullStack } from "./fixtures.js";

export type PrimaryViewName = "概念库" | "图谱" | "数据源";

/** 离开导航栏后的指针停靠点（视口中部），与各用例既有的移开鼠标坐标一致 */
const POINTER_REST = { x: 720, y: 400 } as const;

/**
 * 外壳接缝（ADR-045 NavRail）：主导航是 `<nav aria-label="主导航" data-testid="nav-rail">`，
 * 入口为 role="menuitem"；默认 48px 收起态入口常显（仅图标），悬停/键盘聚焦时浮层展开至 180px。
 */
export function navContainer(page: Page): Locator {
  return page.getByRole("navigation", { name: "主导航" });
}

export async function navigateToView(page: Page, viewName: PrimaryViewName): Promise<void> {
  const nav = navContainer(page);
  const candidate = nav.getByRole("menuitem", { name: viewName }).first();
  if (!(await candidate.isVisible())) {
    await nav.hover();
  }
  await expect(candidate).toBeVisible();
  await candidate.click();
  // 点击后指针若停在栏内，浮层会保持展开并遮住内容区左侧控件（如「仅看有改动」）；
  // 模拟用户移开鼠标离开导航栏，并等浮层收起后再交还用例
  await page.mouse.move(POINTER_REST.x, POINTER_REST.y);
  await expect(nav).toHaveAttribute("data-collapsed", "true");
}

/**
 * 0.2 分级轻通知：右上角自动消隐 Toast（出现即可，不断言持久）。
 * 取 `.last()`：多条 Toast 叠层时 DOM 顺序为旧→新，最新一条反馈在最下方。
 */
export function appToast(page: Page): Locator {
  return page.getByTestId("app-toast").last();
}

export function summaryInput(page: Page): Locator {
  return page.getByLabel(/简介/).or(page.getByPlaceholder(/简介/)).first();
}

export async function fillFirstKeyPoint(page: Page, value: string): Promise<void> {
  // 纯图标动词按钮（ADR-063）的 aria-label「添加要点」也会命中 getByLabel(/要点/)，
  // 这里把匹配面与 input/textarea 求交，保证 fill 落在文本框上而不是按钮上。
  const pointField = page
    .getByLabel(/要点/)
    .or(page.getByPlaceholder(/要点/))
    .and(page.locator("input, textarea"))
    .first();

  if ((await pointField.count()) === 0) {
    const addPointBtn = page.getByRole("button", { name: /\+?\s*(添加)?要点/ }).first();
    await expect(addPointBtn).toBeVisible();
    await addPointBtn.click();
  }

  await expect(pointField).toBeVisible();
  await pointField.fill(value);
}

/**
 * ADR-054① / ADR-055：顶栏同步状态图标已正式退役删除，手动校准入口唯一收口在
 * 设置 → 模型、MCP 与日志 → 统一「运行与审计流水」卡的 [立即校准]
 * （action-calibrate，POST /api/library/scan）。本 helper 保持原签名与「校准后不离开
 * 当前视图」语义（原顶栏胶囊即原地触发）：先记当前 URL，校准完成后原路返回，
 * 既有调用点（剧本 1–9 零回归）经此自动迁到设置页新路径。
 */
export async function clickCapsuleCalibrate(page: Page): Promise<void> {
  const originalUrl = page.url();
  const gear = page.getByTestId("nav-settings");
  await expect(gear).toBeVisible();
  await gear.click();
  // 齿轮点击后指针仍停在栏内会保持浮层展开并遮挡设置侧栏——先移开指针再点子面板
  await page.mouse.move(POINTER_REST.x, POINTER_REST.y);
  const logsMenu = page.getByTestId("settings-menu-logs");
  await expect(logsMenu).toBeVisible();
  await logsMenu.click();
  const calibrateBtn = page.getByTestId("action-calibrate");
  await expect(calibrateBtn).toBeVisible();
  await Promise.all([
    page.waitForResponse(
      (res) => res.url().includes("/api/library/scan") && res.request().method() === "POST",
    ),
    calibrateBtn.click(),
  ]);
  // 校准 Toast 从右上角弹出，若虚拟鼠标恰好停在 Toast 容器上，AntD v6 通知
  // pauseOnHover 会令其永不消隐并持续拦截后续点击——主动移开鼠标解除悬停。
  await page.mouse.move(640, 400);
  // 原路返回当前视图（hash 路由同文档跳转，SPA 状态与 Toast 不丢）
  if (page.url() !== originalUrl) {
    await page.goto(originalUrl);
  }
}

/**
 * v3.5 M32（ADR-110 ①）：治理入口收进列表工具条「治理 ▾」下拉，折叠态 0 待处理角标——
 * 去重候选 / 建图建议 / 清理清单三个菜单项须先展开菜单才可见可点（菜单项 testid 不变）。
 */
export async function openGovernanceMenuItem(page: Page, itemTestId: string): Promise<void> {
  const item = page.getByTestId(itemTestId);
  if (!(await item.isVisible())) {
    await page.getByTestId("btn-open-governance-menu").click();
  }
  await expect(item).toBeVisible();
  await item.click();
}

/**
 * ADR-054①：顶栏同步状态图标正式退役断言（sync-* 挂点全站 0 匹配，仅留 ⌘K 与主题切换）。
 */
export async function expectSyncIconRetired(page: Page): Promise<void> {
  await expect(page.locator('[data-testid^="sync-"]')).toHaveCount(0);
  await expect(page.getByTestId("sync-capsule-trigger")).toHaveCount(0);
  const topBar = page.getByTestId("app-top-bar");
  await expect(topBar).toBeVisible();
  await expect(topBar.getByTestId("global-search-trigger")).toBeVisible();
  await expect(topBar.getByTestId("action-toggle-theme")).toBeVisible();
}

export { expect, test, type IsolatedFullStackHandle, startIsolatedFullStack };
