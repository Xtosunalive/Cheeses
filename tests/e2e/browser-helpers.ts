import type { Locator, Page } from "@playwright/test";
import { expect, test } from "@playwright/test";
import { type IsolatedFullStackHandle, startIsolatedFullStack } from "./fixtures.js";

export type PrimaryViewName = "概念库" | "图谱" | "文档库";

/**
 * M4 外壳接缝（AntD 6）：主导航是 `<nav aria-label="主导航">` 内的 AntD Menu，
 * 入口为 role="menuitem"（旧版是 button role）。inline 菜单通常无需 hover 即可见，
 * 若实现为需展开则先 hover 导航再断言。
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

export async function clickTopBarScan(page: Page): Promise<void> {
  const scanBtn = page.getByRole("button", { name: /扫描目录/ }).first();
  await expect(scanBtn).toBeVisible();
  await expect(scanBtn).toBeEnabled();
  await Promise.all([
    page.waitForResponse(
      (res) => res.url().includes("/api/library/scan") && res.request().method() === "POST",
    ),
    scanBtn.click(),
  ]);
  // 扫描 Toast 从右上角弹出，若虚拟鼠标恰好停在按钮位（即 Toast 容器上），AntD v6 通知
  // pauseOnHover 会令其永不消隐并持续拦截按钮点击——主动移开鼠标解除悬停。
  await page.mouse.move(640, 400);
}

export { expect, test, type IsolatedFullStackHandle, startIsolatedFullStack };
