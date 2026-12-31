import { API_PATHS } from "../../packages/shared/src/index.js";
import {
  type IsolatedFullStackHandle,
  expect,
  startIsolatedFullStack,
  test,
} from "./browser-helpers.js";
import {
  UNIQUE_EXCERPT,
  seedFullChainWorld,
  verifyApiAndMcpAnchoring,
  verifyWarningsAfterSync,
} from "./v314-w3-anchor-world.js";

test.describe("v3.14 W3 (#275) anchoring consistency", () => {
  let stack: IsolatedFullStackHandle | undefined;

  test.beforeAll(async () => {
    stack = await startIsolatedFullStack({
      seedNotes: false,
      seedInitialConcept: false,
      seedExcludedNoise: false,
    });
  });

  test.afterAll(async () => {
    await stack?.stop();
    stack = undefined;
  });

  test("aligns four entries and keeps honest warnings through bulk sync", async ({ page }) => {
    test.setTimeout(180_000);
    if (!stack) throw new Error("Isolated full stack failed to start");

    const world = await seedFullChainWorld(stack);
    await verifyApiAndMcpAnchoring(stack, world);

    await page.goto(`${stack.webBaseUrl}/#/glossary`, { waitUntil: "networkidle" });
    const conceptCard = page
      .locator('[data-testid="concept-card"][data-concept-name="实时定位"]')
      .first();
    await expect(conceptCard).toBeVisible();
    await conceptCard.focus();
    await expect(page.getByTestId("concept-card-expansion")).toBeVisible();
    await expect(page.getByTestId("concept-card-first-evidence-line")).toHaveText(
      "第 5 行（初始位置：第 3 行）",
    );

    await conceptCard.click();
    await expect(page.getByTestId("certified-concept-detail")).toBeVisible();
    const evidenceRow = page.getByTestId("concept-evidence-item");
    await expect(evidenceRow).toHaveAttribute("data-line-no", "5");
    await expect(evidenceRow).toContainText("第 5 行（初始位置：第 3 行）");
    await evidenceRow.click();
    await expect(page).toHaveURL(new RegExp(`line=5&from_concept=${world.uniqueId}`));
    const targetLine = page.locator('[data-line-no="5"]').first();
    await expect(targetLine).toBeVisible();
    await expect(targetLine).toHaveAttribute("data-highlighted", "true");
    await expect(targetLine).toContainText(UNIQUE_EXCERPT);

    await page.goto(`${stack.webBaseUrl}/#/search?q=${encodeURIComponent(UNIQUE_EXCERPT)}`, {
      waitUntil: "networkidle",
    });
    const searchHit = page.getByTestId(`search-document-hit-${world.sourceId}`);
    await expect(searchHit).toBeVisible();
    await expect(searchHit).toContainText("L5");
    await searchHit.click();
    const searchTargetLine = page.locator('[data-line-no="5"]').first();
    await expect(searchTargetLine).toBeVisible();
    await expect(searchTargetLine).toHaveAttribute("data-highlighted", "true");

    const fullConceptRequests: string[] = [];
    page.on("request", (request) => {
      const url = new URL(request.url());
      if (request.method() === "GET" && url.pathname === API_PATHS.CONCEPTS) {
        fullConceptRequests.push(url.searchParams.get("status") ?? "all");
      }
    });
    await page.goto(`${stack.webBaseUrl}/#/sources`, { waitUntil: "networkidle" });
    await expect(page.getByTestId("documents-inbox")).toBeVisible();
    expect(fullConceptRequests.filter((status) => status === "all")).toHaveLength(0);
    await page.getByTestId("btn-sync-all").click();
    await page.getByRole("button", { name: /确认同步/ }).click();
    await expect(page.getByTestId("inbox-sync-result")).toBeVisible();
    await expect(page.getByTestId("inbox-sync-synced-count")).toHaveText("已同步 1 篇");
    await expect(page.getByTestId("inbox-sync-pending-review-count")).toHaveText("3 条引用待核对");
    expect(fullConceptRequests.filter((status) => status === "all")).toHaveLength(1);
    await verifyWarningsAfterSync(stack, world);
  });
});
