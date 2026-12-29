import fs from "node:fs";
import path from "node:path";
import { type Page, chromium } from "@playwright/test";
import { scanLibraryViaApi, startIsolatedFullStack, writeTextFile } from "../tests/e2e/fixtures.js";
import { UNIQUE_EXCERPT, seedFullChainWorld } from "../tests/e2e/v314-w3-anchor-world.js";

const DEFAULT_ROUTES = [`/#/search?q=${encodeURIComponent(UNIQUE_EXCERPT)}`, "/#/glossary"];
const VIEWPORT_1366 = { width: 1366, height: 768 };
const VIEWPORT_1024 = { width: 1024, height: 720 };
const THEME_SETTLE_MS = 200;
const EXPANSION_SETTLE_MS = 400;
const GLOSSARY_ROUTE = "/#/glossary";
const SHIFTED_LINE_LABEL = "第 5 行（初始位置：第 3 行）";

function formatViewport(viewport: { width: number; height: number }) {
  return `${viewport.width}x${viewport.height}`;
}

async function parkMouse(page: Page) {
  await page.mouse.move(1, 1);
}

async function parkMouseAndBlur(page: Page) {
  await parkMouse(page);
  await page.evaluate(() => {
    const active = document.activeElement;
    if (active instanceof HTMLElement) active.blur();
  });
  await page.waitForTimeout(300);
}

async function expandShiftedLineCard(page: Page) {
  const conceptCard = page
    .locator('[data-testid="concept-card"][data-concept-name="实时定位"]')
    .first();
  await conceptCard.waitFor({ state: "visible", timeout: 15_000 });
  await conceptCard.focus();
  const expansion = conceptCard.getByTestId("concept-card-expansion");
  await expansion.waitFor({ state: "visible", timeout: 5_000 });
  await conceptCard
    .getByTestId("concept-card-first-evidence-line")
    .waitFor({ state: "visible", timeout: 5_000 });
  const evidenceLine = await conceptCard
    .getByTestId("concept-card-first-evidence-line")
    .innerText();
  if (evidenceLine.trim() !== SHIFTED_LINE_LABEL) {
    throw new Error(
      `概念卡展开区必须显示平移行号「${SHIFTED_LINE_LABEL}」，实际为「${evidenceLine.trim()}」`,
    );
  }
  await page.waitForTimeout(EXPANSION_SETTLE_MS);
}

async function keepShiftedLineCardExpanded(page: Page) {
  await parkMouse(page);
  const conceptCard = page
    .locator('[data-testid="concept-card"][data-concept-name="实时定位"]')
    .first();
  await conceptCard.focus();
  const expansion = conceptCard.getByTestId("concept-card-expansion");
  await expansion.waitFor({ state: "visible", timeout: 5_000 });
  await page.waitForTimeout(EXPANSION_SETTLE_MS);
}

async function capture(
  page: Page,
  slug: string,
  dark: boolean,
  outDir: string,
  viewport: { width: number; height: number } = VIEWPORT_1366,
  keepExpanded = false,
) {
  await page.setViewportSize(viewport);
  await ensureTheme(page, dark, keepExpanded);
  if (!keepExpanded) await parkMouseAndBlur(page);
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
  let source = route;
  try {
    source = decodeURIComponent(route);
  } catch {}
  const cleaned = source
    .replace(/^\/?#?\/?/, "")
    .replace(/[^a-zA-Z0-9\u4e00-\u9fa5_-]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return cleaned || "home";
}

async function ensureTheme(page: Page, targetDark: boolean, keepExpanded: boolean) {
  const toggle = page.getByTestId("action-toggle-theme");
  await toggle.waitFor({ state: "visible", timeout: 15_000 });
  let clicked = false;
  for (let i = 0; i < 4; i += 1) {
    const isDark = await page.evaluate(() => document.documentElement.classList.contains("dark"));
    if (isDark === targetDark) break;
    await toggle.click();
    clicked = true;
    await page.waitForTimeout(150);
  }
  const isDark = await page.evaluate(() => document.documentElement.classList.contains("dark"));
  if (isDark !== targetDark) {
    throw new Error(`Failed to switch theme to ${targetDark ? "dark" : "light"}`);
  }
  if (keepExpanded && clicked) {
    await keepShiftedLineCardExpanded(page);
  }
}

async function main() {
  const { outDir, routes } = parseArgs(process.argv.slice(2));
  if (!outDir) {
    console.error(
      `Usage: tsx scripts/capture-theme-screenshots.ts --out <dir> [--routes "${DEFAULT_ROUTES.join(",")}"]`,
    );
    process.exit(1);
  }
  const resolvedOut = path.resolve(process.cwd(), outDir);
  fs.mkdirSync(resolvedOut, { recursive: true });

  const stack = await startIsolatedFullStack({
    dirPrefix: "本地工作台-",
    seedNotes: false,
    seedInitialConcept: false,
  });
  await seedFullChainWorld(stack);
  writeTextFile(
    stack.vault.dir,
    "notes/pending-capture.md",
    ["# 截图样本", "", "[[快速排序]]", ""].join("\n"),
  );
  await scanLibraryViaApi(stack.apiBaseUrl);

  const browser = await chromium.launch();
  try {
    const context = await browser.newContext({ viewport: VIEWPORT_1366 });
    const page = await context.newPage();

    for (const route of routes) {
      const normalized = route.startsWith("/") ? route : `/${route}`;
      const slug = slugifyRoute(normalized);
      const isGlossary = normalized === GLOSSARY_ROUTE;
      const isPendingCapture = normalized.startsWith("/#/glossary/pending/");

      await page.goto(`${stack.webBaseUrl}${normalized}`, { waitUntil: "networkidle" });
      if (isPendingCapture) {
        await page.getByTestId("pending-concept-detail").waitFor({ state: "visible" });
        await page.getByTestId("pending-properties-collapse").waitFor({ state: "visible" });
        await parkMouseAndBlur(page);
        await page.getByTestId("pending-properties-collapse").scrollIntoViewIfNeeded();
        await page.waitForTimeout(THEME_SETTLE_MS);
      } else if (isGlossary) {
        await expandShiftedLineCard(page);
      } else {
        await parkMouseAndBlur(page);
      }

      await capture(page, slug, false, resolvedOut, VIEWPORT_1366, isGlossary);
      await capture(page, slug, true, resolvedOut, VIEWPORT_1366, isGlossary);
      await capture(page, slug, false, resolvedOut, VIEWPORT_1024, isGlossary);
      await capture(page, slug, true, resolvedOut, VIEWPORT_1024, isGlossary);

      if (isPendingCapture) {
        await ensureTheme(page, false);
        await page.getByTestId("pending-concept-detail").screenshot({
          path: path.join(
            resolvedOut,
            `pending-detail-${slug}-light-${formatViewport(VIEWPORT_1024)}.png`,
          ),
        });
        await ensureTheme(page, true);
        await page.getByTestId("pending-concept-detail").screenshot({
          path: path.join(
            resolvedOut,
            `pending-detail-${slug}-dark-${formatViewport(VIEWPORT_1024)}.png`,
          ),
        });
      }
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
