import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import type { Page } from "@playwright/test";
import { API_PATHS, apiPathHelpers } from "../../packages/shared/src/index.js";
import {
  type IsolatedFullStackHandle,
  expect,
  navigateToView,
  startIsolatedFullStack,
  test,
} from "./browser-helpers.js";
import { createConceptViaApi, getDocumentsTreeViaApi, scanLibraryViaApi } from "./fixtures.js";
import {
  type MockLlmEndpoint,
  buildChatCompletion,
  buildMockAiEnvForTasks,
  startMockLlmEndpoint,
} from "./m8-fixtures.js";

/**
 * v1.4 M14b 浏览器级隔离 E2E（剧本 16①–⑤，ADR-085 / ADR-086 / ADR-087）：
 * - ① 划词 1 击暂存：普通模式划选未建概念词 → 点「暂存概念」→ 0 抽屉、原 .md 逐字节不变、
 *   正文即时出现琥珀标注，第二行再暂存幂等追加；
 * - ② 速收模式（read-frog 移植）：打开页头「速收」开关 → 连续划选 2 个新词松手即暂存、
 *   绝不弹 selection-floating-toolbar；划选已有同名已确认概念 → 弹工具条「查看 / 关联此句 / 另建」、
 *   不造重复 pending；
 * - ③ 悬停防抖（120ms）与点击固定（0ms）概念浮卡（MoonBeam 移植 + 浅/深双主题零裁切）：
 *   悬停已标注词浮出浮卡、移入浮卡不闪退；点击已确认概念词固定浮卡并执行「移除此行出处」；
 *   点击带 AI 完整草稿（含 draft_key_points）的待确认词 1 击「确认并落盘」原地转正；
 *   点击未补全草稿的待确认词浮卡显示「补全并确认」并可就地「忽略」当场消隐；
 *   切深色主题二次验证浮卡完全在视口内零裁切；
 * - ④ 候选关系集中审阅与端点联动确认：概念库「待确认」页签可见集中候选关系区，
 *   未补全端点置灰「需先补全端点」，完整草稿端点点「联动确认」原子落盘概念与关系并在图谱可见显式边；
 * - ⑤ SQLite 运行态结构校验：`schema_version === "2.1.0"`（v2.1 M19 升位，ADR-099）且 `pending_concepts` 含 `draft_key_points_json`。
 */

function openIndexSqliteReadonly(vaultDir: string): {
  prepare(sql: string): { get(): Record<string, unknown> | undefined };
  pragma(sql: string): Array<{ name: string }>;
  close(): void;
} {
  const requireFromServer = createRequire(
    path.join(import.meta.dirname, "../../apps/server/src/app.js"),
  );
  const SqliteDb = requireFromServer("better-sqlite3") as new (
    filePath: string,
    options?: { readonly readonly?: boolean; readonly fileMustExist?: boolean },
  ) => {
    prepare(sql: string): { get(): Record<string, unknown> | undefined };
    pragma(sql: string): Array<{ name: string }>;
    close(): void;
  };
  return new SqliteDb(path.join(vaultDir, ".cheeses", "index.sqlite"), {
    readonly: true,
    fileMustExist: true,
  });
}

function writeNote(vaultDir: string, relPath: string, content: string): void {
  const abs = path.join(vaultDir, relPath);
  fs.mkdirSync(path.dirname(abs), { recursive: true });
  fs.writeFileSync(abs, content, "utf8");
}

async function selectTermInLine(page: Page, lineNo: number, term: string): Promise<void> {
  await page.evaluate(
    ({ targetLine, targetTerm }) => {
      const lineEl = document.querySelector(
        `[data-testid="document-preview"] [data-line-no="${targetLine}"]`,
      );
      if (!lineEl) throw new Error(`Line ${targetLine} not found`);
      const walker = document.createTreeWalker(lineEl, NodeFilter.SHOW_TEXT);
      let matchedNode: Text | null = null;
      let startIdx = -1;
      while (walker.nextNode()) {
        const node = walker.currentNode as Text;
        const idx = node.textContent?.indexOf(targetTerm) ?? -1;
        if (idx !== -1) {
          matchedNode = node;
          startIdx = idx;
          break;
        }
      }
      if (!matchedNode || startIdx === -1) {
        throw new Error(`Term "${targetTerm}" not found on line ${targetLine}`);
      }
      const range = document.createRange();
      range.setStart(matchedNode, startIdx);
      range.setEnd(matchedNode, startIdx + targetTerm.length);
      const sel = window.getSelection();
      sel?.removeAllRanges();
      sel?.addRange(range);
      const previewEl = document.querySelector('[data-testid="document-preview"]');
      previewEl?.dispatchEvent(new MouseEvent("mouseup", { bubbles: true }));
    },
    { targetLine: lineNo, targetTerm: term },
  );
}

async function toggleUntilDark(page: Page): Promise<void> {
  for (let i = 0; i < 3; i++) {
    const isDark = await page.evaluate(() => document.documentElement.classList.contains("dark"));
    if (isDark) return;
    await page.getByTestId("action-toggle-theme").click();
  }
  await expect
    .poll(() => page.evaluate(() => document.documentElement.classList.contains("dark")), {
      timeout: 5_000,
    })
    .toBe(true);
}

test.describe("cheeses v1.4 M14b 浏览器级 E2E（剧本 16①–⑤：低点击阅读流、悬停/点击概念浮卡与集中关系联动确认）", () => {
  test("剧本 16①–⑤ 完整闭环（隔离库 + 浅/深双主题零裁切 + 0 控制台错误）", async ({ page }) => {
    const consoleErrors: string[] = [];
    const pageErrors: string[] = [];
    page.on("console", (msg) => {
      if (msg.type() === "error" && !msg.text().startsWith("Warning: [antd:")) {
        consoleErrors.push(msg.text());
      }
    });
    page.on("pageerror", (err) => {
      pageErrors.push(err.message);
    });

    const mockLlm: MockLlmEndpoint = await startMockLlmEndpoint();
    mockLlm.setResponseScript((req) => {
      const messages =
        (req.json as { messages?: Array<{ role: string; content: string }> } | null)?.messages ??
        [];
      const userText = messages.find((m) => m.role === "user")?.content ?? "";
      // 断言 M14a 本机补料参考词表已注入（已确认「死信队列」命中原文）
      if (!userText.includes("【本机已确认概念参考") || !userText.includes("死信队列")) {
        return { status: 500, body: { error: "Missing grounding reference block" } };
      }
      return {
        status: 200,
        body: buildChatCompletion(
          JSON.stringify({
            concepts: [
              {
                name: "指数退避",
                summary: "按指数拉长重试间隔以缓解下游瞬时过载的容错策略。",
                key_points: ["避免故障恢复期重试风暴", "常与死信队列组合使用"],
                properties: { 类别: "容错策略" },
                evidence: [
                  {
                    locator: "L5",
                    excerpt: "消费失败先走指数退避，超限后转入死信队列并触发告警探针。",
                  },
                ],
              },
              {
                name: "告警探针",
                summary: "持续监测死信队列积压并推送异常通知的运维组件。",
                key_points: ["及时发现不可恢复消息积压"],
                properties: {},
                evidence: [
                  {
                    locator: "L5",
                    excerpt: "消费失败先走指数退避，超限后转入死信队列并触发告警探针。",
                  },
                ],
              },
            ],
            relations: [
              {
                source_name: "死信队列",
                target_name: "告警探针",
                relation_type: "PAIRS_WITH",
                rationale: "死信队列配合告警探针保障异常消息可观测。",
                evidence: [
                  {
                    locator: "L5",
                    excerpt: "消费失败先走指数退避，超限后转入死信队列并触发告警探针。",
                  },
                ],
              },
            ],
            clusters: [],
          }),
        ),
      };
    });

    const stack: IsolatedFullStackHandle = await startIsolatedFullStack({
      seedNotes: false,
      seedInitialConcept: false,
      seedExcludedNoise: false,
      extraEnv: buildMockAiEnvForTasks(mockLlm, ["discovery"]),
    });

    try {
      const noteRel = "notes/resilience.md";
      const noteLines = [
        "# 韧性架构实战",
        "",
        "高并发入口常采用背压机制与令牌桶控制上游速率。",
        "服务降级时还会启用断路器与隔离舱保护核心链路。",
        "消费失败先走指数退避，超限后转入死信队列并触发告警探针。",
        "二期优化中背压机制将下沉到网关统一调度。",
        "",
      ];
      const originalContent = noteLines.join("\n");
      writeNote(stack.vault.dir, noteRel, originalContent);

      await scanLibraryViaApi(stack.apiBaseUrl);
      const tree = await getDocumentsTreeViaApi(stack.apiBaseUrl, stack.vault);
      const doc = tree.items.find((d) => d.relative_path === noteRel);
      expect(doc, "样本笔记必须入池").toBeTruthy();

      // 预置一个带本篇 L5 出处的已确认概念「死信队列」（用于验证悬停卡、解绑出处、速收防撞名与补料）
      const dlq = await createConceptViaApi(stack.apiBaseUrl, {
        name: "死信队列",
        aliases: ["DLQ"],
        summary: "隔离消费失败消息以便排查与定点重放的缓冲队列。",
        key_points: ["超过重试上限转入", "支持人工审计与重放"],
        evidence: [
          {
            document_id: doc!.id,
            relative_path: doc!.relative_path,
            content_hash: doc!.content_hash,
            locator: "L5",
            excerpt: noteLines[4]!,
          },
        ],
      });

      // 触发一次本机回环 AI 发现（带本机补料），产出「指数退避」「告警探针」两个带完整 draft_key_points 的候选 + 1 条候选关系
      const discRes = await fetch(`${stack.apiBaseUrl}${API_PATHS.AI_DISCOVERY_RUN}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ scope: "document", document_id: doc!.id }),
      });
      expect(discRes.status).toBe(200);

      // ⑤ 核验 SQLite 运行态 Schema（v2.1 M19 升位 "2.1.0"）与 draft_key_points_json 列
      const db = openIndexSqliteReadonly(stack.vault.dir);
      try {
        const ver = db.prepare("SELECT value FROM schema_meta WHERE key = 'schema_version'").get();
        expect(ver?.value).toBe("3.6.0");
        const pendingCols = db.pragma('table_info("pending_concepts")').map((c) => c.name);
        expect(pendingCols).toContain("draft_key_points_json");
      } finally {
        db.close();
      }

      // 打开文档详情页
      await page.goto(`${stack.webBaseUrl}/#/sources/${encodeURIComponent(doc!.id)}`);
      await expect(page.getByTestId("document-preview")).toBeVisible();

      // ① 普通模式划词 1 击「暂存概念」（0 抽屉、原 .md 逐字节不变、正文立即出现琥珀标注）
      await selectTermInLine(page, 3, "背压机制");
      await expect(page.getByTestId("selection-floating-toolbar")).toBeVisible();
      await page.getByTestId("selection-stash-pending-btn").click();
      await expect(page.getByTestId("selection-floating-toolbar")).toBeHidden();
      await expect(page.locator('[data-concept-key="pending::背压机制"]').first()).toBeVisible();
      expect(fs.readFileSync(path.join(stack.vault.dir, noteRel), "utf8")).toBe(originalContent);

      // ② 开启「速收模式」（M41：开关收进页头「···」更多面板）：连划 2 个新词松手即暂存、
      // 绝不弹浮条；划已有已确认词「死信队列」仍弹工具条不造重复 pending
      await page.getByTestId("document-header-more").click();
      await page.getByTestId("toggle-quick-stash-mode").click();
      await page.keyboard.press("Escape");
      await selectTermInLine(page, 3, "令牌桶");
      await expect(page.getByTestId("selection-floating-toolbar")).toBeHidden();
      await expect(page.locator('[data-concept-key="pending::令牌桶"]').first()).toBeVisible();

      await selectTermInLine(page, 4, "断路器");
      await expect(page.getByTestId("selection-floating-toolbar")).toBeHidden();
      await expect(page.locator('[data-concept-key="pending::断路器"]').first()).toBeVisible();

      await selectTermInLine(page, 5, "死信队列");
      await expect(page.getByTestId("selection-floating-toolbar")).toBeVisible();
      await expect(page.getByTestId("selection-inspect-existing-btn")).toBeVisible();
      await page.keyboard.press("Escape");
      await expect(page.getByTestId("selection-floating-toolbar")).toBeHidden();

      // 关闭速收模式
      await page.getByTestId("document-header-more").click();
      await page.getByTestId("toggle-quick-stash-mode").click();
      await page.keyboard.press("Escape");

      // ③ 悬停防抖与点击固定概念浮卡（浅色主题 + 深色主题）
      // 3a. 悬停已确认词「死信队列」→ 120ms 后自动浮出概念卡，移入浮卡不关闭
      const dlqPill = page.locator(`[data-concept-key="certified::${dlq.concept.id}"]`).first();
      await dlqPill.hover();
      const hoverCard = page.getByTestId("concept-hover-card");
      await expect(hoverCard).toBeVisible();
      await expect(hoverCard).toHaveAttribute("data-concept-kind", "certified");
      await expect(hoverCard).toContainText("超过重试上限转入");
      await hoverCard.hover();
      await page.waitForTimeout(260);
      await expect(hoverCard).toBeVisible();

      // 3b. 点击已确认词「死信队列」固定浮卡 → 点「移除此行出处」解绑 L5 出处
      await dlqPill.click();
      await expect(hoverCard).toHaveAttribute("data-pinned", "true");
      await expect(page.getByTestId("hover-card-remove-evidence-btn")).toBeVisible();
      await page.getByTestId("hover-card-remove-evidence-btn").click();
      await expect(hoverCard).toBeHidden();

      // 3c. 点击带完整 AI 草稿的待确认词「指数退避」→ 浮卡展示草稿要点并 1 击「确认并落盘」原地转正
      const backoffPill = page.locator('[data-concept-key="pending::指数退避"]').first();
      await backoffPill.click();
      await expect(hoverCard).toBeVisible();
      await expect(hoverCard).toHaveAttribute("data-pinned", "true");
      await expect(hoverCard).toContainText("避免故障恢复期重试风暴");
      await page.getByTestId("hover-card-confirm-btn").click();
      await expect(hoverCard).toBeHidden();
      // 转正后 L5 仍有正式概念高亮（不再是 pending::指数退避）
      await expect(page.locator('[data-concept-key="pending::指数退避"]')).toHaveCount(0);

      // 3d. 点击手动暂存（草稿未补全）的「断路器」→ 浮卡显示「补全并确认」并点「忽略」当场消隐
      const breakerPill = page.locator('[data-concept-key="pending::断路器"]').first();
      await breakerPill.click();
      await expect(hoverCard).toBeVisible();
      await expect(page.getByTestId("hover-card-complete-btn")).toBeVisible();
      await page.getByTestId("hover-card-reject-btn").click();
      await page.locator(".ant-popconfirm-buttons .ant-btn-primary").click();
      await expect(hoverCard).toBeHidden();
      await expect(page.locator('[data-concept-key="pending::断路器"]')).toHaveCount(0);

      // 3e. 切换深色主题，再次固定浮卡并校验视口内零裁切
      await toggleUntilDark(page);
      const tokenBucketPill = page.locator('[data-concept-key="pending::令牌桶"]').first();
      await tokenBucketPill.click();
      await expect(hoverCard).toBeVisible();
      const box = await hoverCard.boundingBox();
      expect(box, "深色主题下概念浮卡必须有有效几何边界").toBeTruthy();
      expect(box!.x).toBeGreaterThanOrEqual(0);
      expect(box!.y).toBeGreaterThanOrEqual(0);
      expect(box!.x + box!.width).toBeLessThanOrEqual(1440);
      expect(box!.y + box!.height).toBeLessThanOrEqual(900);
      await page.keyboard.press("Escape");
      await expect(hoverCard).toBeHidden();

      // ④ 进概念库「待确认」页签 → 见到集中待确认候选关系区 → 对「死信队列 -> 告警探针」执行「联动确认」
      await navigateToView(page, "概念库");
      await page.getByTestId("concept-tab-pending").click();
      const centralRelSection = page.getByTestId("central-pending-relations-section");
      await expect(centralRelSection).toBeVisible();
      await expect(centralRelSection).toContainText("死信队列");
      await expect(centralRelSection).toContainText("告警探针");

      await page.getByTestId("btn-cascade-confirm-pending-relation").click();
      await page.locator(".ant-popconfirm-buttons .ant-btn-primary").click();
      await expect(centralRelSection).toBeHidden();

      // 核验后端图谱已包含显式边，且原始文档逐字节 0 改动
      const graphRes = await fetch(`${stack.apiBaseUrl}${API_PATHS.GRAPH}`);
      const graphBody = (await graphRes.json()) as { edges: Array<{ relation_type: string }> };
      expect(graphBody.edges.some((e) => e.relation_type === "PAIRS_WITH")).toBe(true);
      expect(fs.readFileSync(path.join(stack.vault.dir, noteRel), "utf8")).toBe(originalContent);

      // 核验「死信队列」已成功移除 L5 出处
      const dlqAfterRes = await fetch(
        `${stack.apiBaseUrl}${apiPathHelpers.conceptById(dlq.concept.id)}`,
      );
      const dlqAfter = (await dlqAfterRes.json()) as { evidence: unknown[] };
      expect(dlqAfter.evidence).toHaveLength(0);

      expect(consoleErrors).toEqual([]);
      expect(pageErrors).toEqual([]);
    } finally {
      await stack.stop();
      await mockLlm.stop();
    }
  });

  test("剧本 16⑥ 批量确认与批量忽略闭环（缺简介项置灰禁选、完整草稿一键落盘与原子驳回）", async ({
    page,
  }) => {
    const consoleErrors: string[] = [];
    const pageErrors: string[] = [];
    page.on("console", (msg) => {
      if (msg.type() === "error" && !msg.text().startsWith("Warning: [antd:")) {
        consoleErrors.push(msg.text());
      }
    });
    page.on("pageerror", (err) => {
      pageErrors.push(err.message);
    });

    const mockLlm: MockLlmEndpoint = await startMockLlmEndpoint();
    mockLlm.setResponseScript(() => ({
      status: 200,
      body: buildChatCompletion(
        JSON.stringify({
          concepts: [
            {
              name: "布隆过滤器",
              summary: "低内存拦截不存在键的概率型数据结构。",
              key_points: ["前置拦截缓存穿透"],
              properties: {},
              evidence: [{ locator: "L3", excerpt: "架构采用布隆过滤器、滑动窗口与零拷贝。" }],
            },
            {
              name: "滑动窗口",
              summary: "按细粒度时间片统计请求率的限流算法。",
              key_points: ["平滑固定窗口边界毛刺"],
              properties: {},
              evidence: [{ locator: "L3", excerpt: "架构采用布隆过滤器、滑动窗口与零拷贝。" }],
            },
            {
              name: "零拷贝",
              summary: "跳过用户态拷贝提升吞吐的内核传输机制。",
              key_points: ["降低上下文切换开销"],
              properties: {},
              evidence: [{ locator: "L3", excerpt: "架构采用布隆过滤器、滑动窗口与零拷贝。" }],
            },
          ],
          relations: [],
          clusters: [],
        }),
      ),
    }));

    const stack: IsolatedFullStackHandle = await startIsolatedFullStack({
      seedNotes: false,
      seedInitialConcept: false,
      seedExcludedNoise: false,
      extraEnv: buildMockAiEnvForTasks(mockLlm, ["discovery"]),
    });

    try {
      const noteRel = "notes/batch-review.md";
      const lines = [
        "# 批量审阅笔记",
        "",
        "架构采用布隆过滤器、滑动窗口与零拷贝。",
        "另附手工词。",
        "",
      ];
      writeNote(stack.vault.dir, noteRel, lines.join("\n"));

      await scanLibraryViaApi(stack.apiBaseUrl);
      const tree = await getDocumentsTreeViaApi(stack.apiBaseUrl, stack.vault);
      const doc = tree.items.find((d) => d.relative_path === noteRel)!;

      // 产出 3 个带完整草稿（ready_to_confirm=true）的 LLM 候选
      const discRes = await fetch(`${stack.apiBaseUrl}${API_PATHS.AI_DISCOVERY_RUN}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ scope: "document", document_id: doc.id }),
      });
      expect(discRes.status).toBe(200);

      // 手动暂存 1 个未补全草稿（ready_to_confirm=false）的候选
      const stashRes = await fetch(`${stack.apiBaseUrl}${API_PATHS.CONCEPTS_PENDING}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          name: "手工词",
          evidence: {
            document_id: doc.id,
            relative_path: doc.relative_path,
            content_hash: doc.content_hash,
            locator: "L4",
            excerpt: "另附手工词。",
          },
        }),
      });
      expect(stashRes.status).toBe(200);

      // ADR-095：把来源文档挂到一个知识域 → 候选建议域 = 该域，在「待我处理」归入「建议归入：<域名>」组
      const domainRes = await fetch(`${stack.apiBaseUrl}${API_PATHS.DOMAINS}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ name: "传输与缓存", linked_doc_ids: [doc.id] }),
      });
      expect(domainRes.status).toBe(200);
      const domainId = ((await domainRes.json()) as { domain: { id: string } }).domain.id;

      await page.goto(`${stack.webBaseUrl}/#/glossary?pending=1`);
      const triage = page.getByTestId("pending-triage-view");
      await expect(triage).toBeVisible();
      await expect(page.getByTestId("glossary-tree-unassigned")).toHaveCount(0);
      const candidateGroup = triage.locator(
        `[data-testid="pending-group-section"][data-group-key="__pending_suggested__:${domainId}"]`,
      );
      await expect(candidateGroup).toContainText("建议归入：传输与缓存");
      // 未选中时组头不出现批量操作区
      await expect(candidateGroup.getByTestId("pending-group-actions")).toHaveCount(0);
      // 两级就绪分段：3 个完整草稿 + 1 个未补全
      await expect(candidateGroup.locator('[data-readiness="可直接确认"]')).toContainText("3");
      await expect(candidateGroup.locator('[data-readiness="需先补全"]')).toContainText("1");

      // 未补全的「手工词」置灰禁选
      const disabledCheckboxes = page.getByTestId("pending-batch-checkbox-disabled");
      await expect(disabledCheckboxes).toHaveCount(1);
      await expect(disabledCheckboxes.first()).toBeDisabled();

      // 组头「全选本组」只选本组可直接确认的条目（不含置灰项），取消后清空本组选择
      await candidateGroup.getByTestId("pending-group-select-all").click();
      await expect(candidateGroup.getByTestId("btn-batch-confirm-concepts")).toContainText(
        "批量确认 (3)",
      );
      await candidateGroup.getByTestId("btn-batch-clear-selection").click();
      await expect(candidateGroup.getByTestId("pending-group-actions")).toHaveCount(0);

      // 勾选「布隆过滤器」与「滑动窗口」→ 一键批量确认 (2)
      await page.getByRole("checkbox", { name: "选择 布隆过滤器" }).click();
      await page.getByRole("checkbox", { name: "选择 滑动窗口" }).click();
      await expect(page.getByTestId("btn-batch-confirm-concepts")).toContainText("批量确认 (2)");
      await page.getByTestId("btn-batch-confirm-concepts").click();

      await expect(page.locator('[data-concept-name="布隆过滤器"]')).toHaveCount(0);
      await expect(page.locator('[data-concept-name="滑动窗口"]')).toHaveCount(0);

      // 批量确认逐条采用建议域：两个概念落在「传输与缓存」域，而不是默认域
      const engScopedRes = await fetch(
        `${stack.apiBaseUrl}${API_PATHS.CONCEPTS}?domain_id=${encodeURIComponent(domainId)}`,
      );
      const engScoped = (await engScopedRes.json()) as { items: Array<{ name: string }> };
      expect(engScoped.items.map((i) => i.name).sort()).toEqual(["布隆过滤器", "滑动窗口"].sort());

      // 勾选「零拷贝」→ 批量忽略 (1) + Popconfirm
      await page.getByRole("checkbox", { name: "选择 零拷贝" }).click();
      await page.getByTestId("btn-batch-reject-concepts").click();
      await page.locator(".ant-popconfirm-buttons .ant-btn-primary").click();
      await expect(page.locator('[data-concept-name="零拷贝"]')).toHaveCount(0);

      // 验证真身落盘与永久驳回记录
      const conceptsDir = path.join(stack.vault.dir, "concepts");
      const conceptFiles = fs.readdirSync(conceptsDir);
      expect(conceptFiles.some((f) => f.includes("布隆过滤器"))).toBe(true);
      expect(conceptFiles.some((f) => f.includes("滑动窗口"))).toBe(true);
      const decisionsYaml = fs.readFileSync(
        path.join(stack.vault.dir, "ontology/decisions.yaml"),
        "utf8",
      );
      expect(decisionsYaml).toContain("concept:零拷贝");

      expect(consoleErrors).toEqual([]);
      expect(pageErrors).toEqual([]);
    } finally {
      await stack.stop();
      await mockLlm.stop();
    }
  });
});
