import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import type { Page } from "@playwright/test";
import {
  API_PATHS,
  DomainWriteResponseSchema,
  GetAccessPolicyResponseSchema,
  MCP_TOOL_NOT_FOUND_MESSAGE,
  McpGetConceptOutputSchema,
  McpSearchConceptsOutputSchema,
  McpTokenCreatedResponseSchema,
  SystemStatusResponseSchema,
  UpdateAccessPolicyResponseSchema,
  apiPathHelpers,
} from "../../packages/shared/src/index.js";
import {
  type IsolatedFullStackHandle,
  appToast,
  expect,
  navigateToView,
  startIsolatedFullStack,
  test,
} from "./browser-helpers.js";
import {
  type IsolatedServerHandle,
  assertNoPathLeakage,
  createConceptViaApi,
  getDocumentsTreeViaApi,
  scanLibraryViaApi,
  startIsolatedServer,
  writeTextFile,
} from "./fixtures.js";
import {
  MOCK_API_KEY,
  MOCK_LLM_MODEL,
  type MockLlmEndpoint,
  buildChatCompletion,
  buildMockAiEnvForTasks,
  startMockLlmEndpoint,
} from "./m8-fixtures.js";

/**
 * M13 浏览器级 E2E（剧本 15 / AC-R13-01~06 / EC-16，GitHub #33 / #34）：
 * - M13-1 剧本 15①②：旧库三形态（默认域开启 / 仅标签域开启 / 显式目录域开启）`ai_accessible`
 *   保守迁移零报错零扩权 + SQLite `1.3.0` 运行态/pii_tagged 存活（重启二次核验）→
 *   设置页职责归位（知识域页零授权开关、语义编译「允许范围」卡勾「面试/」、MCP「开放范围」
 *   卡仅勾「工程笔记」）→ 首次保存后 `ontology.yaml` 原子写入 `access_policy` 并清理旧字段；
 * - M13-2 剧本 15③④⑤：AI 门 A 与 MCP 门 B 正交隔离（面试目录 AI 直通 200 / 面试域概念
 *   MCP NOT_FOUND 且 total 0 计入）→ 文档页「所属知识域」节展示 + 原地挂载/移出（零安全连坐）→
 *   范围外文档就地单次确认（one_time_consent 跑通 + 审计可查）→ 已排除目录硬拦截 →
 *   切本机回环（127.0.0.1）mock 模型后范围外直通、黑名单仍拦截。
 *
 * 挂点（契约 07 §三.9）：`document-resolved-domains` / `document-domain-row[data-domain-id]` /
 * `btn-mount-document-domain` / `btn-unmount-document-domain-*` / `ai-consent-modal` /
 * `btn-ai-consent-once` / `btn-ai-consent-allow-scope` / `ai-scope-card` / `ai-scope-migrated-hint` /
 * `btn-save-ai-scope` / `mcp-domain-checkbox-*` / `mcp-scope-card`。
 */

// ---------------------------------------------------------------------------
// 隔离与脱敏红线（沿 m9/m10 既有夹具模式：os.tmpdir() + 全随机端口）
// ---------------------------------------------------------------------------

async function fetchStackJson<T>(
  stack: IsolatedFullStackHandle,
  routePath: string,
  parse: (raw: unknown) => T,
  init?: { method?: "POST" | "PATCH" | "DELETE"; body?: unknown },
): Promise<T> {
  const res = await fetch(`${stack.apiBaseUrl}${routePath}`, {
    method: init?.method ?? "GET",
    headers: init?.body === undefined ? undefined : { "content-type": "application/json" },
    body: init?.body === undefined ? undefined : JSON.stringify(init.body),
    signal: AbortSignal.timeout(20_000),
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

/** 打开 设置 → 指定子页（齿轮入口 → 二级侧栏 Menu 项，与 m8 spec 同惯法）。 */
async function openSettingsPanel(
  page: Page,
  menuTestId: string,
  panelTestId: string,
): Promise<void> {
  const gear = page.getByTestId("nav-settings");
  await expect(gear).toBeVisible();
  await gear.click();
  await page.mouse.move(720, 400);
  const menuItem = page.getByTestId(menuTestId);
  await expect(menuItem).toBeVisible();
  await menuItem.click();
  await expect(page.getByTestId(panelTestId)).toBeVisible();
}

// ---------------------------------------------------------------------------
// SQLite 运行态直读（better-sqlite3 经 apps/server 依赖解析；只读打开，零写通道）
// ---------------------------------------------------------------------------

interface MinimalSqliteRow {
  readonly [key: string]: unknown;
}

interface MinimalSqliteDb {
  prepare(sql: string): {
    get: (...params: unknown[]) => MinimalSqliteRow | undefined;
    all: (...params: unknown[]) => MinimalSqliteRow[];
  };
  close(): void;
}

function openIndexSqliteReadonly(vaultDir: string): MinimalSqliteDb {
  const requireFromServer = createRequire(
    path.join(import.meta.dirname, "../../apps/server/src/app.js"),
  );
  const Database = requireFromServer("better-sqlite3") as new (
    filePath: string,
    options?: { readonly readonly?: boolean; readonly fileMustExist?: boolean },
  ) => MinimalSqliteDb;
  return new Database(path.join(vaultDir, ".cheeses/index.sqlite"), {
    readonly: true,
    fileMustExist: true,
  });
}

// ---------------------------------------------------------------------------
// M13-1 剧本 15①②：旧库保守迁移 + SQLite 存活 + 设置页职责归位 + 原子升级真身
// ---------------------------------------------------------------------------

/** 旧版三形态本体：默认域开启 / 仅标签域开启（「面试」）/ 显式目录域开启（「工程笔记」）。 */
const LEGACY_ENGINEERING_ID = "e13a0001-0000-4000-8000-0000000000a1";
const LEGACY_INTERVIEW_ID = "e13a0002-0000-4000-8000-0000000000b2";

const LEGACY_ONTOLOGY_YAML = [
  'spec_version: "1.0"',
  "ontology_version: 1",
  "domains:",
  "  - id: d0000001-0000-4000-8000-000000000001",
  "    name: 默认知识域",
  "    description: 未归类兜底",
  "    color: sky",
  "    ai_accessible: true",
  "    match_tags: []",
  "    linked_doc_ids: []",
  "    linked_dir_prefixes: []",
  `  - id: ${LEGACY_ENGINEERING_ID}`,
  "    name: 工程笔记",
  "    description: 显式目录域（旧已授权）",
  "    color: violet",
  "    ai_accessible: true",
  "    match_tags: []",
  "    linked_doc_ids: []",
  "    linked_dir_prefixes:",
  "      - 工程",
  `  - id: ${LEGACY_INTERVIEW_ID}`,
  "    name: 面试",
  "    description: 仅标签域（旧已授权，严禁放大为云端允许目录）",
  "    color: pink",
  "    ai_accessible: true",
  "    match_tags:",
  "      - 面试标签",
  "    linked_doc_ids: []",
  "    linked_dir_prefixes: []",
  "relation_types:",
  "  - key: BROADER",
  "    display_name: 上位",
  "    acyclic: true",
  "    ai_candidate: true",
  "  - key: DEPENDS_ON",
  "    display_name: 依赖",
  "    ai_candidate: true",
  "  - key: PAIRS_WITH",
  "    display_name: 关联",
  "    ai_candidate: true",
  "  - key: CONTRASTS_WITH",
  "    display_name: 对比",
  "    ai_candidate: true",
  "  - key: RELATED_TO",
  "    display_name: 相关",
  "    ai_candidate: true",
  "",
].join("\n");

test.describe("cheeses v1.3 M13 浏览器级 E2E（剧本 15：治理分层与策略解耦）", () => {
  test("M13-1 剧本 15①②：旧库三形态保守迁移零报错零扩权 + SQLite 运行态/pii_tagged 存活 → 知识域无开关/允许范围勾面试/MCP 仅勾工程笔记 → 首次保存原子升级真身 (AC-R13-01/02/04 / EC-16)", async ({
    page,
  }) => {
    test.setTimeout(240_000);
    const stack = await startIsolatedFullStack({
      prepareVault(vaultDir) {
        // 旧库真身：三形态 ai_accessible 旧 ontology.yaml + 三篇对照笔记（含一篇 PII 命中篇）
        writeTextFile(vaultDir, "ontology/ontology.yaml", LEGACY_ONTOLOGY_YAML);
        writeTextFile(
          vaultDir,
          "工程/系统设计.md",
          "# 系统设计\n\n分层架构是系统设计的骨架，依赖反转是关键手法。\n",
        );
        writeTextFile(
          vaultDir,
          "面试/算法.md",
          "# 算法面试\n\n时间复杂度是算法面试的第一道门槛。\n",
        );
        writeTextFile(
          vaultDir,
          "notes/pii-sample.md",
          [
            "---",
            "title: PII 存活样本",
            "tags: []",
            "---",
            "# PII 存活样本",
            "",
            `本篇包含示例密钥 ${MOCK_API_KEY}（虚构格式，仅用于 PII 标记存活性对照）。`,
            "",
          ].join("\n"),
        );
      },
    });
    /** 二次启动的替换服务句柄（同 vaultDir、新随机端口；仅跑 API 存活核对）。 */
    let restartedServer: IsolatedServerHandle | undefined;
    try {
      await scanLibraryViaApi(stack.apiBaseUrl);

      // --- 剧本 15①：旧库启动零报错 + 保守派生零扩权 ---
      const status = await fetchStackJson(
        stack,
        API_PATHS.SYSTEM_STATUS,
        SystemStatusResponseSchema.parse,
      );
      expect(status.load_error, "旧 ontology.yaml 必须零报错启动").toBeNull();

      const policyBefore = await fetchStackJson(
        stack,
        API_PATHS.SETTINGS_ACCESS_POLICY,
        GetAccessPolicyResponseSchema.parse,
      );
      expect(policyBefore.migrated_from_legacy, "旧库必须标记迁移态").toBe(true);
      // ai_processing 仅保守继承显式目录域绑定（默认域/仅标签域绝不放大为云端允许目录）
      expect(policyBefore.access_policy.ai_processing.allowed_dir_prefixes).toEqual(["工程"]);
      expect(policyBefore.access_policy.ai_processing.allowed_doc_ids).toEqual([]);
      // mcp_exposure 继承旧已授权自定义域（默认域结构性排除）
      expect(policyBefore.access_policy.mcp_exposure.allowed_domain_ids).toEqual([
        LEGACY_ENGINEERING_ID,
        LEGACY_INTERVIEW_ID,
      ]);
      const ontologyVersionAtBoot = policyBefore.ontology_version;

      // PII 命中篇打标（为「重启后 pii_tagged 存活」建立基线）
      const treeBefore = await getDocumentsTreeViaApi(stack.apiBaseUrl, stack.vault);
      const piiDoc = treeBefore.items.find((d) => d.relative_path === "notes/pii-sample.md");
      expect(piiDoc, "PII 样本必须入池").toBeTruthy();
      expect(piiDoc!.pii_tagged, "PII 保护默认开启：密钥样本扫描后必须带 pii_tagged").toBe(true);

      // SQLite 运行态直读：当前运行态 schema 版本 + 门禁索引 + pii_tagged 基线
      //（v2.1 M19 / ADR-099 契约 06 §5.2：index.sqlite 随 ai_audit_logs.correlation_id 升位 "2.1.0"）
      const dbBefore = openIndexSqliteReadonly(stack.vault.dir);
      const schemaVersion = dbBefore
        .prepare("SELECT value FROM schema_meta WHERE key = 'schema_version'")
        .get();
      expect(schemaVersion?.value, "SQLite schema_version 必须为 3.6.0").toBe("3.6.0");
      const mcpGateIndex = dbBefore
        .prepare(
          "SELECT name FROM sqlite_master WHERE type = 'index' AND name = 'idx_concepts_mcp_gate'",
        )
        .get();
      expect(mcpGateIndex, "v1.3 门禁索引 idx_concepts_mcp_gate 必须存在").toBeTruthy();
      const piiCountBefore = dbBefore
        .prepare("SELECT COUNT(*) AS n FROM documents WHERE pii_tagged = 1")
        .get();
      expect(Number(piiCountBefore?.n), "PII 命中篇必须在运行态留有标记").toBeGreaterThanOrEqual(1);
      const syncCountBefore = Number(
        dbBefore.prepare("SELECT COUNT(*) AS n FROM sync_logs").get()?.n,
      );
      expect(syncCountBefore, "sync_logs 运行态表必须已有同步流水").toBeGreaterThan(0);
      dbBefore.close();

      // 启动零改写基线：磁盘真身必须原样保留旧字段与「无 access_policy」形态
      const ontologyTextAtBoot = fs.readFileSync(
        path.join(stack.vault.dir, "ontology/ontology.yaml"),
        "utf8",
      );
      expect(
        ontologyTextAtBoot.includes("ai_accessible"),
        "启动只读保守迁移严禁改写磁盘真身（旧字段必须原样保留）",
      ).toBe(true);
      expect(ontologyTextAtBoot.includes("access_policy")).toBe(false);

      // --- 剧本 15②：设置页职责归位 ---
      await page.goto(stack.webBaseUrl, { waitUntil: "networkidle" });

      // ②-1 知识域归入概念库左树（设置页已撤除知识域）：域条目在列且全页零 ai_accessible 授权开关（防回潮）
      await navigateToView(page, "概念库");
      await expect(
        page.locator('[data-testid="glossary-domain-item"]', { hasText: "工程笔记" }),
      ).toBeVisible();
      await expect(
        page.locator('[data-testid="glossary-domain-item"]', { hasText: "面试" }),
      ).toBeVisible();
      await expect(page.getByRole("switch", { name: "允许 AI / MCP 访问" })).toHaveCount(0);

      // ②-2 语义编译（ADR-083 依赖时序）：未配置发现模型前只显示前置提示条、隐藏下游卡片；
      // 配置云端发现模型后渲染迁移提示条与「允许范围」卡，勾选「面试/」目录并保存
      await openSettingsPanel(page, "settings-menu-ai-discovery", "settings-ai-discovery-panel");
      await expect(page.getByTestId("ai-discovery-slot-disabled-hint")).toBeVisible();
      await expect(page.getByTestId("ai-scope-card")).toHaveCount(0);

      await fetchStackJson(
        stack,
        API_PATHS.SETTINGS_AI_MODELS,
        (raw: unknown) => raw as { models: Array<{ task: string; enabled: boolean }> },
        {
          method: "PATCH",
          body: {
            overrides: {
              discovery: {
                base_url: "https://cloud-mock.invalid/v1",
                model: MOCK_LLM_MODEL,
                api_key: MOCK_API_KEY,
              },
            },
          },
        },
      );
      await page.reload({ waitUntil: "networkidle" });
      await openSettingsPanel(page, "settings-menu-ai-discovery", "settings-ai-discovery-panel");
      await expect(page.getByTestId("ai-scope-migrated-hint")).toBeVisible();
      await expect(page.getByTestId("ai-scope-card")).toBeVisible();
      const interviewDirCheck = page.getByTestId("zone-dir-check-面试");
      await expect(interviewDirCheck).toBeVisible();
      // AntD v6：data-testid 落在 checkbox 的 <input> 本体上，直接断言/点击即可
      await expect(interviewDirCheck).not.toBeChecked();
      await expect(page.getByTestId("btn-save-ai-scope")).toBeDisabled();
      await interviewDirCheck.click();
      await expect(page.getByTestId("btn-save-ai-scope")).toBeEnabled();
      await Promise.all([
        page.waitForResponse(
          (res) =>
            res.url().includes("/api/settings/access-policy") && res.request().method() === "PATCH",
        ),
        page.getByTestId("btn-save-ai-scope").click(),
      ]);
      await expect(appToast(page)).toBeVisible();
      // 首次正式写盘完成：迁移提示条基于服务端 migrated_from_legacy 翻正——
      // 重进本子页触发重新拉取后消失（PATCH 响应不含迁移标记，本挂载内的缓存标记由刷新收敛）
      await openSettingsPanel(page, "settings-menu-ai-discovery", "settings-ai-discovery-panel");
      await expect(page.getByTestId("ai-scope-migrated-hint")).toHaveCount(0);

      // ②-3 首次保存后：生效态翻正 + 真身原子升级（access_policy 落盘 + 旧字段清理 + 版本不递增）
      const policyAfterSave = await fetchStackJson(
        stack,
        API_PATHS.SETTINGS_ACCESS_POLICY,
        GetAccessPolicyResponseSchema.parse,
      );
      expect(policyAfterSave.migrated_from_legacy).toBe(false);
      expect([...policyAfterSave.access_policy.ai_processing.allowed_dir_prefixes].sort()).toEqual([
        "工程",
        "面试",
      ]);
      expect(
        policyAfterSave.ontology_version,
        "策略写盘不递增 ontology_version（契约 06 §四）",
      ).toBe(ontologyVersionAtBoot);
      expect(policyAfterSave.access_policy.mcp_exposure.allowed_domain_ids).toEqual([
        LEGACY_ENGINEERING_ID,
        LEGACY_INTERVIEW_ID,
      ]);
      const ontologyTextAfterSave = fs.readFileSync(
        path.join(stack.vault.dir, "ontology/ontology.yaml"),
        "utf8",
      );
      expect(ontologyTextAfterSave.includes("access_policy")).toBe(true);
      expect(
        ontologyTextAfterSave.includes("ai_accessible"),
        "首次正式写盘必须原子清理旧 domain.ai_accessible 字段",
      ).toBe(false);

      // ②-4 MCP 开放范围卡：原地 Checkbox 仅保留「工程笔记」（取消迁移继承的「面试」）
      await openSettingsPanel(page, "settings-menu-mcp", "settings-mcp-panel");
      await expect(page.getByTestId("mcp-scope-card")).toBeVisible();
      const engineeringCheckbox = page.getByTestId(`mcp-domain-checkbox-${LEGACY_ENGINEERING_ID}`);
      const interviewCheckbox = page.getByTestId(`mcp-domain-checkbox-${LEGACY_INTERVIEW_ID}`);
      await expect(engineeringCheckbox).toBeChecked();
      await expect(interviewCheckbox).toBeChecked();
      await Promise.all([
        page.waitForResponse(
          (res) =>
            res.url().includes("/api/settings/access-policy") && res.request().method() === "PATCH",
        ),
        interviewCheckbox.click(),
      ]);
      await expect(interviewCheckbox).not.toBeChecked();
      await expect(engineeringCheckbox).toBeChecked();
      await expect(page.getByTestId("mcp-domains-count")).toContainText("1");

      // ②-5 终态核对：真身 access_policy 双门正交落盘（AI=工程+面试；MCP 仅工程笔记）
      const policyFinal = await fetchStackJson(
        stack,
        API_PATHS.SETTINGS_ACCESS_POLICY,
        GetAccessPolicyResponseSchema.parse,
      );
      expect([...policyFinal.access_policy.ai_processing.allowed_dir_prefixes].sort()).toEqual([
        "工程",
        "面试",
      ]);
      expect(policyFinal.access_policy.mcp_exposure.allowed_domain_ids).toEqual([
        LEGACY_ENGINEERING_ID,
      ]);

      // --- 剧本 15① 收尾：进程重启后 SQLite 运行态表与 pii_tagged 必须完整保留 ---
      // （停掉首启服务，在新随机端口对同一隔离库二次启动；web 不再参与，规避同端口复用）
      await stack.server.stop();
      restartedServer = await startIsolatedServer({ vaultDir: stack.vault.dir });
      const restartBase = restartedServer.baseUrl;
      const fetchRestartJson = async <T>(
        routePath: string,
        parse: (raw: unknown) => T,
      ): Promise<T> => {
        const res = await fetch(`${restartBase}${routePath}`, {
          signal: AbortSignal.timeout(20_000),
        });
        const rawText = await res.text();
        expect(res.ok, `重启后 GET ${routePath} 必须 200: ${rawText.slice(0, 200)}`).toBe(true);
        assertNoPathLeakage(rawText, stack.vault, `重启后 GET ${routePath}`);
        return parse(JSON.parse(rawText));
      };
      const policyAfterRestart = await fetchRestartJson(
        API_PATHS.SETTINGS_ACCESS_POLICY,
        GetAccessPolicyResponseSchema.parse,
      );
      expect(
        policyAfterRestart.migrated_from_legacy,
        "首次写盘升级固化的新格式重启后不得再报迁移态",
      ).toBe(false);
      const dbAfter = openIndexSqliteReadonly(stack.vault.dir);
      const piiCountAfter = dbAfter
        .prepare("SELECT COUNT(*) AS n FROM documents WHERE pii_tagged = 1")
        .get();
      expect(
        Number(piiCountAfter?.n),
        "重启后 pii_tagged 必须完整保留（严禁被投影重建清零）",
      ).toBeGreaterThanOrEqual(Number(piiCountBefore?.n));
      const syncCountAfter = Number(
        dbAfter.prepare("SELECT COUNT(*) AS n FROM sync_logs").get()?.n,
      );
      expect(syncCountAfter, "重启后 sync_logs 运行态必须保留").toBeGreaterThanOrEqual(
        syncCountBefore,
      );
      const auditAfterRestart = await fetchRestartJson<{ items: Array<{ category: string }> }>(
        `${API_PATHS.AUDIT_LOGS}?category=sync&limit=50`,
        (raw: unknown) => raw as { items: Array<{ category: string }> },
      );
      expect(
        auditAfterRestart.items.length,
        "重启后统一流水查询必须仍能读到既有同步流水（运行态零丢失）",
      ).toBeGreaterThanOrEqual(1);
      dbAfter.close();
    } finally {
      await restartedServer?.stop();
      await stack.stop();
    }
  });

  // ---------------------------------------------------------------------------
  // M13-2 剧本 15③④⑤：正交隔离 / 知识域卡片原地挂载 / 单次确认与审计 / 黑名单 / 回环分流
  // ---------------------------------------------------------------------------

  test("M13-2 剧本 15③④⑤：面试目录 AI 直通而面试域 MCP NOT_FOUND → 文档页所属知识域节原地挂载/移出 → 范围外单次确认+审计 → 黑名单硬拦截 → 回环模型免白名单 (AC-R13-03/05/06)", async ({
    page,
  }) => {
    test.setTimeout(240_000);
    const mock = await startMockLlmEndpoint();
    // 出域槽位指向非回环「云端形态」端点：③⑤ 的白名单门与回环分流必须真实分叉
    const stack: IsolatedFullStackHandle = await startIsolatedFullStack({
      extraEnv: buildMockAiEnvForTasks(mock, ["discovery"], { endpoint: "cloud" }),
      prepareVault(vaultDir) {
        writeTextFile(vaultDir, "面试/算法.md", "# 算法面试题\n\n动态规划是算法面试的高频主题。\n");
        writeTextFile(
          vaultDir,
          "notes/复盘架构.md",
          [
            "---",
            "title: 架构复盘",
            "tags:",
            "  - 架构",
            "---",
            "# 架构复盘",
            "",
            "复盘机制帮助团队回顾架构决策的得失。",
            "",
          ].join("\n"),
        );
        writeTextFile(
          vaultDir,
          "notes/archive/secret.md",
          "# 已排除目录样本\n\n该目录稍后被拖入黑名单，AI 必须硬拦截。\n",
        );
      },
    });
    /** 每次发现运行的合法空回包（允许/直通通道只需跑通，不需要产出候选）。 */
    const installEmptyDiscoveryScript = (endpoint: MockLlmEndpoint): void => {
      endpoint.setResponseScript(() => ({
        status: 200,
        body: buildChatCompletion(JSON.stringify({ concepts: [], relations: [], clusters: [] })),
      }));
    };

    try {
      await scanLibraryViaApi(stack.apiBaseUrl);
      const tree = await getDocumentsTreeViaApi(stack.apiBaseUrl, stack.vault);
      const docByPath = (rel: string): { id: string; content_hash: string } => {
        const found = tree.items.find((d) => d.relative_path === rel);
        expect(found, `播种笔记必须入池: ${rel}`).toBeTruthy();
        return { id: found!.id, content_hash: found!.content_hash ?? "" };
      };
      const interviewDoc = docByPath("面试/算法.md");
      const reviewDoc = docByPath("notes/复盘架构.md");
      const archiveDoc = docByPath("notes/archive/secret.md");

      // 播种双域 + 正交策略：AI 允许「面试/」；MCP 仅开放「工程笔记」
      const engineeringDomain = await fetchStackJson(
        stack,
        API_PATHS.DOMAINS,
        DomainWriteResponseSchema.parse,
        {
          method: "POST",
          body: { name: "工程笔记", description: "MCP 开放域", color: "sky", match_tags: ["架构"] },
        },
      );
      const interviewDomain = await fetchStackJson(
        stack,
        API_PATHS.DOMAINS,
        DomainWriteResponseSchema.parse,
        {
          method: "POST",
          body: {
            name: "面试",
            description: "AI 允许目录域（不对 MCP 开放）",
            color: "pink",
            linked_dir_prefixes: ["面试"],
          },
        },
      );
      await fetchStackJson(
        stack,
        API_PATHS.SETTINGS_ACCESS_POLICY,
        UpdateAccessPolicyResponseSchema.parse,
        {
          method: "PATCH",
          body: {
            ai_processing: { allowed_dir_prefixes: ["面试"] },
            mcp_exposure: { allowed_domain_ids: [engineeringDomain.domain.id] },
          },
        },
      );

      // 双对照概念：工程笔记域（MCP 应可见）vs 面试域（MCP 必须 NOT_FOUND）
      const engConcept = await createConceptViaApi(stack.apiBaseUrl, {
        name: "架构评审",
        summary: "对架构决策的正式评审机制。",
        key_points: ["架构评审有既定议程"],
        domain_ids: [engineeringDomain.domain.id],
        evidence: [
          {
            document_id: reviewDoc.id,
            relative_path: "notes/复盘架构.md",
            content_hash: reviewDoc.content_hash,
            locator: "L5",
            excerpt: "复盘机制帮助团队回顾架构决策的得失。",
          },
        ],
      });
      const interviewConcept = await createConceptViaApi(stack.apiBaseUrl, {
        name: "动态规划",
        summary: "算法面试的高频主题。",
        key_points: ["状态转移是核心"],
        domain_ids: [interviewDomain.domain.id],
        evidence: [
          {
            document_id: interviewDoc.id,
            relative_path: "面试/算法.md",
            content_hash: interviewDoc.content_hash,
            locator: "L5",
            excerpt: "动态规划是算法面试的高频主题。",
          },
        ],
      });
      installEmptyDiscoveryScript(mock);

      // --- 剧本 15③：门 A 直通 × 门 B 独立拦截（正交） ---
      await page.goto(stack.webBaseUrl, { waitUntil: "networkidle" });
      await navigateToView(page, "数据源");
      await page.locator('[data-testid="doc-tree-file"][data-doc-path="面试/算法.md"]').click();
      // M41：「AI 发现」收进检查器「概念」页签
      await page.getByRole("tab", { name: "概念" }).click();
      const directRun = page.waitForResponse(
        (res) => res.url().includes("/api/ai/discovery/run") && res.request().method() === "POST",
      );
      await page.getByTestId("action-ai-discover").click();
      const directJson = (await (await directRun).json()) as { status?: string };
      expect(directJson.status, "面试目录在 ai_processing 白名单内必须直通").toBe("completed");
      // AntD Modal 的 data-testid 落在零尺寸的 .ant-modal-root 上，改用确认钮挂点判弹窗在否
      await expect(page.getByTestId("btn-ai-consent-once")).toHaveCount(0);
      await page.mouse.move(640, 400);

      // MCP 门 B：面试域概念 NOT_FOUND（与不存在逐字节同形）且 search total 0 计入；
      // 工程笔记域对照概念正常 FOUND（证明拦截来自门 B 而非 MCP 断链）。
      // M18（R19/AC-R19-01）：HTTP 网关只认多令牌表——Owner 签发命名令牌，
      // 域子集仅覆盖「工程笔记」（面试域结构性不在令牌域内，门 B 与令牌域双重隔离）。
      // 令牌签发响应按契约内嵌 stdio/http 复制即用配置（宿主机绝对路径 + 明文令牌），
      // 走专项槽位放行（与 connection-info 同惯法），不经 fetchStackJson 全量路径红线
      const namedRes = await fetch(`${stack.apiBaseUrl}${API_PATHS.MCP_TOKENS}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          name: "M13 门 B 对照令牌",
          scoped_domain_ids: [engineeringDomain.domain.id],
        }),
        signal: AbortSignal.timeout(20_000),
      });
      expect(namedRes.status, "命名令牌签发必须 200").toBe(200);
      const mcpToken = McpTokenCreatedResponseSchema.parse(await namedRes.json()).token;
      const mcpCall = async (name: string, args: Record<string, unknown>): Promise<unknown> => {
        const init = await fetch(`${stack.apiBaseUrl}${API_PATHS.MCP_HTTP_ENDPOINT}`, {
          method: "POST",
          headers: {
            "content-type": "application/json",
            accept: "application/json, text/event-stream",
            authorization: `Bearer ${mcpToken}`,
          },
          body: JSON.stringify({
            jsonrpc: "2.0",
            id: 1,
            method: "initialize",
            params: {
              protocolVersion: "2025-06-18",
              capabilities: {},
              clientInfo: { name: "cheeses-e2e-m13", version: "1.0.0" },
            },
          }),
          signal: AbortSignal.timeout(20_000),
        });
        expect(init.status, "MCP initialize 必须 200").toBe(200);
        const call = await fetch(`${stack.apiBaseUrl}${API_PATHS.MCP_HTTP_ENDPOINT}`, {
          method: "POST",
          headers: {
            "content-type": "application/json",
            accept: "application/json, text/event-stream",
            authorization: `Bearer ${mcpToken}`,
          },
          body: JSON.stringify({
            jsonrpc: "2.0",
            id: 2,
            method: "tools/call",
            params: { name, arguments: args },
          }),
          signal: AbortSignal.timeout(20_000),
        });
        expect(call.status, `tools/call ${name} 必须 200`).toBe(200);
        const payload = (await call.json()) as {
          result?: { isError?: unknown; structuredContent?: unknown; content?: unknown };
        };
        expect(payload.result?.isError, `tools/call ${name} 不得 isError`).not.toBe(true);
        const structured = payload.result?.structuredContent;
        if (structured !== undefined) {
          return structured;
        }
        const firstText = (
          payload.result?.content as Array<{ type?: string; text?: string }> | undefined
        )?.find((item) => item.type === "text");
        expect(firstText?.text, `tools/call ${name} 缺少 text 内容块`).toBeTruthy();
        return JSON.parse(firstText!.text!) as unknown;
      };

      const searchInterview = McpSearchConceptsOutputSchema.parse(
        await mcpCall("search_concepts", { query: "动态规划" }),
      );
      expect(searchInterview.total, "未开放域概念严禁计入 total").toBe(0);
      expect(searchInterview.concepts).toHaveLength(0);
      const interviewProbe = McpGetConceptOutputSchema.parse(
        await mcpCall("get_concept", { concept_id: interviewConcept.concept.id }),
      );
      expect(interviewProbe.status).toBe("NOT_FOUND");
      if (interviewProbe.status === "NOT_FOUND") {
        expect(interviewProbe.correlation_id.length).toBeGreaterThan(0);
        expect(
          JSON.stringify({ status: interviewProbe.status, message: interviewProbe.message }),
          "未开放域概念探测必须与「不存在」固定文案逐字节同形",
        ).toBe(JSON.stringify({ status: "NOT_FOUND", message: MCP_TOOL_NOT_FOUND_MESSAGE }));
      }
      const searchEngineering = McpSearchConceptsOutputSchema.parse(
        await mcpCall("search_concepts", { query: "架构评审" }),
      );
      expect(searchEngineering.total, "开放域对照概念必须可见（门 B 并非全关）").toBe(1);
      const engProbe = McpGetConceptOutputSchema.parse(
        await mcpCall("get_concept", { concept_id: engConcept.concept.id }),
      );
      expect(engProbe.status).toBe("FOUND");

      // --- 剧本 15④：文档页所属知识域节 + 原地挂载/移出 + 单次确认 + 黑名单 ---
      await navigateToView(page, "数据源");
      await page
        .locator('[data-testid="doc-tree-file"][data-doc-path="notes/复盘架构.md"]')
        .click();

      // ④-1 M41 修订：同步状态在页头；「属性」页节序为 文档属性 → 原文路径 → 所属知识域，
      // 原文标签节已随信息去重退役，本文概念移至「概念」页签
      const statusBadge = page.getByTestId("doc-detail-status-badge");
      const pathRow = page.getByTestId("document-path-row");
      const domainsSection = page.getByTestId("document-resolved-domains");
      await expect(statusBadge).toBeVisible();
      await expect(domainsSection).toBeVisible();
      await expect(page.getByTestId("obsidian-file-actions")).toHaveCount(0);
      await expect(page.getByTestId("document-source-tags")).toHaveCount(0);
      const yPath = (await pathRow.boundingBox())?.y ?? 0;
      const yDomains = (await domainsSection.boundingBox())?.y ?? 0;
      expect(
        yPath < yDomains,
        `「属性」页节序必须为 原文路径 → 所属知识域（实测 ${yPath} < ${yDomains}）`,
      ).toBe(true);
      await page.getByRole("tab", { name: "概念" }).click();
      await expect(page.getByTestId("document-mentioned-concepts")).toBeVisible();
      await page.getByRole("tab", { name: "属性" }).click();

      // ④-2 规则命中行：工程笔记（来源短词「标签」）且无移出钮（规则命中零假删除钮）
      const engRow = page.locator(
        `[data-testid="document-domain-row"][data-domain-id="${engineeringDomain.domain.id}"]`,
      );
      await expect(engRow).toContainText("工程笔记");
      await expect(engRow).toContainText("标签");
      await expect(
        engRow.getByTestId(`btn-unmount-document-domain-${engineeringDomain.domain.id}`),
      ).toHaveCount(0);

      // ④-3 原地挂载到「面试」域（仅写 linked_doc_ids，零 403 连坐、零策略改动）
      await page.getByTestId("btn-mount-document-domain").click();
      const interviewMountCheck = page.getByTestId(
        `mount-domain-checkbox-${interviewDomain.domain.id}`,
      );
      await expect(interviewMountCheck).toBeVisible();
      await Promise.all([
        page.waitForResponse(
          (res) =>
            res.url().includes(`/api/domains/${interviewDomain.domain.id}`) &&
            res.request().method() === "PATCH",
        ),
        interviewMountCheck.click(),
      ]);
      const interviewRow = page.locator(
        `[data-testid="document-domain-row"][data-domain-id="${interviewDomain.domain.id}"]`,
      );
      await expect(interviewRow).toContainText("面试");
      await expect(interviewRow).toContainText("挂载");
      await expect(
        interviewRow.getByTestId(`btn-unmount-document-domain-${interviewDomain.domain.id}`),
      ).toBeVisible();
      // 收起挂载浮层（AntD Popover 不响应 Escape，改点文档标题空白处关闭），避免浮层
      // 遮挡后续行内移出钮点击（M41：正文内容标题承担可见标题层）
      await page.getByRole("heading", { name: "架构复盘", level: 2 }).click();
      await expect(
        page.getByTestId(`mount-domain-checkbox-${interviewDomain.domain.id}`),
      ).toBeHidden();
      const policyAfterMount = await fetchStackJson(
        stack,
        API_PATHS.SETTINGS_ACCESS_POLICY,
        GetAccessPolicyResponseSchema.parse,
      );
      expect(policyAfterMount.access_policy.mcp_exposure.allowed_domain_ids).toEqual([
        engineeringDomain.domain.id,
      ]);
      expect(
        policyAfterMount.access_policy.ai_processing.allowed_dir_prefixes,
        "原地挂载零安全连坐：AI/MCP 策略必须零改动",
      ).toEqual(["面试"]);

      // ④-4 原地移出：挂载行唯一显移出钮，移出后行消失
      await Promise.all([
        page.waitForResponse(
          (res) =>
            res.url().includes(`/api/domains/${interviewDomain.domain.id}`) &&
            res.request().method() === "PATCH",
        ),
        interviewRow
          .getByTestId(`btn-unmount-document-domain-${interviewDomain.domain.id}`)
          .click(),
      ]);
      await expect(interviewRow).toHaveCount(0);
      const policyAfterUnmount = await fetchStackJson(
        stack,
        API_PATHS.SETTINGS_ACCESS_POLICY,
        GetAccessPolicyResponseSchema.parse,
      );
      expect(policyAfterUnmount.access_policy.mcp_exposure.allowed_domain_ids).toEqual([
        engineeringDomain.domain.id,
      ]);

      // ④-5 范围外单篇发现：403 AI_CONSENT_REQUIRED → 就地弹窗 →「仅本次分析本文」跑通
      mock.clearRequests();
      // M41：「AI 发现」收进检查器「概念」页签
      await page.getByRole("tab", { name: "概念" }).click();
      const consentRejected = page.waitForResponse(
        (res) => res.url().includes("/api/ai/discovery/run") && res.request().method() === "POST",
      );
      await page.getByTestId("action-ai-discover").click();
      expect((await consentRejected).status()).toBe(403);
      // AntD Modal 的 data-testid 落在零尺寸 .ant-modal-root 上：可见性改用 dialog 角色定位
      // ADR-083：纯原子单次确认窗，无跨职责「允许目录」按钮，仅提供设置深链
      const consentDialog = page.getByRole("dialog", { name: "允许本次发往云端分析？" });
      await expect(consentDialog).toBeVisible();
      await expect(page.getByTestId("btn-ai-consent-once")).toBeVisible();
      await expect(page.getByTestId("btn-ai-consent-allow-scope")).toHaveCount(0);
      await expect(page.getByTestId("link-ai-consent-goto-scope")).toHaveAttribute(
        "href",
        "#/settings/ai-discovery",
      );
      expect(mock.requests.length, "确认前严禁任何出网").toBe(0);
      const consentRun = page.waitForResponse(
        (res) => res.url().includes("/api/ai/discovery/run") && res.request().method() === "POST",
      );
      await page.getByTestId("btn-ai-consent-once").click();
      const consentJson = (await (await consentRun).json()) as { status?: string };
      expect(consentJson.status, "单次确认后发现必须跑通").toBe("completed");
      await expect(consentDialog).toBeHidden();
      await expect(page.getByTestId("btn-ai-consent-once")).toHaveCount(0);
      await expect(appToast(page)).toBeVisible();
      await page.mouse.move(640, 400);

      // ④-6 审计可查：运行日志 → AI 审计出现 one_time_consent 单次确认记录（UI + API 双核对）
      await openSettingsPanel(page, "settings-menu-logs", "settings-logs-panel");
      await expect(
        page
          .getByTestId("audit-logs-panel")
          .getByText(/one_time_consent/)
          .first(),
      ).toBeVisible();
      const auditViaApi = await fetchStackJson<{ items: Array<{ summary: string }> }>(
        stack,
        `${API_PATHS.AUDIT_LOGS}?category=llm_call&limit=50`,
        (raw: unknown) => raw as { items: Array<{ summary: string }> },
      );
      expect(
        auditViaApi.items.some((row) => row.summary.includes("one_time_consent")),
        "单次确认必须记入 ai_audit_logs",
      ).toBe(true);
      const policyAfterConsent = await fetchStackJson(
        stack,
        API_PATHS.SETTINGS_ACCESS_POLICY,
        GetAccessPolicyResponseSchema.parse,
      );
      expect(
        policyAfterConsent.access_policy.ai_processing.allowed_dir_prefixes,
        "单次确认绝不改写策略真身",
      ).toEqual(["面试"]);

      // ④-7 已排除目录硬拦截：deny 裁决零确认窗（黑名单不可被单次确认越过）
      await fetchStackJson(stack, API_PATHS.SETTINGS_IGNORE_PATHS, (raw: unknown) => raw, {
        method: "POST",
        body: { source_root: "default", path_prefix: "notes/archive" },
      });
      await scanLibraryViaApi(stack.apiBaseUrl);
      const archiveDetail = await fetchStackJson<{ ai_policy_decision: { decision: string } }>(
        stack,
        apiPathHelpers.documentById(archiveDoc.id),
        (raw: unknown) => raw as { ai_policy_decision: { decision: string } },
      );
      expect(archiveDetail.ai_policy_decision.decision).toBe("deny");
      await page.goto(`${stack.webBaseUrl}#/sources/${archiveDoc.id}`, {
        waitUntil: "networkidle",
      });
      // M41：「AI 发现」收进检查器「概念」页签
      await page.getByRole("tab", { name: "概念" }).click();
      const blacklistRun = page.waitForResponse(
        (res) => res.url().includes("/api/ai/discovery/run") && res.request().method() === "POST",
      );
      await page.getByTestId("action-ai-discover").click();
      // 黑名单单篇发现的统一口径 = 伪装不存在（404 NOT_FOUND，契约 07 §2.2「403/404 伪装」）
      expect((await blacklistRun).status()).toBe(404);
      await expect(page.getByTestId("btn-ai-consent-once")).toHaveCount(0);
      await expect(
        page.locator(".ant-alert-error").first(),
        "黑名单必须呈硬拦截错误态而非确认窗（伪装不存在，绝不弹单次确认）",
      ).toBeVisible();
      const blacklistDirect = await fetch(`${stack.apiBaseUrl}/api/ai/discovery/run`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ scope: "document", document_id: archiveDoc.id }),
        signal: AbortSignal.timeout(20_000),
      });
      expect(blacklistDirect.status).toBe(404);
      const blacklistEnvelope = (await blacklistDirect.json()) as { error?: { code?: string } };
      expect(blacklistEnvelope.error?.code).toBe("NOT_FOUND");

      // --- 剧本 15⑤：本机回环模型分流（免云端白名单、仍守黑名单） ---
      await fetchStackJson(
        stack,
        API_PATHS.SETTINGS_AI_MODELS,
        (raw: unknown) => raw as { models: Array<{ task: string; base_url: string }> },
        {
          method: "PATCH",
          body: {
            overrides: {
              discovery: { base_url: mock.baseUrl, model: MOCK_LLM_MODEL, api_key: MOCK_API_KEY },
            },
          },
        },
      );
      const aiStatusAfterSwitch = await fetchStackJson<{
        models: Array<{ task: string; base_url: string; enabled: boolean }>;
      }>(
        stack,
        API_PATHS.AI_STATUS,
        (raw: unknown) =>
          raw as {
            models: Array<{ task: string; base_url: string; enabled: boolean }>;
          },
      );
      const discoverySlot = aiStatusAfterSwitch.models.find((m) => m.task === "discovery");
      expect(discoverySlot?.base_url, "发现槽位必须已切到 127.0.0.1 回环 mock").toBe(mock.baseUrl);
      expect(discoverySlot?.enabled).toBe(true);

      // ⑤-1 范围外普通文档（复盘架构）在回环模型下免白名单直通
      await page.goto(`${stack.webBaseUrl}#/sources/${reviewDoc.id}`, {
        waitUntil: "networkidle",
      });
      // M41：「AI 发现」收进检查器「概念」页签
      await page.getByRole("tab", { name: "概念" }).click();
      const loopbackRun = page.waitForResponse(
        (res) => res.url().includes("/api/ai/discovery/run") && res.request().method() === "POST",
      );
      await page.getByTestId("action-ai-discover").click();
      const loopbackJson = (await (await loopbackRun).json()) as { status?: string };
      expect(loopbackJson.status, "本机回环模型必须免云端白名单直通").toBe("completed");
      await expect(page.getByTestId("btn-ai-consent-once")).toHaveCount(0);
      await page.mouse.move(640, 400);

      // ⑤-2 黑名单在回环通道下仍硬拦截（本机模型也不例外，伪装不存在口径不变）
      const loopbackBlacklist = await fetch(`${stack.apiBaseUrl}/api/ai/discovery/run`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ scope: "document", document_id: archiveDoc.id }),
        signal: AbortSignal.timeout(20_000),
      });
      expect(loopbackBlacklist.status, "回环模型下黑名单必须仍 404 硬拦截").toBe(404);
      const loopbackBlacklistEnvelope = (await loopbackBlacklist.json()) as {
        error?: { code?: string };
      };
      expect(loopbackBlacklistEnvelope.error?.code).toBe("NOT_FOUND");
    } finally {
      await stack.stop();
      await mock.stop();
    }
  });
});
