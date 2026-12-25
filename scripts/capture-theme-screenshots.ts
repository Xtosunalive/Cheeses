import fs from "node:fs";
import path from "node:path";
import { type Page, chromium } from "@playwright/test";
import { startIsolatedFullStack } from "../tests/e2e/fixtures.js";

const DEFAULT_ROUTES = ["/#/search?q=基线", "/#/settings/mcp"];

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
      'Usage: tsx scripts/capture-theme-screenshots.ts --out <dir> [--routes "/#/search?q=基线,/#/settings/mcp"]',
    );
    process.exit(1);
  }
  const resolvedOut = path.resolve(process.cwd(), outDir);
  fs.mkdirSync(resolvedOut, { recursive: true });

  const stack = await startIsolatedFullStack({
    seedNotes: false,
    seedInitialConcept: true,
    prepareVault(vaultDir) {
      const notesDir = path.join(vaultDir, "notes");
      fs.mkdirSync(notesDir, { recursive: true });
      fs.writeFileSync(
        path.join(notesDir, "demo-baseline.md"),
        [
          "# 基线演示笔记",
          "",
          "这是一篇用于浅/深主题截图验收的脱敏演示笔记，关联 [[Apache Kafka]]。",
          "",
        ].join("\n"),
        "utf8",
      );
    },
  });

  const browser = await chromium.launch();
  try {
    const context = await browser.newContext({ viewport: { width: 1366, height: 768 } });
    const page = await context.newPage();

    for (const route of routes) {
      const normalized = route.startsWith("/") ? route : `/${route}`;
      const slug = slugifyRoute(normalized);

      await page.setViewportSize({ width: 1366, height: 768 });
      await page.goto(`${stack.webBaseUrl}${normalized}`, { waitUntil: "networkidle" });

      await ensureTheme(page, false);
      await page.waitForTimeout(200);
      await page.screenshot({
        path: path.join(resolvedOut, `${slug}-light-1366x768.png`),
        fullPage: true,
      });

      await ensureTheme(page, true);
      await page.waitForTimeout(200);
      await page.screenshot({
        path: path.join(resolvedOut, `${slug}-dark-1366x768.png`),
        fullPage: true,
      });

      await page.setViewportSize({ width: 1024, height: 720 });
      await ensureTheme(page, true);
      await page.waitForTimeout(200);
      await page.screenshot({
        path: path.join(resolvedOut, `${slug}-dark-1024x720.png`),
        fullPage: true,
      });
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
