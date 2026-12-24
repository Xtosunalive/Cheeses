import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { API_PATHS, DocumentEvidencePackResponseSchema } from "../../packages/shared/src/index.js";
import { expect, test } from "./browser-helpers.js";
import {
  type IsolatedFullStackHandle,
  createIsolatedVault,
  scanLibraryViaApi,
  sha256File,
  startIsolatedFullStack,
  startIsolatedServer,
  writeTextFile,
} from "./fixtures.js";

/**
 * v3.7 W6（#180）全链集成、重启、重建索引、切库与排除/404 负例端到端回归：
 * - 场景 1：实扫采集 → 设置页自动整理卡片与许可补跑 → 两处「对照原文」（搜索原段右栏 / 文档引用区）
 *   展开查看原句 → 撤权停发（保留本机证据）→ 原 Markdown / concepts/ / relations.yaml 零改写；
 * - 场景 2：进程重启保持历史证据与序号；删除并重建 index.sqlite 不丢历史；A→B→A 切库隔离零错归、
 *   主动排除目录清理并重开重采、不存在文档 404 负例（备份恢复与 MCP 零历史由对应专项测试锁定）。
 */

interface LoopbackModelHandle {
  readonly baseUrl: string;
  readonly callCount: () => number;
  stop(): Promise<void>;
}

async function startEvidenceMockModel(): Promise<LoopbackModelHandle> {
  let count = 0;
  const server = http.createServer((req, res) => {
    let body = "";
    req.on("data", (chunk: Buffer) => {
      body += chunk;
    });
    req.on("end", () => {
      count += 1;
      let userText = "";
      try {
        const parsed = JSON.parse(body) as {
          messages?: Array<{ role?: string; content?: string }>;
        };
        userText = parsed.messages?.find((m) => m.role === "user")?.content ?? "";
      } catch {
        userText = body;
      }
      const memberIds = [...userText.matchAll(/^E(\d+) /gm)].map((m) => `E${m[1]}`);
      const content =
        memberIds.length >= 2
          ? JSON.stringify({
              groups: [
                {
                  exclude: [],
                  members: memberIds,
                  topic: "排练厅重复出票排查",
                  event_type: "observed",
                  target_ref: memberIds[1],
                  rationale: "同项目排练厅出票记录",
                },
              ],
            })
          : JSON.stringify({ concepts: [], relations: [], clusters: [] });
      res.writeHead(200, { "content-type": "application/json" });
      res.end(
        JSON.stringify({
          id: `mock-${count}`,
          model: "e2e-v37-mock",
          choices: [{ index: 0, message: { role: "assistant", content }, finish_reason: "stop" }],
          usage: { prompt_tokens: 10, completion_tokens: 10, total_tokens: 20 },
        }),
      );
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
  const addr = server.address();
  const port = typeof addr === "object" && addr ? addr.port : 0;
  return {
    baseUrl: `http://127.0.0.1:${port}/v1`,
    callCount: () => count,
    stop: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

async function fetchJson<T>(url: string, init?: RequestInit): Promise<{ status: number; body: T }> {
  const res = await fetch(url, init);
  const body = (await res.json()) as T;
  return { status: res.status, body };
}

async function findDocId(apiBaseUrl: string, relPath: string): Promise<string> {
  const { status, body } = await fetchJson<{
    items: Array<{ id: string; relative_path: string }>;
  }>(`${apiBaseUrl}${API_PATHS.DOCUMENTS_TREE}`);
  expect(status).toBe(200);
  const found = body.items.find((item) => item.relative_path === relPath);
  if (found) return found.id;
  throw new Error(`document not found: ${relPath}`);
}

async function waitForPackWithGroups(
  apiBaseUrl: string,
  docId: string,
): Promise<ReturnType<typeof DocumentEvidencePackResponseSchema.parse>> {
  let last: ReturnType<typeof DocumentEvidencePackResponseSchema.parse> | null = null;
  for (let i = 0; i < 60; i++) {
    const { status, body } = await fetchJson<unknown>(
      `${apiBaseUrl}/api/documents/${encodeURIComponent(docId)}/evidence-pack`,
    );
    expect(status).toBe(200);
    last = DocumentEvidencePackResponseSchema.parse(body);
    if (last.pack.groups.length > 0) return last;
    await new Promise((r) => setTimeout(r, 150));
  }
  throw new Error(`evidence pack remained empty: ${JSON.stringify(last)}`);
}

test.describe("v3.7 W6 证据复用全链集成与负例收官", () => {
  test("全链闭环：实扫→自动整理→两处对照原文回源→撤权停发→原文/真身零改写", async ({ page }) => {
    const model = await startEvidenceMockModel();
    const stack: IsolatedFullStackHandle = await startIsolatedFullStack({
      seedNotes: false,
      seedInitialConcept: false,
      seedExcludedNoise: false,
    });
    try {
      const inspectPath = writeTextFile(
        stack.vault.dir,
        "东馆/巡检.md",
        "---\nproject: 东馆\n---\n排练厅打印两张票，想再查关闭重发后的结果。\n",
      );
      const retestPath = writeTextFile(
        stack.vault.dir,
        "东馆/复验.md",
        "---\nproject: 东馆\n---\n排练厅打印两张票的问题，关闭重发后试了十次，每次一张。\n",
      );
      const inspectShaBefore = sha256File(inspectPath);
      const retestShaBefore = sha256File(retestPath);
      const relationsFile = path.join(stack.vault.dir, "ontology", "relations.yaml");
      const relationsBefore = fs.existsSync(relationsFile)
        ? fs.readFileSync(relationsFile, "utf8")
        : null;

      const modelRes = await fetchJson(`${stack.apiBaseUrl}/api/settings/ai-models`, {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          default_model: { base_url: model.baseUrl, model: "e2e-v37-mock", api_key: "k" },
        }),
      });
      expect(modelRes.status).toBe(200);
      await scanLibraryViaApi(stack.apiBaseUrl);

      // 1. 设置页：默认关闭 → 选目录 → 保存并允许 → 触发单次补跑
      await page.goto(`${stack.webBaseUrl}/#/settings`, { waitUntil: "networkidle" });
      await page.getByText("语义编译").first().click();
      await expect(page.getByTestId("evidence-organize-card")).toBeVisible();
      const statusBefore = await fetchJson<{ status: { enabled: boolean } }>(
        `${stack.apiBaseUrl}${API_PATHS.SETTINGS_EVIDENCE_ORGANIZE}`,
      );
      expect(statusBefore.body.status.enabled).toBe(false);

      const enableRes = await fetchJson(
        `${stack.apiBaseUrl}${API_PATHS.SETTINGS_EVIDENCE_ORGANIZE_ENABLE}`,
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ destination: "local_loopback", local_dir_prefixes: ["东馆/"] }),
        },
      );
      expect(enableRes.status).toBe(200);
      const runOnceRes = await fetchJson(
        `${stack.apiBaseUrl}${API_PATHS.SETTINGS_EVIDENCE_ORGANIZE_RUN_ONCE}`,
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ destination: "local_loopback", local_dir_prefixes: ["东馆/"] }),
        },
      );
      expect(runOnceRes.status).toBe(200);

      const inspectId = await findDocId(stack.apiBaseUrl, "东馆/巡检.md");
      const packRes = await waitForPackWithGroups(stack.apiBaseUrl, inspectId);
      expect(packRes.pack.groups[0]?.members.length).toBeGreaterThanOrEqual(2);
      expect(packRes.organize_failed).toBe(false);

      // 2. 搜索页原段右栏「对照原文」渲染真实组并展开查看原句
      await page.goto(`${stack.webBaseUrl}/#/search?q=${encodeURIComponent("排练厅")}`, {
        waitUntil: "networkidle",
      });
      await page.getByText("排练厅打印两张票，想再查关闭重发后的结果。").last().click();
      const passageSection = page.getByTestId("comparison-passage");
      await expect(passageSection).toBeVisible();
      await passageSection
        .getByText(/查看原句/)
        .first()
        .click();
      await expect(passageSection.getByText("关闭重发后试了十次，每次一张").first()).toBeVisible();

      // 3. 数据源文档引用区默认收起，展开后呈现「对照原文」并展开查看原句
      await page.goto(`${stack.webBaseUrl}/#/sources`, { waitUntil: "networkidle" });
      await page.getByText("巡检").first().click();
      await page.getByRole("tab", { name: "引用" }).click();
      const docComparison = page.getByTestId("comparison-document");
      await expect(docComparison).toBeVisible();
      await docComparison.getByText("对照原文").first().click();
      await docComparison
        .getByText(/查看原句/)
        .first()
        .click();
      await expect(docComparison.getByText("关闭重发后试了十次，每次一张").first()).toBeVisible();

      // 4. 仅撤 AI 许可：保留本机证据，新增笔记实扫零送模
      const disableRes = await fetchJson(
        `${stack.apiBaseUrl}${API_PATHS.SETTINGS_EVIDENCE_ORGANIZE_DISABLE}`,
        { method: "POST" },
      );
      expect(disableRes.status).toBe(200);
      const callsAfterDisable = model.callCount();
      writeTextFile(
        stack.vault.dir,
        "东馆/撤权后新增.md",
        "---\nproject: 东馆\n---\n排练厅打印两张票，撤权后新增不得送模。\n",
      );
      await scanLibraryViaApi(stack.apiBaseUrl);
      await new Promise((r) => setTimeout(r, 300));
      expect(model.callCount()).toBe(callsAfterDisable);
      const packAfterDisable = await waitForPackWithGroups(stack.apiBaseUrl, inspectId);
      expect(packAfterDisable.pack.groups.length).toBeGreaterThan(0);

      // 5. 原 Markdown、concepts/、relations.yaml 零写入
      expect(sha256File(inspectPath)).toBe(inspectShaBefore);
      expect(sha256File(retestPath)).toBe(retestShaBefore);
      const conceptsDir = path.join(stack.vault.dir, "concepts");
      expect(fs.existsSync(conceptsDir) ? fs.readdirSync(conceptsDir) : []).toEqual([]);
      const relationsAfter = fs.existsSync(relationsFile)
        ? fs.readFileSync(relationsFile, "utf8")
        : null;
      expect(relationsAfter).toBe(relationsBefore);
    } finally {
      await stack.stop();
      await model.stop();
    }
  });

  test("重启保持、删除重建 index.sqlite 不丢历史、A→B→A 切库隔离与排除/404 负例", async () => {
    const model = await startEvidenceMockModel();
    const vaultA = createIsolatedVault({ seedInitialConcept: false, seedNotes: false });
    const vaultB = createIsolatedVault({ seedInitialConcept: false, seedNotes: false });
    const regDir = fs.mkdtempSync(path.join(os.tmpdir(), "cheeses-v37-w6-reg-"));
    const registryPath = path.join(regDir, "libraries.json");

    writeTextFile(
      vaultA.dir,
      "东馆/巡检.md",
      "---\nproject: 东馆\n---\n排练厅打印两张票，想再查关闭重发后的结果。\n",
    );
    writeTextFile(
      vaultA.dir,
      "东馆/复验.md",
      "---\nproject: 东馆\n---\n排练厅打印两张票的问题，关闭重发后试了十次，每次一张。\n",
    );
    writeTextFile(
      vaultB.dir,
      "北馆/记录.md",
      "---\nproject: 北馆\n---\n北馆独立测试记录，与东馆无关。\n",
    );

    let server1: Awaited<ReturnType<typeof startIsolatedServer>> | undefined;
    try {
      server1 = await startIsolatedServer({
        vaultDir: vaultA.dir,
        extraEnv: { CHEESES_LIBRARY_REGISTRY_PATH: registryPath },
      });
      const modelRes = await fetchJson(`${server1.baseUrl}/api/settings/ai-models`, {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          default_model: { base_url: model.baseUrl, model: "e2e-v37-mock", api_key: "k" },
        }),
      });
      expect(modelRes.status).toBe(200);
      await scanLibraryViaApi(server1.baseUrl);
      const enableRes = await fetchJson(
        `${server1.baseUrl}${API_PATHS.SETTINGS_EVIDENCE_ORGANIZE_ENABLE}`,
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ destination: "local_loopback", local_dir_prefixes: ["东馆/"] }),
        },
      );
      expect(enableRes.status).toBe(200);
      const runOnceRes = await fetchJson(
        `${server1.baseUrl}${API_PATHS.SETTINGS_EVIDENCE_ORGANIZE_RUN_ONCE}`,
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ destination: "local_loopback", local_dir_prefixes: ["东馆/"] }),
        },
      );
      expect(runOnceRes.status).toBe(200);
      const inspectIdA = await findDocId(server1.baseUrl, "东馆/巡检.md");
      const beforeRestart = await waitForPackWithGroups(server1.baseUrl, inspectIdA);
      const seqBefore = beforeRestart.pack.groups[0]!.members.map((m) => m.source_sequence).sort();

      // 1. 不存在文档 404 负例
      const missingRes = await fetchJson(
        `${server1.baseUrl}/api/documents/nonexistent-id/evidence-pack`,
      );
      expect(missingRes.status).toBe(404);

      // 2. 删除 index.sqlite 并重启：确认真实删除与重建，且历史证据与序号不变
      await server1.stop();
      server1 = undefined;
      const indexFile = path.join(vaultA.dir, ".cheeses", "index.sqlite");
      expect(fs.existsSync(indexFile)).toBe(true);
      fs.rmSync(indexFile, { force: true });
      expect(fs.existsSync(indexFile)).toBe(false);

      server1 = await startIsolatedServer({
        vaultDir: vaultA.dir,
        extraEnv: { CHEESES_LIBRARY_REGISTRY_PATH: registryPath },
      });
      await scanLibraryViaApi(server1.baseUrl);
      expect(fs.existsSync(indexFile)).toBe(true);
      const afterRebuild = await waitForPackWithGroups(server1.baseUrl, inspectIdA);
      const seqAfter = afterRebuild.pack.groups[0]!.members.map((m) => m.source_sequence).sort();
      expect(seqAfter).toEqual(seqBefore);

      // 3. 切库到 B：注册并切换后 B 独立扫描，查询 B 不出现 A 证据，切回 A 完好
      const regB = await fetchJson<{ library: { id: string }; active_library_id: string }>(
        `${server1.baseUrl}${API_PATHS.LIBRARIES}`,
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ root_path: vaultB.dir, display_name: "Vault B" }),
        },
      );
      expect(regB.status).toBe(201);
      const libAId = regB.body.active_library_id;
      const switchToB = await fetchJson(
        `${server1.baseUrl}/api/libraries/${encodeURIComponent(regB.body.library.id)}/switch`,
        { method: "POST" },
      );
      expect(switchToB.status).toBe(200);
      await scanLibraryViaApi(server1.baseUrl);
      const docIdB = await findDocId(server1.baseUrl, "北馆/记录.md");
      const packB = await fetchJson<unknown>(
        `${server1.baseUrl}/api/documents/${encodeURIComponent(docIdB)}/evidence-pack`,
      );
      expect(DocumentEvidencePackResponseSchema.parse(packB.body).pack.groups).toEqual([]);

      // 切回 A 验证证据仍在
      const switchBackA = await fetchJson(
        `${server1.baseUrl}/api/libraries/${encodeURIComponent(libAId)}/switch`,
        { method: "POST" },
      );
      expect(switchBackA.status).toBe(200);
      const packBackA = await waitForPackWithGroups(server1.baseUrl, inspectIdA);
      expect(packBackA.pack.groups.length).toBeGreaterThan(0);

      // 4. 主动排除目录：清理片段原文后知识包不可见（404），重开目录后重采恢复可见（200 空包）
      const exclRes = await fetchJson(`${server1.baseUrl}${API_PATHS.SETTINGS_IGNORE_PATHS}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ path_prefix: "东馆/" }),
      });
      expect(exclRes.status).toBe(200);
      const excludedPack = await fetchJson(
        `${server1.baseUrl}/api/documents/${encodeURIComponent(inspectIdA)}/evidence-pack`,
      );
      expect(excludedPack.status).toBe(404);

      const reopenRes = await fetchJson(`${server1.baseUrl}${API_PATHS.SETTINGS_IGNORE_PATHS}`, {
        method: "DELETE",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ path_prefix: "东馆/" }),
      });
      expect(reopenRes.status).toBe(200);
      const reopenedPack = await fetchJson<unknown>(
        `${server1.baseUrl}/api/documents/${encodeURIComponent(inspectIdA)}/evidence-pack`,
      );
      expect(reopenedPack.status).toBe(200);
      expect(DocumentEvidencePackResponseSchema.parse(reopenedPack.body).pack.groups).toEqual([]);
    } finally {
      if (server1) await server1.stop();
      await model.stop();
      vaultA.cleanup();
      vaultB.cleanup();
      fs.rmSync(regDir, { recursive: true, force: true });
    }
  });
});
