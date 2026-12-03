import type { Locator, Page } from "@playwright/test";
import { expect, test } from "@playwright/test";
import { type IsolatedFullStackHandle, startIsolatedFullStack } from "./fixtures.js";

export type PrimaryViewName = "概念库" | "图谱" | "文档库";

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
  const pointField = page.getByLabel(/要点/).or(page.getByPlaceholder(/要点/)).first();

  if ((await pointField.count()) === 0) {
    const addPointBtn = page.getByRole("button", { name: /\+?\s*(添加)?要点/ }).first();
    await expect(addPointBtn).toBeVisible();
    await addPointBtn.click();
  }

  await expect(pointField).toBeVisible();
  await pointField.fill(value);
}

/**
 * M5（剧本 8 / ADR-037）：顶栏手动 [扫描目录]/[重建索引] 按钮已撤除，手动校准入口
 * 唯一收敛到顶栏同步胶囊 Popover 内的 [立即校准]（action-calibrate，POST /api/library/scan）。
 */
export async function clickCapsuleCalibrate(page: Page): Promise<void> {
  const trigger = page.getByTestId("sync-capsule-trigger");
  await expect(trigger).toBeVisible();
  await trigger.click();
  const calibrateBtn = page.getByTestId("action-calibrate");
  await expect(calibrateBtn).toBeVisible();
  await Promise.all([
    page.waitForResponse(
      (res) => res.url().includes("/api/library/scan") && res.request().method() === "POST",
    ),
    calibrateBtn.click(),
  ]);
  // 校准 Toast 从右上角弹出，若虚拟鼠标恰好停在按钮位（即 Toast 容器上），AntD v6 通知
  // pauseOnHover 会令其永不消隐并持续拦截按钮点击——主动移开鼠标解除悬停并收起胶囊。
  await page.mouse.move(640, 400);
  await page.keyboard.press("Escape");
}

export { expect, test, type IsolatedFullStackHandle, startIsolatedFullStack };
