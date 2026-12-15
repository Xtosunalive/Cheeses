import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  API_PATHS,
  DocumentDetailResponseSchema,
  DocumentReferencesResponseSchema,
  ProblemFilesResponseSchema,
  apiPathHelpers,
} from "@cheeses/shared";
import { afterEach, describe, expect, it } from "vitest";
import { closeSqliteHandlesInDir } from "../../../../vitest.setup.js";
import { createApp } from "../../src/app.js";

const tmpDirs: string[] = [];

afterEach(() => {
  for (const dir of tmpDirs.splice(0)) {
    closeSqliteHandlesInDir(dir);
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

function createVault(prefix = "cheeses-doc-refs-"): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tmpDirs.push(dir);
  return dir;
}

function writeDoc(vaultDir: string, relPath: string, content: string): void {
  const abs = path.join(vaultDir, relPath);
  fs.mkdirSync(path.dirname(abs), { recursive: true });
  fs.writeFileSync(abs, content, "utf8");
}

async function reqJson(
  app: ReturnType<typeof createApp>["app"],
  method: string,
  urlPath: string,
  body?: unknown,
  headers?: Record<string, string>,
): Promise<{ status: number; json: unknown }> {
  const init: RequestInit = { method, headers: { ...headers } };
  if (body !== undefined) {
    (init.headers as Record<string, string>)["content-type"] = "application/json";
    init.body = JSON.stringify(body);
  }
  const res = await app.request(urlPath, init);
  const text = await res.text();
  return { status: res.status, json: text ? JSON.parse(text) : null };
}

describe("M36 natural document references & problem files API", () => {
  it("tracks full Script 27 lifecycle: counts, multi-page pagination, exclusions, edits, and duplicate-name non-rebind", async () => {
    const vaultDir = createVault();
    writeDoc(
      vaultDir,
      "ops/checklist.md",
      ["# 回滚检查单", "", "## 执行步骤", "", "第一步切流量。 ^step-1"].join("\n"),
    );
    writeDoc(
      vaultDir,
      "notes/scene.md",
      ["# 现场记录", "", "先看 [[checklist#执行步骤]]。", "再看 [[checklist#^step-1]]。"].join(
        "\n",
      ),
    );
    writeDoc(
      vaultDir,
      "notes/postmortem.md",
      ["# 复盘记录", "", "完整流程见 [回滚清单](../ops/checklist.md)。"].join("\n"),
    );

    const { app, services } = createApp({ libraryRealDir: vaultDir, watcherEnabled: false });
    await reqJson(app, "POST", API_PATHS.LIBRARY_SCAN);

    const checklistDoc = [...services.store.documentsById.values()].find(
      (d) => d.document.relative_path === "ops/checklist.md",
    );
    expect(checklistDoc).toBeTruthy();
    const checklistId = checklistDoc!.document.id;

    // 1. 初始：2 篇 3 处
    const r1 = await reqJson(
      app,
      "GET",
      `${apiPathHelpers.documentReferences(checklistId)}?direction=incoming&limit=20`,
    );
    expect(r1.status).toBe(200);
    const p1 = DocumentReferencesResponseSchema.parse(r1.json);
    expect(p1.document_count).toBe(2);
    expect(p1.occurrence_count).toBe(3);
    expect(p1.items.find((g) => g.relative_path === "notes/scene.md")?.occurrences).toHaveLength(2);

    // 2. 新增《落地》→ 3 篇 4 处
    writeDoc(vaultDir, "notes/landing.md", "# 落地计划\n\n对照 [[checklist]] 逐条验收。");
    await reqJson(app, "POST", API_PATHS.LIBRARY_SCAN);
    const r2 = await reqJson(
      app,
      "GET",
      `${apiPathHelpers.documentReferences(checklistId)}?direction=incoming&limit=20`,
    );
    const p2 = DocumentReferencesResponseSchema.parse(r2.json);
    expect(p2.document_count).toBe(3);
    expect(p2.occurrence_count).toBe(4);

    // 3. 批量新增 62 篇 → 65 篇 66 处，翻页完整读完无重复
    for (let i = 1; i <= 62; i++) {
      const num = String(i).padStart(2, "0");
      writeDoc(vaultDir, `batch/doc-${num}.md`, `# 批量 ${num}\n\n引用 [[checklist]]。`);
    }
    await reqJson(app, "POST", API_PATHS.LIBRARY_SCAN);

    const seenIds = new Set<string>();
    let totalOccurrences = 0;
    let cursor: string | null = null;
    let pages = 0;
    do {
      const url = cursor
        ? `${apiPathHelpers.documentReferences(checklistId)}?direction=incoming&limit=20&cursor=${encodeURIComponent(cursor)}`
        : `${apiPathHelpers.documentReferences(checklistId)}?direction=incoming&limit=20`;
      const res = await reqJson(app, "GET", url);
      expect(res.status).toBe(200);
      const parsed = DocumentReferencesResponseSchema.parse(res.json);
      expect(parsed.document_count).toBe(65);
      expect(parsed.occurrence_count).toBe(66);
      for (const g of parsed.items) {
        expect(seenIds.has(g.document_id)).toBe(false);
        seenIds.add(g.document_id);
        totalOccurrences += g.occurrences.length;
      }
      cursor = parsed.next_cursor;
      pages++;
    } while (cursor);
    expect(seenIds.size).toBe(65);
    expect(totalOccurrences).toBe(66);
    expect(pages).toBe(4);

    // 4. 排除 batch/ 目录 → 立即回退为 3 篇 4 处
    const patchIgnore = await reqJson(app, "POST", API_PATHS.SETTINGS_IGNORE_PATHS, {
      path_prefix: "batch",
    });
    expect(patchIgnore.status).toBe(200);
    const r4 = await reqJson(
      app,
      "GET",
      `${apiPathHelpers.documentReferences(checklistId)}?direction=incoming&limit=20`,
    );
    const p4 = DocumentReferencesResponseSchema.parse(r4.json);
    expect(p4.document_count).toBe(3);
    expect(p4.occurrence_count).toBe(4);

    // 5. 移除《现场》两处链接 → 2 篇 2 处
    writeDoc(vaultDir, "notes/scene.md", "# 现场记录\n\n已移除旧链接。");
    await reqJson(app, "POST", API_PATHS.LIBRARY_SCAN);
    const r5 = await reqJson(
      app,
      "GET",
      `${apiPathHelpers.documentReferences(checklistId)}?direction=incoming&limit=20`,
    );
    const p5 = DocumentReferencesResponseSchema.parse(r5.json);
    expect(p5.document_count).toBe(2);
    expect(p5.occurrence_count).toBe(2);

    // 6. 新增同名文件 dup/checklist.md → 短名 [[checklist]] 歧义，仅明确相对路径保留（1 篇 1 处）
    writeDoc(vaultDir, "dup/checklist.md", "# 同名检查单\n\n另一份同名文件。");
    await reqJson(app, "POST", API_PATHS.LIBRARY_SCAN);
    const r6 = await reqJson(
      app,
      "GET",
      `${apiPathHelpers.documentReferences(checklistId)}?direction=incoming&limit=20`,
    );
    const p6 = DocumentReferencesResponseSchema.parse(r6.json);
    expect(p6.document_count).toBe(1);
    expect(p6.occurrence_count).toBe(1);
    expect(p6.items[0]?.relative_path).toBe("notes/postmortem.md");

    // 7. 排除 dup/ 目录后，短名绝不改绑到剩余文件，仍保持 1 篇 1 处！
    const patchDup = await reqJson(app, "POST", API_PATHS.SETTINGS_IGNORE_PATHS, {
      path_prefix: "dup",
    });
    expect(patchDup.status).toBe(200);
    const r7 = await reqJson(
      app,
      "GET",
      `${apiPathHelpers.documentReferences(checklistId)}?direction=incoming&limit=20`,
    );
    const p7 = DocumentReferencesResponseSchema.parse(r7.json);
    expect(p7.document_count).toBe(1);
    expect(p7.occurrence_count).toBe(1);
  });

  it("enforces both-ends visibility, prevents same-text different-target false clues, and validates 409/404/problem-files", async () => {
    const vaultDir = createVault("cheeses-doc-refs-vis-");
    writeDoc(vaultDir, "team-a/guide.md", "# 指南 A\n\n团队 A 专属指南。");
    writeDoc(vaultDir, "team-b/guide.md", "# 指南 B\n\n团队 B 专属指南。");
    writeDoc(vaultDir, "notes/use-a.md", "# 使用 A\n\n参考 [[team-a/guide|指南]]，确认流程。");
    writeDoc(vaultDir, "notes/use-b.md", "# 使用 B\n\n参考 [[team-b/guide|指南]]，确认流程。");
    writeDoc(vaultDir, "notes/pii.md", "# 敏感文件\n\n联系邮箱 admin-secret@example.com 处理。");

    const { app, services } = createApp({ libraryRealDir: vaultDir, watcherEnabled: false });
    await reqJson(app, "POST", API_PATHS.LIBRARY_SCAN);

    const useADoc = [...services.store.documentsById.values()].find(
      (d) => d.document.relative_path === "notes/use-a.md",
    )!;
    const useBDoc = [...services.store.documentsById.values()].find(
      (d) => d.document.relative_path === "notes/use-b.md",
    )!;
    const guideADoc = [...services.store.documentsById.values()].find(
      (d) => d.document.relative_path === "team-a/guide.md",
    )!;

    // 1. 详情返回 document_links，且指向不同目标文档的同文案链接不会产生误聚线索
    const detailRes = await reqJson(app, "GET", apiPathHelpers.documentById(useADoc.document.id));
    expect(detailRes.status).toBe(200);
    const detail = DocumentDetailResponseSchema.parse(detailRes.json);
    expect(detail.document_links).toHaveLength(1);
    expect(detail.document_links?.[0]).toMatchObject({
      status: "resolved",
      target_document_id: guideADoc.document.id,
    });

    const pSearch = await reqJson(
      app,
      "GET",
      `${API_PATHS.PASSAGES_SEARCH}?q=${encodeURIComponent("确认流程")}`,
    );
    const passages = (pSearch.json as { items: Array<{ passage_id: string; document_id: string }> })
      .items;
    const pA = passages.find((p) => p.document_id === useADoc.document.id);
    expect(pA).toBeTruthy();
    const fRes = await reqJson(app, "GET", apiPathHelpers.passageFollowups(pA!.passage_id));
    expect(fRes.status).toBe(200);
    const fItems = (fRes.json as { items: Array<{ passage: { document_id: string } }> }).items;
    expect(fItems.some((item) => item.passage.document_id === useBDoc.document.id)).toBe(false);

    // 2. 排除 team-a 后，notes/use-a.md 的 document_links 降为 unresolved 且不泄露目标
    const ignoreRes = await reqJson(app, "POST", API_PATHS.SETTINGS_IGNORE_PATHS, {
      path_prefix: "team-a",
    });
    expect(ignoreRes.status).toBe(200);
    const detailAfterIgnore = DocumentDetailResponseSchema.parse(
      (await reqJson(app, "GET", apiPathHelpers.documentById(useADoc.document.id))).json,
    );
    expect(detailAfterIgnore.document_links?.[0]).toMatchObject({
      status: "unresolved",
      target_document_id: null,
      target_relative_path: null,
      target_title: null,
    });

    // 3. 错库写请求 409、游标失效返回 cursor_invalidated=true、退场接口 404
    const wrongLib = await reqJson(app, "POST", API_PATHS.LIBRARY_SCAN, undefined, {
      "x-cheeses-library-id": "wrong-lib",
    });
    expect(wrongLib.status).toBe(409);

    const staleCursor = await reqJson(
      app,
      "GET",
      `${apiPathHelpers.documentReferences(useADoc.document.id)}?direction=outgoing&cursor=invalid-cursor`,
    );
    expect(staleCursor.status).toBe(200);
    expect(DocumentReferencesResponseSchema.parse(staleCursor.json).cursor_invalidated).toBe(true);

    const retired = await reqJson(app, "POST", "/api/passage-links", {});
    expect(retired.status).toBe(404);

    // 4. 问题文件：PII 文件 readable=true 且含行号命中
    const probRes = await reqJson(app, "GET", API_PATHS.PASSAGES_PROBLEM_FILES);
    expect(probRes.status).toBe(200);
    const prob = ProblemFilesResponseSchema.parse(probRes.json);
    const piiItem = prob.items.find((i) => i.relative_path === "notes/pii.md");
    expect(piiItem).toBeTruthy();
    expect(piiItem?.readable).toBe(true);
    expect(piiItem?.issues).toContain("pii");
    expect(piiItem?.pii_hits.length).toBeGreaterThan(0);
  });
});
