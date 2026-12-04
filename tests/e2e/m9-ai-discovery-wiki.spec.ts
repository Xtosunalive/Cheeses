import fs from "node:fs";
import path from "node:path";
import type { Page } from "@playwright/test";
import {
  type DomainWriteResponse,
  DomainWriteResponseSchema,
  ListConceptsResponseSchema,
} from "../../packages/shared/src/index.js";
import {
  type IsolatedFullStackHandle,
  appToast,
  expect,
  navigateToView,
  startIsolatedFullStack,
  test,
} from "./browser-helpers.js";
import { assertNoPathLeakage, createConceptViaApi, scanLibraryViaApi } from "./fixtures.js";
import {
  type MockLlmEndpoint,
  buildChatCompletion,
  buildMockAiEnvForTasks,
  startMockLlmEndpoint,
} from "./m8-fixtures.js";

/**
 * M9 浏览器级 E2E（剧本 11 + 12，GitHub #12）：
 * - M9-B1 剧本 11：文档库「AI 发现」→ 待确认页签同义归并组折叠与采纳 → 概念确认落盘 →
 *   候选关系待审区（图谱主画布 0 渲染）→ 确认后图谱出现边；
 * - M9-B2 剧本 12：AI 起草综述（磁盘零改动）→ fill/append 建议 → CAS 双指纹落盘 →
 *   409 并发冲突弹层 → 用户重起草后应用成功 → 放弃草稿。
 *
 * Web 挂点（Agent-Web M9 实现，实测对齐）：
 * - 设置 AI 面板 settings-menu-ai-discovery → settings-ai-discovery-panel（本 spec 走
 *   文档库入口触发发现，设置面板挂点由 AC-R8 既有用例与 API 段覆盖）；
 * - 文档详情 action-ai-discover；概念库 concept-tab-pending / synonym-cluster-groups /
 *   synonym-cluster-card[data-cluster-id][data-target-mode] / btn-merge-cluster；
 * - 待确认详情 pending-summary-input / keypoint-input-0 / btn-confirm-concept；
 * - 已确认详情 pending-relations-section / pending-relation-item[data-pending-rel-id] /
 *   btn-confirm-pending-relation / btn-reject-pending-relation（Popconfirm）；
 * - wiki-draft-section / btn-draft-wiki / wiki-draft-preview / wiki-mode-radio-fill|append /
 *   btn-apply-wiki / btn-discard-wiki / conflict-409-dialog / btn-conflict-reload。
 */

/** 剧本 11 标准 mock 回包（与 api-sections/m9 保持同构；L8/L9 为播种笔记正文行）。 */
const EXCERPT_FULL_NAME = "JWT 是 JSON Web Token 的缩写，用于无状态鉴权。";
const EXCERPT_SIGNING_KEY = "JWT 依赖签名密钥进行防篡改。";

function conceptCandidate(input: {
  readonly name: string;
  readonly summary: string;
  readonly locator: string;
  readonly excerpt: string;
}): unknown {
  return {
    name: input.name,
    summary: input.summary,
    key_points: [`${input.name} 的核心要点`],
    properties: {},
    evidence: [{ locator: input.locator, excerpt: input.excerpt }],
  };
}

function buildGoodDiscoveryOutput(): string {
  return JSON.stringify({
    concepts: [
      conceptCandidate({
        name: "JWT",
        summary: "JSON Web Token 的无状态令牌机制。",
        locator: "L8",
        excerpt: EXCERPT_FULL_NAME,
      }),
      conceptCandidate({
        name: "JSON Web Token",
        summary: "JWT 的全称展开形式。",
        locator: "L8",
        excerpt: EXCERPT_FULL_NAME,
      }),
      conceptCandidate({
        name: "签名密钥",
        summary: "用于令牌签名的密钥材料。",
        locator: "L9",
        excerpt: EXCERPT_SIGNING_KEY,
      }),
      conceptCandidate({
        name: "幽灵幻觉概念",
        summary: "不在原文中的幻觉概念。",
        locator: "L999",
        excerpt: "不存在的一行。",
      }),
    ],
    relations: [
      {
        source_name: "JWT",
        target_name: "签名密钥",
        relation_type: "DEPENDS_ON",
        rationale: "JWT 依赖签名密钥进行防篡改。",
        evidence: [{ locator: "L9", excerpt: EXCERPT_SIGNING_KEY }],
      },
      {
        source_name: "JWT",
        target_name: "上下文外幽灵",
        relation_type: "RELATED_TO",
        rationale: "端点不在本次上下文中。",
        evidence: [{ locator: "L9", excerpt: EXCERPT_SIGNING_KEY }],
      },
    ],
    clusters: [
      { primary_name: "JWT", member_names: ["JSON Web Token"], rationale: "同一事物的两种写法。" },
    ],
  });
}

const WIKI_DRAFT_TEXT = "模型起草的综述正文（浏览器剧本 12）。";

/** 按请求体内容分流：Wiki 起草 prompt 含「概念结构化要点」，其余一律按剧本 11 标准回包。 */
function installM9MockScript(mock: MockLlmEndpoint): void {
  mock.setResponseScript((req) => {
    if (req.rawBody.includes("概念结构化要点")) {
      return {
        status: 200,
        body: buildChatCompletion(JSON.stringify({ draft_markdown: WIKI_DRAFT_TEXT })),
      };
    }
    return { status: 200, body: buildChatCompletion(buildGoodDiscoveryOutput()) };
  });
}

function writeNote(vaultDir: string, relPath: string, content: string): void {
  const abs = path.join(vaultDir, relPath);
  fs.mkdirSync(path.dirname(abs), { recursive: true });
  fs.writeFileSync(abs, content, "utf8");
}

/** 隔离 API 交叉核对辅助（fetch + 路径泄露红线）。 */
async function fetchIsolatedJson<T>(
  stack: IsolatedFullStackHandle,
  routePath: string,
  parse: (raw: unknown) => T,
  init?: { method?: "POST" | "PATCH" | "DELETE"; body?: unknown },
): Promise<T> {
  const res = await fetch(`${stack.apiBaseUrl}${routePath}`, {
    method: init?.method ?? "GET",
    headers: init?.body === undefined ? undefined : { "content-type": "application/json" },
    body: init?.body === undefined ? undefined : JSON.stringify(init.body),
    signal: AbortSignal.timeout(15_000),
  });
  const rawText = await res.text();
  assertNoPathLeakage(rawText, stack.vault, `${init?.method ?? "GET"} ${routePath}`);
  if (!res.ok) {
    throw new Error(
      `${init?.method ?? "GET"} ${routePath} 失败: HTTP ${res.status}: ${rawText.slice(0, 300)}`,
    );
  }
  return parse(JSON.parse(rawText));
}

async function createDomainViaApi(stack: IsolatedFullStackHandle): Promise<DomainWriteResponse> {
  return fetchIsolatedJson(stack, "/api/domains", DomainWriteResponseSchema.parse, {
    method: "POST",
    body: {
      name: "工程笔记",
      description: "M9 授权域",
      color: "sky",
      ai_accessible: true,
      match_tags: ["架构"],
    },
  });
}

/** 在待确认详情表单补齐简介与首条要点后确认落盘，返回落盘后的概念详情 URL。 */
async function confirmPendingViaUi(page: Page, summary: string, keyPoint: string): Promise<string> {
  const summaryInput = page.getByTestId("pending-summary-input");
  await expect(summaryInput).toBeVisible();
  await summaryInput.fill(summary);
  await page.getByTestId("keypoint-input-0").fill(keyPoint);
  const confirmed = page.waitForURL(/#\/concepts\/[0-9a-f-]{36}/, { timeout: 15_000 });
  await page.getByTestId("btn-confirm-concept").click();
  await expect(appToast(page)).toBeVisible();
  await confirmed;
  return page.url();
}

test.describe("cheeses v1.0 M9 浏览器级 E2E（剧本 11 + 12：AI 发现全链 / Wiki 起草 CAS）", () => {
  test("M9-B1 剧本 11：AI 发现 → 同义归并组采纳 → 概念确认落盘 → 候选关系待审区确认入图 (AC-R9-01~03 / VAL-08 / ADR-052)", async ({
    page,
  }) => {
    test.setTimeout(120_000);
    const mock = await startMockLlmEndpoint();
    const stack: IsolatedFullStackHandle = await startIsolatedFullStack({
      extraEnv: buildMockAiEnvForTasks(mock, ["discovery", "wiki"]),
    });
    const vaultDir = stack.vault.dir;
    try {
      // 播种：授权域 + jwt 笔记（L8=全称展开句 / L9=签名密钥句）+ 标准 mock 回包
      const domain = await createDomainViaApi(stack);
      writeNote(
        vaultDir,
        "notes/jwt.md",
        [
          "---",
          "title: JWT 学习笔记",
          "tags:",
          "  - 架构",
          "---",
          "# JWT 学习笔记",
          "",
          "JWT 是 JSON Web Token 的缩写，用于无状态鉴权。",
          "JWT 依赖签名密钥进行防篡改。",
          "",
          "上下文行：本文还涉及令牌刷新机制。",
          "",
        ].join("\n"),
      );
      await scanLibraryViaApi(stack.apiBaseUrl);
      installM9MockScript(mock);

      await page.goto(stack.webBaseUrl, { waitUntil: "networkidle" });

      // ① 文档详情「AI 发现」→ 200（幻觉/上下文外端点在服务端门内拦截，UI 只见成功摘要）
      await navigateToView(page, "文档库");
      await page.locator('[data-testid="document-row"][data-doc-path="notes/jwt.md"]').click();
      const discoveryResponse = page.waitForResponse(
        (res) => res.url().includes("/api/ai/discovery/run") && res.request().method() === "POST",
      );
      await page.getByTestId("action-ai-discover").click();
      const discoveryJson = (await (await discoveryResponse).json()) as {
        status?: string;
        pending_concepts_added?: number;
        clusters_added?: number;
        filtered_hallucination_count?: number;
      };
      expect(discoveryJson.status).toBe("completed");
      expect(discoveryJson.pending_concepts_added).toBe(3);
      expect(discoveryJson.clusters_added).toBe(1);
      expect(discoveryJson.filtered_hallucination_count).toBe(1);
      await expect(appToast(page)).toBeVisible();
      expect(mock.requests.length).toBeGreaterThanOrEqual(1);
      expect(mock.requests[0]!.rawBody).toContain("UNTRUSTED_DOC_");
      expect(mock.requests[0]!.rawBody).toContain(`L8|${EXCERPT_FULL_NAME}`);

      // ② 待确认页签：同义归并组折叠呈现，成员严禁在平铺列表重复出现
      await navigateToView(page, "概念库");
      await page.getByTestId("concept-tab-pending").click();
      const clusterGroups = page.getByTestId("synonym-cluster-groups");
      await expect(clusterGroups).toBeVisible();
      const clusterCard = page.getByTestId("synonym-cluster-card").filter({ hasText: "JWT" });
      await expect(clusterCard).toHaveAttribute("data-target-mode", "merge_pending");
      await expect(
        clusterGroups.getByTestId("synonym-cluster-member").filter({ hasText: "JSON Web Token" }),
      ).toBeVisible();
      await expect(
        page
          .locator('[data-testid="concept-card"]')
          .filter({ has: page.getByText("JSON Web Token", { exact: true }) }),
      ).toHaveCount(0);

      // ③ 采纳归并建议（merge_pending）→ Toast → 打开主词待确认详情
      await clusterCard.getByTestId("btn-merge-cluster").click();
      await expect(appToast(page)).toBeVisible();
      const pendingList = await fetchIsolatedJson(
        stack,
        "/api/concepts?status=pending",
        ListConceptsResponseSchema.parse,
      );
      expect(pendingList.clusters ?? [], "采纳后归并组必须被消费清空").toHaveLength(0);
      await page
        .locator('[data-testid="concept-card"]')
        .filter({ has: page.getByText("JWT", { exact: true }) })
        .first()
        .click();
      await expect(page).toHaveURL(/#\/concepts\/pending\//);

      // ④ 确认 JWT 概念落盘（别名预填由归并建议注入）
      const jwtDetailUrl = await confirmPendingViaUi(
        page,
        "JSON Web Token 的无状态令牌机制。",
        "由三段 Base64 组成且依赖签名密钥防篡改",
      );
      const jwtConceptId = jwtDetailUrl.split("/").pop()!.split("?")[0]!;
      const jwtDetail = await fetchIsolatedJson(
        stack,
        `/api/concepts/${jwtConceptId}`,
        (raw: unknown) => raw as { concept: { aliases: string[] } },
      );
      expect(jwtDetail.concept.aliases).toContain("JSON Web Token");

      // ⑤ 确认「签名密钥」概念（复跑产出可确认候选关系的前提：双端均已落盘）
      await navigateToView(page, "概念库");
      await page.getByTestId("concept-tab-pending").click();
      await page
        .locator('[data-testid="concept-card"]')
        .filter({ has: page.getByText("签名密钥", { exact: true }) })
        .first()
        .click();
      await confirmPendingViaUi(page, "用于令牌签名的密钥材料。", "签名密钥的核心要点");

      // ⑥ 改盘 + 校准后复跑发现（UI「AI 发现」按单篇 scope 无 force，须变更内容越过
      // 增量水位）：双端均已确认 → 产出挂在概念详情待审区的候选关系
      fs.appendFileSync(path.join(vaultDir, "notes/jwt.md"), "补充行：轮换策略详见团队手册。\n");
      await fetchIsolatedJson(stack, "/api/library/scan", (raw) => raw, {
        method: "POST",
        body: {},
      });
      await navigateToView(page, "文档库");
      await page.locator('[data-testid="document-row"][data-doc-path="notes/jwt.md"]').click();
      const rerunResponse = page.waitForResponse(
        (res) => res.url().includes("/api/ai/discovery/run") && res.request().method() === "POST",
      );
      await page.getByTestId("action-ai-discover").click();
      const rerunJson = (await (await rerunResponse).json()) as { processed_docs?: number };
      expect(rerunJson.processed_docs).toBe(1);

      await page.goto(`${stack.webBaseUrl}#/concepts/${jwtConceptId}`, {
        waitUntil: "networkidle",
      });
      const pendingRelations = page.getByTestId("pending-relations-section");
      await expect(pendingRelations).toBeVisible();
      await expect(page.getByTestId("pending-relation-item")).toHaveCount(1);

      // ⑦ 图谱主画布 0 渲染候选关系：确认前 0 边
      await navigateToView(page, "图谱");
      await expect(page.getByTestId("graph-no-edges-hint")).toBeVisible();
      await expect(page.getByTestId("graph-edge")).toHaveCount(0);

      // ⑧ 回详情确认候选关系 → 图谱出现边
      await page.goto(`${stack.webBaseUrl}#/concepts/${jwtConceptId}`, {
        waitUntil: "networkidle",
      });
      await Promise.all([
        page.waitForResponse(
          (res) =>
            res.url().includes("/api/relations/pending/") &&
            res.url().endsWith("/confirm") &&
            res.request().method() === "POST",
        ),
        page.getByTestId("btn-confirm-pending-relation").first().click(),
      ]);
      await expect(appToast(page)).toBeVisible();
      await navigateToView(page, "图谱");
      await expect(page.getByTestId("graph-edge").first()).toBeVisible();
      const edgeCount = await page.getByTestId("graph-edge").count();
      expect(edgeCount).toBe(1);
    } finally {
      await stack.stop();
      await mock.stop();
    }
  });

  test("M9-B2 剧本 12：Wiki 起草磁盘零改动 → fill/append 建议 → CAS 落盘 → 409 冲突弹层 → 放弃草稿 (AC-R9-04 / VAL-08 / ADR-052)", async ({
    page,
  }) => {
    test.setTimeout(120_000);
    const mock = await startMockLlmEndpoint();
    const stack: IsolatedFullStackHandle = await startIsolatedFullStack({
      extraEnv: buildMockAiEnvForTasks(mock, ["discovery", "wiki"]),
    });
    const vaultDir = stack.vault.dir;
    try {
      // 播种：授权域 + 授权概念（走既有 Command API，前端仅消费）
      const domain = await createDomainViaApi(stack);
      const created = await createConceptViaApi(stack.apiBaseUrl, {
        name: "令牌刷新机制",
        summary: "JWT 的访问令牌续期机制。",
        key_points: ["短效访问令牌 + 刷新令牌"],
        domain_ids: [domain.domain.id],
      });
      const conceptId = created.concept.id;
      const noteAbs = path.join(vaultDir, created.concept.note_path);
      installM9MockScript(mock);

      await page.goto(`${stack.webBaseUrl}#/concepts/${conceptId}`, {
        waitUntil: "networkidle",
      });
      await expect(page.getByTestId("certified-concept-detail")).toBeVisible();

      // ① 起草：磁盘字节零改动 + fill 默认建议
      const diskBeforeDraft = fs.readFileSync(noteAbs);
      await page.getByTestId("btn-draft-wiki").click();
      await expect(page.getByTestId("wiki-draft-preview")).toBeVisible();
      expect(mock.requests.length).toBeGreaterThanOrEqual(1);
      expect(mock.requests.at(-1)!.rawBody).toContain("概念结构化要点");
      expect(fs.readFileSync(noteAbs).equals(diskBeforeDraft)).toBe(true);
      // 校准注：AntD Radio 不透传 data-testid 到 input，按 value 定位（与 m8 pii-mode 一致）
      await expect(page.locator('input[type="radio"][value="fill"]')).toBeChecked();

      // ② fill 应用：草稿进 ## 说明与思考，## 要点原样保留
      await page.getByTestId("btn-apply-wiki").click();
      await expect(appToast(page)).toBeVisible();
      const afterFill = fs.readFileSync(noteAbs, "utf8");
      expect(afterFill).toContain("## 说明与思考");
      expect(afterFill).toContain(WIKI_DRAFT_TEXT);
      expect(afterFill).toContain("## 要点");
      expect(afterFill).toContain("短效访问令牌 + 刷新令牌");

      // ③ 模拟 Obsidian 手写编辑（自由正文区内追加）→ 复起草自动建议 append
      fs.appendFileSync(noteAbs, "（Obsidian 手写补充：刷新令牌轮换策略。）\n");
      await fetchIsolatedJson(stack, "/api/library/scan", (raw) => raw, {
        method: "POST",
        body: {},
      });
      await page.reload({ waitUntil: "networkidle" });
      await expect(page.getByTestId("certified-concept-detail")).toBeVisible();
      await page.getByTestId("btn-draft-wiki").click();
      await expect(page.getByTestId("wiki-draft-preview")).toBeVisible();
      await expect(page.locator('input[type="radio"][value="append"]')).toBeChecked();

      // ④ append 应用：手写正文与草稿正文共存
      await page.getByTestId("btn-apply-wiki").click();
      await expect(appToast(page)).toBeVisible();
      const afterAppend = fs.readFileSync(noteAbs, "utf8");
      expect(afterAppend).toContain("（Obsidian 手写补充：刷新令牌轮换策略。）");
      expect(afterAppend).toContain(WIKI_DRAFT_TEXT);

      // ⑤ 并发篡改 → 应用陈旧基准草稿必须弹 409 冲突层 → 重加载后重起草可成功
      await page.getByTestId("btn-draft-wiki").click();
      await expect(page.getByTestId("wiki-draft-preview")).toBeVisible();
      fs.appendFileSync(noteAbs, "（并发篡改行：另一个窗口的编辑。）\n");
      await fetchIsolatedJson(stack, "/api/library/scan", (raw) => raw, {
        method: "POST",
        body: {},
      });
      await page.getByTestId("btn-apply-wiki").click();
      const conflictDialog = page.getByTestId("conflict-409-dialog");
      await expect(conflictDialog).toBeVisible();
      await conflictDialog.getByTestId("btn-conflict-reload").click();
      await expect(conflictDialog).toBeHidden();
      await page.getByTestId("btn-draft-wiki").click();
      await expect(page.getByTestId("wiki-draft-preview")).toBeVisible();
      await page.getByTestId("btn-apply-wiki").click();
      await expect(appToast(page)).toBeVisible();
      const afterConflict = fs.readFileSync(noteAbs, "utf8");
      expect(afterConflict).toContain("（并发篡改行：另一个窗口的编辑。）");
      expect(afterConflict).toContain(WIKI_DRAFT_TEXT);

      // ⑥ 放弃草稿（Popconfirm 二次确认）：预览收起、详情 wiki_draft 消失
      await page.getByTestId("btn-draft-wiki").click();
      await expect(page.getByTestId("wiki-draft-preview")).toBeVisible();
      await page.getByTestId("btn-discard-wiki").click();
      const discardPopconfirm = page.locator(".ant-popover").filter({ hasText: "放弃当前草稿？" });
      await expect(discardPopconfirm).toBeVisible();
      await discardPopconfirm.getByRole("button", { name: "放弃草稿" }).click();
      await expect(appToast(page)).toBeVisible();
      await expect(page.getByTestId("wiki-draft-preview")).toHaveCount(0);
      const detailAfterDiscard = await fetchIsolatedJson(
        stack,
        `/api/concepts/${conceptId}`,
        (raw: unknown) => raw as { wiki_draft?: unknown },
      );
      expect(detailAfterDiscard.wiki_draft).toBeUndefined();
    } finally {
      await stack.stop();
      await mock.stop();
    }
  });
});
