import fs from "node:fs";
import path from "node:path";
import { type Page, chromium } from "@playwright/test";
import { startIsolatedFullStack } from "../tests/e2e/fixtures.js";

const DEFAULT_ROUTES = ["/#/search?q=保持只读", "/#/settings/mcp"];
const VIEWPORT_1366 = { width: 1366, height: 768 };
const VIEWPORT_1024 = { width: 1024, height: 720 };
const THEME_SETTLE_MS = 200;

function formatViewport(viewport: { width: number; height: number }) {
  return `${viewport.width}x${viewport.height}`;
}

async function parkMouseAndBlur(page: Page) {
  await page.mouse.move(1, 1);
  await page.evaluate(() => {
    const active = document.activeElement;
    if (active instanceof HTMLElement) active.blur();
  });
  await page.waitForTimeout(300);
}

async function capture(
  page: Page,
  slug: string,
  dark: boolean,
  outDir: string,
  viewport: { width: number; height: number } = VIEWPORT_1366,
) {
  await page.setViewportSize(viewport);
  await ensureTheme(page, dark);
  await parkMouseAndBlur(page);
  await page.waitForTimeout(THEME_SETTLE_MS);
  await page.screenshot({
    path: path.join(outDir, `${slug}-${dark ? "dark" : "light"}-${formatViewport(viewport)}.png`),
    fullPage: true,
  });
}

function parseArgs(argv) {
  let outDir = "";
  let routes = DEFAULT_ROUTES;
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--out" && i + 1 < argv.length) {
      outDir = argv[++i];
    } else if (arg === "--routes" && i + 1 < argv.length) {
      routes = argv[++i]
        .split(",")
        .map((r) => r.trim())
        .filter(Boolean);
    }
  }
  return { outDir, routes };
}

function slugifyRoute(route) {
  const cleaned = route
    .replace(/^\/?#?\/?/, "")
    .replace(/[^a-zA-Z0-9\u4e00-\u9fa5_-]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return cleaned || "home";
}

async function ensureTheme(page: Page, targetDark: boolean) {
  const toggle = page.getByTestId("action-toggle-theme");
  await toggle.waitFor({ state: "visible", timeout: 15_000 });
  for (let i = 0; i < 4; i += 1) {
    const isDark = await page.evaluate(() => document.documentElement.classList.contains("dark"));
    if (isDark === targetDark) return;
    await toggle.click();
    await page.waitForTimeout(150);
  }
  throw new Error(`Failed to switch theme to ${targetDark ? "dark" : "light"}`);
}

async function main() {
  const { outDir, routes } = parseArgs(process.argv.slice(2));
  if (!outDir) {
    console.error(
      'Usage: tsx scripts/capture-theme-screenshots.ts --out <dir> [--routes "/#/search?q=保持只读,/#/settings/mcp"]',
    );
    process.exit(1);
  }
  const resolvedOut = path.resolve(process.cwd(), outDir);
  fs.mkdirSync(resolvedOut, { recursive: true });

  const stack = await startIsolatedFullStack({
    dirPrefix: "本地工作台-",
    seedNotes: false,
    seedInitialConcept: true,
    prepareVault(vaultDir) {
      const notesDir = path.join(vaultDir, "notes");
      fs.mkdirSync(notesDir, { recursive: true });
      fs.writeFileSync(
        path.join(notesDir, "concept-anchoring.md"),
        [
          "# 概念锚定说明",
          "",
          "原始笔记保持只读。概念引用按原文内容重新定位到当前行号，并保留初始位置提示。关联 [[Apache Kafka]]。",
          "",
        ].join("\n"),
        "utf8",
      );
    },
  });

  const browser = await chromium.launch();
  try {
    const context = await browser.newContext({ viewport: VIEWPORT_1366 });
    const page = await context.newPage();

    for (const route of routes) {
      const normalized = route.startsWith("/") ? route : `/${route}`;
      const slug = slugifyRoute(normalized);

      await page.goto(`${stack.webBaseUrl}${normalized}`, { waitUntil: "networkidle" });
      await parkMouseAndBlur(page);

      await capture(page, slug, false, resolvedOut);
      await capture(page, slug, true, resolvedOut);
      await capture(page, slug, true, resolvedOut, VIEWPORT_1024);
    }
  } finally {
    await browser.close();
    await stack.stop();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
