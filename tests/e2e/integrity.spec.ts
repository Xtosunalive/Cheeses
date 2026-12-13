import fs from "node:fs";
import path from "node:path";
import { expect, test } from "./browser-helpers.js";
import {
  addIgnorePathViaApi,
  createConceptViaApi,
  createIsolatedVault,
  fetchConceptDetailViaApi,
  getDocumentsTreeViaApi,
  removeIgnorePathViaApi,
  scanLibraryViaApi,
  startIsolatedFullStack,
  startIsolatedServer,
  writeTextFile,
} from "./fixtures.js";
import {
  buildChatCompletion,
  buildMockAiEnvForTasks,
  startMockLlmEndpoint,
} from "./m8-fixtures.js";

const rel = "notes/rollout.md";
const old = "灰度放量以百分之五为起点。";
const fresh = "灰度放量以百分之二十为起点。";
const note = (line: string) => `# 实施方案\n\n${line}\n`;
const fields = { name: "灰度放量", summary: "按比例开放。", key_points: ["保留要点"] };
const prepareVault = (dir: string) => writeTextFile(dir, rel, note(old));
async function setupWiki() {
  const mock = await startMockLlmEndpoint();
  mock.setResponseScript(() => ({
    status: 200,
    body: buildChatCompletion(JSON.stringify({ draft_markdown: "模拟综述正文。" })),
  }));
  const stack = await startIsolatedFullStack({
    prepareVault,
    extraEnv: buildMockAiEnvForTasks(mock, ["wiki"]),
  });
  return {
    ...stack,
    mock,
    async stop() {
      await stack.stop();
      await mock.stop();
    },
  };
}
async function evidence(
  stack: Awaited<ReturnType<typeof startIsolatedFullStack>>,
  excerpt: string,
) {
  const doc = (await getDocumentsTreeViaApi(stack.apiBaseUrl, stack.vault)).items.find(
    (d) => d.relative_path === rel,
  )!;
  return {
    document_id: doc.id,
    relative_path: rel,
    locator: "L3",
    excerpt,
    content_hash: doc.content_hash,
  };
}
test("应用与追加微调综述只改正文，类型和要点经重扫仍在", async ({ page, request }) => {
  const stack = await setupWiki();
  const api = stack.apiBaseUrl;
  try {
    const res = await request.post(`${api}/api/ontology/concept-types`, {
      data: { key: "method", label: "方法", description: "用于模拟", suggested_property_keys: [] },
    });
    expect(res.ok()).toBeTruthy();
    const data = { ...fields, type: "method", aliases: ["小流量"], tags: ["上线"] };
    const { concept } = await createConceptViaApi(api, data);
    expect(concept.type).toBe("method");
    const file = path.join(stack.vault.dir, concept.note_path);
    const first = "模拟综述正文。";
    for (const text of [first, "补充另一段。"]) {
      const draft = await request.post(`${api}/api/ai/wiki/draft`, {
        data: { concept_id: concept.id, one_time_consent: true },
      });
      expect(draft.ok()).toBeTruthy();
      await page.goto(`${stack.webBaseUrl}#/glossary/${concept.id}`);
      await page.reload();
      await page.getByTestId("wiki-draft-editor").fill(text);
      await page.getByTestId("btn-apply-wiki").click();
      await expect(page.getByTestId("wiki-draft-editor")).toBeHidden();
      await scanLibraryViaApi(api);
      const detail = await fetchConceptDetailViaApi(api, concept.id);
      expect(detail.concept).toMatchObject(data);
      expect(detail.wiki_draft).toBeUndefined();
      const disk = fs.readFileSync(file, "utf8");
      expect(disk).toContain(first);
      expect(disk.split(text)).toHaveLength(2);
      expect(disk).toMatch(/^type: method$/m);
    }
    await page.reload();
    await page.getByTestId("btn-edit-concept").click();
    await expect(page.getByTestId("edit-type-select")).toContainText("方法");
  } finally {
    await stack.stop();
  }
});

test("模拟模型起草后外部改文，保留微调，移行后原稿可重试", async ({ page, request }) => {
  const stack = await setupWiki();
  const api = stack.apiBaseUrl;
  try {
    const { concept } = await createConceptViaApi(api, {
      ...fields,
      evidence: [await evidence(stack, old)],
    });
    const draft = await request.post(`${api}/api/ai/wiki/draft`, {
      data: { concept_id: concept.id, one_time_consent: true },
    });
    expect(draft.ok()).toBeTruthy();
    await page.goto(`${stack.webBaseUrl}#/glossary/${concept.id}`);
    const editor = page.getByTestId("wiki-draft-editor");
    await editor.fill("保留本次微调。");
    const file = path.join(stack.vault.dir, concept.note_path);
    const initial = fs.readFileSync(file, "utf8");
    for (const line of [fresh, `不再执行：${old}`]) {
      writeTextFile(stack.vault.dir, rel, note(line));
      const [r] = await Promise.all([
        page.waitForResponse((r) => r.url().endsWith("/wiki-apply")),
        page.getByTestId("btn-apply-wiki").click(),
      ]);
      expect(r.status()).toBe(422);
      await expect(editor).toHaveValue("保留本次微调。");
      expect(fs.readFileSync(file, "utf8")).toBe(initial);
      expect((await fetchConceptDetailViaApi(api, concept.id)).wiki_draft).toBeDefined();
    }
    writeTextFile(stack.vault.dir, rel, note(`周报。\n\n${old}\n\n下周开会。`));
    await page.getByTestId("btn-apply-wiki").click();
    await expect(editor).toBeHidden();
    expect(fs.readFileSync(file, "utf8")).toContain("保留本次微调。");
  } finally {
    await stack.stop();
  }
});

for (const reverse of [false, true]) {
  test(`同址两条摘录只从完整详情移除明确选中项 ${reverse ? "倒序" : "正序"}`, async ({
    page,
    request,
  }) => {
    const before = reverse ? fresh : old;
    const after = reverse ? old : fresh;
    const stack = await startIsolatedFullStack({
      prepareVault: (dir) => writeTextFile(dir, rel, note(before)),
    });
    const api = stack.apiBaseUrl;
    try {
      const a = await evidence(stack, before);
      const properties = { count: 2, live: false, code: "002" };
      const { concept, file_sha256 } = await createConceptViaApi(api, {
        ...fields,
        properties,
        evidence: [a],
      });
      writeTextFile(stack.vault.dir, rel, note(after));
      await scanLibraryViaApi(api);
      const b = await evidence(stack, after);
      const add = await request.patch(`${api}/api/concepts/${concept.id}`, {
        data: { ...fields, expected_file_sha256: file_sha256, append_evidence: b },
      });
      expect(add.status()).toBe(200);
      const detail = () => fetchConceptDetailViaApi(api, concept.id);
      const patches: string[] = [];
      page.on("request", (r) => {
        if (r.method() === "PATCH" && r.url().endsWith(`/${concept.id}`))
          patches.push(r.postDataJSON().remove_evidence[0].excerpt);
      });
      await page.goto(`${stack.webBaseUrl}#/sources/${a.document_id}`);
      await page.locator(`[data-concept-key="certified::${concept.id}"]`).first().click();
      await expect(page.getByTestId("concept-hover-card")).toContainText(fields.summary);
      await expect(page.getByTestId("hover-card-remove-evidence-btn")).toHaveCount(0);
      await page.getByTestId("hover-card-manage-evidence-btn").click();
      await page.getByTestId("btn-edit-concept").click();
      const selected = old;
      if (reverse) await page.getByTestId("edit-summary-input").fill("同时更新简介");
      await page
        .getByTestId("concept-evidence-item")
        .filter({ hasText: selected })
        .getByTestId("btn-remove-evidence")
        .click();
      expect((await detail()).concept.evidence).toHaveLength(2);
      expect(patches).toEqual([]);
      const [saved] = await Promise.all([
        page.waitForResponse(
          (r) => r.url().endsWith(`/${concept.id}`) && r.request().method() === "PATCH",
        ),
        page.getByTestId("btn-save-concept").click(),
      ]);
      expect(saved.status()).toBe(200);
      expect(patches).toEqual([selected]);
      const updated = (await detail()).concept;
      expect(updated.evidence.map((e) => e.excerpt)).toEqual([fresh]);
      expect(updated.summary).toBe(reverse ? "同时更新简介" : fields.summary);
      expect(updated.properties).toEqual(properties);
      const disk = fs.readFileSync(path.join(stack.vault.dir, updated.note_path), "utf8");
      expect(disk).toMatch(/^ +count: 2$/m);
      expect(disk).toMatch(/^ +live: false$/m);
      expect(fs.readFileSync(path.join(stack.vault.dir, rel), "utf8")).toBe(note(after));
    } finally {
      await stack.stop();
    }
  });
}

test("固定浮卡后来源改写未重扫，或同名概念交换段落，取消时不删摘录", async ({ page }) => {
  const stack = await startIsolatedFullStack({
    prepareVault: (dir) => writeTextFile(dir, rel, note(`${old}\n${fresh}`)),
  });
  try {
    const source = await evidence(stack, old);
    const a = await createConceptViaApi(stack.apiBaseUrl, { ...fields, evidence: [source] });
    const url = `${stack.webBaseUrl}#/sources/${source.document_id}`;
    await page.goto(url);
    const pill = page.locator(`[data-concept-key="certified::${a.concept.id}"]`).first();
    await pill.click();
    await expect(page.getByTestId("hover-evidence-excerpt")).toContainText(old);
    const b = await createConceptViaApi(stack.apiBaseUrl, {
      ...fields,
      summary: "另一种定义",
      evidence: [{ ...source, locator: "L4", excerpt: fresh }],
    });
    writeTextFile(stack.vault.dir, rel, note(`${fresh}\n${old}`));
    const writes: string[] = [];
    page.on("request", (r) => {
      if (r.method() === "PATCH") writes.push(r.url());
    });
    await page.getByTestId("hover-card-remove-evidence-btn").click();
    await expect(page.getByTestId("app-toast").last()).toContainText("核对出处");
    await scanLibraryViaApi(stack.apiBaseUrl);
    await page.reload();
    await pill.click();
    await expect(page.getByTestId("hover-card-manage-evidence-btn")).toBeVisible();
    await expect(page.getByTestId("hover-card-remove-evidence-btn")).toHaveCount(0);
    await page.getByTestId("hover-card-close-btn").click();
    expect(writes).toEqual([]);
    for (const item of [a, b])
      expect((await fetchConceptDetailViaApi(stack.apiBaseUrl, item.concept.id)).file_sha256).toBe(
        item.file_sha256,
      );
  } finally {
    await stack.stop();
  }
});

test("起草前或模型等待时已失配，重扫、同步与重启不能绕过复核", async ({ request }) => {
  const vault = createIsolatedVault();
  const mock = await startMockLlmEndpoint();
  const start = () =>
    startIsolatedServer({ vaultDir: vault.dir, extraEnv: buildMockAiEnvForTasks(mock, ["wiki"]) });
  prepareVault(vault.dir);
  let server = await start();
  try {
    const tree = await getDocumentsTreeViaApi(server.baseUrl, vault);
    const doc = tree.items.find((d) => d.relative_path === rel)!;
    const ev = {
      document_id: doc.id,
      relative_path: rel,
      locator: "L3",
      content_hash: doc.content_hash,
      excerpt: old,
    };
    const { concept, file_sha256 } = await createConceptViaApi(server.baseUrl, {
      ...fields,
      evidence: [ev],
    });
    const draftUrl = "/api/ai/wiki/draft";
    const generate = async () => {
      const res = await request.post(server.baseUrl + draftUrl, {
        data: { concept_id: concept.id, one_time_consent: true },
      });
      expect(res.ok()).toBeTruthy();
      const { draft_id, base_file_sha256, draft_sha256 } = await res.json();
      return { draft_id, base_file_sha256, draft_sha256, mode: "fill" };
    };
    const apply = (data: Awaited<ReturnType<typeof generate>>) =>
      request.post(`${server.baseUrl}/api/concepts/${concept.id}/wiki-apply`, { data });
    mock.setResponseScript(() => {
      writeTextFile(vault.dir, rel, note(fresh));
      return {
        status: 200,
        body: buildChatCompletion(JSON.stringify({ draft_markdown: "暂存结论。" })),
      };
    });
    const during = await generate();
    expect((await apply(during)).status()).toBe(422);
    await scanLibraryViaApi(server.baseUrl);
    expect(
      (
        await request.post(`${server.baseUrl}/api/documents/${doc.id}/acknowledge`, { data: {} })
      ).ok(),
    ).toBeTruthy();
    mock.setResponseScript(() => ({
      status: 200,
      body: buildChatCompletion(JSON.stringify({ draft_markdown: "仍须核对。" })),
    }));
    const stale = await generate();
    await server.stop();
    server = await start();
    expect((await apply(stale)).status()).toBe(422);
    const before = await fetchConceptDetailViaApi(server.baseUrl, concept.id);
    expect(before.file_sha256).toBe(file_sha256);
    expect(before.wiki_draft?.draft_id).toBe(stale.draft_id);
    prepareVault(vault.dir);
    await addIgnorePathViaApi(server.baseUrl, vault, { path_prefix: "notes" });
    expect((await apply(stale)).status()).toBe(422);
    await removeIgnorePathViaApi(server.baseUrl, vault, { path_prefix: "notes" });
    fs.truncateSync(path.join(vault.dir, rel), 10 * 1024 * 1024 + 1);
    expect((await apply(stale)).status()).toBe(422);
    prepareVault(vault.dir);
    expect((await apply(stale)).status()).toBe(200);
    expect(
      (await fetchConceptDetailViaApi(server.baseUrl, concept.id)).concept.type,
    ).toBeUndefined();
  } finally {
    await server.stop();
    await mock.stop();
    vault.cleanup();
  }
});
