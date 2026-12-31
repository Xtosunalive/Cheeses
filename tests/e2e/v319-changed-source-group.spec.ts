import {
  API_PATHS,
  AcknowledgeDocumentResponseSchema,
  ConceptDetailResponseSchema,
} from "../../packages/shared/src/index.js";
import {
  type IsolatedFullStackHandle,
  expect,
  startIsolatedFullStack,
  test,
} from "./browser-helpers.js";
import {
  createConceptViaApi,
  fetchConceptDetailViaApi,
  getDocumentsTreeViaApi,
  scanLibraryViaApi,
  writeTextFile,
} from "./fixtures.js";

const QUOTES = [
  "第一篇来源的引用句：订单支付成功后系统会自动发送通知邮件。",
  "第二篇来源的引用句：库存不足时系统会自动创建补货申请单。",
  "第三篇来源的引用句：审批超时后系统会自动提醒审批人处理。",
  "第四篇来源的引用句：客户退款完成后系统会自动发送确认短信。",
];
const REWRITTEN_LINE = "第四篇来源的原句已被彻底改写，旧引用内容不复存在。";

/** 四篇来源各引用一句 → 改写第四篇并重新同步：文档级 synced、引用级 source_changed，且分组排第 4。 */
async function seedFourSourceConcept(stack: IsolatedFullStackHandle): Promise<string> {
  for (const [index, quote] of QUOTES.entries()) {
    writeTextFile(
      stack.vault.dir,
      `notes/src-${index + 1}.md`,
      [`# 来源 ${index + 1}`, "", quote, ""].join("\n"),
    );
  }
  await scanLibraryViaApi(stack.apiBaseUrl);
  const tree = await getDocumentsTreeViaApi(stack.apiBaseUrl, stack.vault);
  const docs = QUOTES.map((_, index) => {
    const doc = tree.items.find((item) => item.relative_path === `notes/src-${index + 1}.md`);
    if (!doc) throw new Error(`来源样本笔记 notes/src-${index + 1}.md 必须入池`);
    return doc;
  });
  const created = await createConceptViaApi(stack.apiBaseUrl, {
    name: "多来源引用",
    summary: "引用四篇来源的概念。",
    key_points: ["来源变更时进入详情即可定位"],
    evidence: QUOTES.map((quote, index) => ({
      document_id: docs[index]?.id ?? "",
      relative_path: `notes/src-${index + 1}.md`,
      content_hash: docs[index]?.content_hash ?? "",
      locator: "L3",
      excerpt: quote,
    })),
  });
  writeTextFile(stack.vault.dir, "notes/src-4.md", ["# 来源 4", "", REWRITTEN_LINE, ""].join("\n"));
  await scanLibraryViaApi(stack.apiBaseUrl);
  // 用户在数据源收件箱点「同步」的真实链路：确认同步后库里读入新内容，文档回到 synced
  const res = await fetch(
    `${stack.apiBaseUrl}${API_PATHS.DOCUMENT_ACKNOWLEDGE.replace(":id", docs[3]?.id ?? "")}`,
    { method: "POST", signal: AbortSignal.timeout(15_000) },
  );
  if (!res.ok) throw new Error(`确认同步第四篇来源失败：HTTP ${res.status}`);
  AcknowledgeDocumentResponseSchema.parse(await res.json());
  return created.concept.id;
}

test.describe("#319 changed-source evidence group", () => {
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

  test("synced source with a rewritten quote expands its group and marks the header on entry", async ({
    page,
  }) => {
    test.setTimeout(180_000);
    if (!stack) throw new Error("Isolated full stack failed to start");
    const conceptId = await seedFourSourceConcept(stack);

    // 先核后端真实响应字段：文档已同步、引用已变更且无法定位、分组排第 4
    const detail = ConceptDetailResponseSchema.parse(
      await fetchConceptDetailViaApi(stack.apiBaseUrl, conceptId),
    );
    const groups = detail.evidence_by_document ?? [];
    expect(detail.freshness).toBe("source_changed");
    expect(groups).toHaveLength(4);
    expect(groups[3]?.relative_path).toBe("notes/src-4.md");
    expect(groups[3]?.source_status).toBe("synced");
    expect(groups[3]?.items[0]?.freshness).toBe("source_changed");
    expect(groups[3]?.items[0]?.drift_diff?.current_locator).toBeNull();

    await page.goto(`${stack.webBaseUrl}/#/glossary/${conceptId}`, { waitUntil: "networkidle" });
    await expect(page.getByTestId("certified-concept-detail")).toBeVisible();
    const section = page.getByTestId("concept-evidence-section");
    await section.scrollIntoViewIfNeeded();
    const items = section.locator(".ant-collapse-item");
    await expect(items).toHaveCount(4);
    await expect(items.nth(0)).toHaveClass(/ant-collapse-item-active/);
    await expect(items.nth(1)).toHaveClass(/ant-collapse-item-active/);
    await expect(items.nth(2)).not.toHaveClass(/ant-collapse-item-active/);
    await expect(items.nth(3)).toHaveClass(/ant-collapse-item-active/);
    await expect(items.nth(3).getByTestId("evidence-drift-diff-box")).toBeVisible();
    await expect(items.nth(3).getByTestId("evidence-group-freshness-dot")).toBeVisible();
    await expect(items.nth(3).getByTestId("evidence-document-group")).toContainText("来源已变更");
    await expect(section.getByTestId("evidence-group-freshness-dot")).toHaveCount(1);
  });
});
