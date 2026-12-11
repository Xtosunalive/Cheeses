import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import {
  API_PATHS,
  AiStatusResponseSchema,
  AuditLogsResponseSchema,
  DEFAULT_DOMAIN_ID,
  DomainWriteResponseSchema,
  GetAccessPolicyResponseSchema,
  ListConceptsResponseSchema,
  ListDomainsResponseSchema,
  SecuritySettingsResponseSchema,
  TestAiModelResponseSchema,
  UpdateAccessPolicyResponseSchema,
  apiPathHelpers,
} from "../../../packages/shared/src/index.js";
import { ApiClient, type CaseRunner, snapshotVaultFiles } from "../api-e2e-context.js";
import {
  type IsolatedServerHandle,
  type IsolatedVault,
  createIsolatedVault,
  getDocumentsTreeViaApi,
  patchWatcherViaApi,
  scanLibraryViaApi,
  startIsolatedServer,
  writeTextFile,
} from "../fixtures.js";
import {
  ALLOWLIST_EMAIL,
  MOCK_API_KEY,
  MOCK_KEY_ENV_VAR,
  MOCK_NAME_PLACEHOLDER,
  MOCK_PERSON_NAME,
  type MockLlmEndpoint,
  buildContaminatedNoteContent,
  buildMockAiEnvForTasks,
  buildPlainNoteContent,
  collectForbiddenPlaintexts,
  installPlaceholderRestoreScript,
  seedLocalSecurityFile,
  startMockLlmEndpoint,
} from "../m8-fixtures.js";

/**
 * M8 API 段（剧本 10 / AC-R8-01~04 / EC-12 / EC-13 / ADR-049~051）：
 * - 13① 知识域 CRUD 契约（VAL-07 / 默认域 409 / ontology.yaml 落盘）；
 * - 13② 模型槽位脱敏与连通测试（0 明文密钥 / 绝不静默回落；未配置槽位实测返
 *   200 `{ok:false, error}` 含缺失键位——后端实际形态，阶段 B 已校准）；
 * - 13③ 设置安全配置契约（PII 项 CRUD / 非法正则 422 / 保留天数 / 0600 文件 /
 *   白名单 `allowlist_add|remove` 与内置规则 `builtin_categories` 写通道）；
 * - 13④ 统一审计流水（sync + llm_call 合并、类别筛选、不含正文）；
 * - 13⑤⑥⑦【ADR-055：M9 解封】未授权 Fail-Closed 403 与 PII 双模式云端出域实测
 *   （依赖 M9 的 `POST /api/ai/discovery/run` 路由与文档库「AI 发现」入口）。
 *
 * 【阶段 B 校准记录】
 * - 矛盾①（剧本 10③④ vs M9 排期）已经用户裁决为 ADR-055：M8 验收收敛为
 *   `剧本 1–9 零回归 + 剧本 10①②⑤ + AC-R7-07`，13⑤⑥⑦ 断言体全保留；
 *   M9 解封已完成，13⑤⑥⑦ 现无条件执行（`DISCOVERY_UNBLOCKED` 开关已删净）。
 * - 矛盾②（白名单/内置开关写通道）已解：`UpdatePiiSettingsRequestSchema` 扩展
 *   `builtin_categories` + `allowlist_add/allowlist_remove`，13③ 已按新契约断言。
 * - 出域回包脚本仍为 PROVISIONAL-RESPONSE-SHAPE（随 M9 discovery-pipeline 契约校准）。
 */
const AI_DISCOVERY_RUN = "/api/ai/discovery/run";

/** 契约 07 §2.2 discovery/run 响应形状（PROVISIONAL：Agent-Server 落地后与共享契约对齐）。 */
interface DiscoveryRunSummary {
  readonly run_id: string;
  readonly status: string;
  readonly processed_docs: number;
  readonly pending_concepts_added: number;
  readonly clusters_added: number;
  readonly pending_relations_added: number;
  readonly pii_redacted_count: number;
  readonly pii_skipped_count: number;
  readonly filtered_hallucination_count: number;
}

interface SafeParseLike<T> {
  safeParse(
    input: unknown,
  ): { success: true; data: T } | { success: false; error: { message: string } };
}

/** 结构化契约核对（tests 工作区不直依 zod，手写 safeParse 适配 ApiClient.expectSuccess）。 */
const DiscoveryRunResponseSchema: SafeParseLike<DiscoveryRunSummary> = {
  safeParse(input: unknown) {
    if (typeof input !== "object" || input === null) {
      return { success: false as const, error: { message: "discovery/run 响应不是对象" } };
    }
    const raw = input as Record<string, unknown>;
    for (const key of [
      "run_id",
      "status",
      "processed_docs",
      "pending_concepts_added",
      "clusters_added",
      "pending_relations_added",
      "pii_redacted_count",
      "pii_skipped_count",
      "filtered_hallucination_count",
    ]) {
      const value = raw[key];
      const ok =
        key === "run_id" || key === "status"
          ? typeof value === "string" && value.length > 0
          : typeof value === "number" && Number.isInteger(value) && value >= 0;
      if (!ok) {
        return {
          success: false as const,
          error: { message: `discovery/run 响应字段 ${key} 不符合契约 07 §2.2 形状` },
        };
      }
    }
    return { success: true as const, data: raw as unknown as DiscoveryRunSummary };
  },
};

interface CreateDomainBody {
  readonly name: string;
  readonly description?: string;
  readonly color?: "sky" | "violet" | "pink" | "orange" | "teal" | "amber";
  readonly match_tags?: readonly string[];
}

/** 全载荷脱敏断言：审计/设置/状态响应严禁出现任何对抗样本明文。 */
function assertNoPlaintextLeakage(serialized: string, context: string): void {
  for (const needle of collectForbiddenPlaintexts()) {
    assert.ok(
      !serialized.includes(needle),
      `${context} 严禁出现对抗样本明文（"${needle.slice(0, 12)}…"），实际载荷: ${serialized.slice(0, 300)}`,
    );
  }
}

/** 全载荷正文断言：审计流水严禁记录笔记正文短语（默认不记正文，AC-R8-04）。 */
function assertNoNoteBodyInLogs(serialized: string, context: string): void {
  for (const phrase of ["对抗夹具笔记", "以上敏感内容均应按设置页策略"]) {
    assert.ok(!serialized.includes(phrase), `${context} 严禁记录笔记正文（"${phrase}"）`);
  }
}

interface M8StoryContext {
  readonly api: ApiClient;
  readonly vault: IsolatedVault;
  readonly server: IsolatedServerHandle;
  readonly mock: MockLlmEndpoint;
}

async function withM8StoryVault(
  runCase: CaseRunner,
  options: {
    readonly seedSecurity?: Parameters<typeof seedLocalSecurityFile>[1];
    /** "cloud" 时出域槽位指向 mock 非回环端点（PII 守卫对回环端点按 ADR-051 直通不拦）。 */
    readonly endpoint?: "loopback" | "cloud";
  },
  cases: (ctx: M8StoryContext) => Promise<void>,
): Promise<void> {
  const vault = createIsolatedVault();
  if (options.seedSecurity) {
    seedLocalSecurityFile(vault.dir, options.seedSecurity);
  }
  const mock = await startMockLlmEndpoint();
  let server: IsolatedServerHandle | undefined;
  try {
    server = await startIsolatedServer({
      vaultDir: vault.dir,
      extraEnv: buildMockAiEnvForTasks(mock, ["discovery"], { endpoint: options.endpoint }),
    });
    // 与主金库一致：显式关监听后按「改盘 + 校准」确定性推进，避免 chokidar 竞态
    await patchWatcherViaApi(server.baseUrl, vault, false);
    await cases({ api: new ApiClient(server.baseUrl, vault), vault, server, mock });
  } finally {
    await server?.stop();
    await mock.stop();
    vault.cleanup();
  }
}

/** 两步向导等价的建域辅助（match_tags 逻辑关联，ADR-049），返回新域 id。 */
async function createDomain(api: ApiClient, body: CreateDomainBody): Promise<string> {
  const written = await api.expectSuccess(
    "POST",
    API_PATHS.DOMAINS,
    DomainWriteResponseSchema,
    body,
  );
  return written.domain.id;
}

export async function runM8ZonesPiiSecuritySuite(runCase: CaseRunner): Promise<void> {
  // ------------------------------------------------------------------
  // 金库 A：知识域 CRUD + 模型槽位 + 设置安全契约 + 统一审计流水
  // ------------------------------------------------------------------
  await withM8StoryVault(runCase, {}, async ({ api, vault, server, mock }) => {
    const ontologyPath = path.join(vault.dir, "ontology/ontology.yaml");

    await runCase(
      "M8 段 13①: 知识域 CRUD —— 默认域在列且不可删 409、两步数据落 ontology.yaml、域名唯一与非法色 422 (AC-R8-01 / VAL-07 / ADR-049)",
      async () => {
        const initial = await api.expectSuccess(
          "GET",
          API_PATHS.DOMAINS,
          ListDomainsResponseSchema,
        );
        const defaultDomain = initial.domains.find((d) => d.id === DEFAULT_DOMAIN_ID);
        assert.ok(defaultDomain, "默认知识域必须在 domains 列表中");
        // v1.3（ADR-073）：`domain.ai_accessible` 废弃——知识域 CRUD 响应不得再携带该字段
        assert.ok(
          !("ai_accessible" in defaultDomain),
          "知识域 CRUD 响应严禁再携带已废弃的 ai_accessible 字段",
        );

        const versionBefore = initial.ontology_version;
        const engineeringId = await createDomain(api, {
          name: "工程笔记",
          description: "软件架构与开发实践逻辑域",
          color: "sky",
          match_tags: ["架构"],
        });
        assert.ok(engineeringId, "新建知识域必须返回 id");
        const afterCreate = await api.expectSuccess(
          "GET",
          API_PATHS.DOMAINS,
          ListDomainsResponseSchema,
        );
        const engineering = afterCreate.domains.find((d) => d.name === "工程笔记");
        assert.ok(engineering, "新建知识域必须可查");
        assert.ok(
          !("ai_accessible" in engineering),
          "新建知识域响应同样严禁携带 ai_accessible（域回归纯语义空间）",
        );
        assert.deepEqual(engineering.match_tags, ["架构"]);
        assert.ok(
          afterCreate.ontology_version > versionBefore,
          "知识域写操作必须递增 ontology_version",
        );

        await createDomain(api, {
          name: "个人空间",
          description: "未授权私有域（Fail-Closed 对照）",
          color: "pink",
          match_tags: ["私密"],
        });

        // ontology.yaml#domains[] 落盘（真身唯一存储，SSOT）
        const ontologyText = fs.readFileSync(ontologyPath, "utf8");
        assert.ok(ontologyText.includes("工程笔记"), "ontology.yaml 必须落盘新知识域");
        assert.ok(
          ontologyText.includes("match_tags"),
          "ontology.yaml 必须携带 match_tags 逻辑关联",
        );

        // VAL-07：默认域不可删 409；域名唯一 422；非法色值 422
        await api.expectError(
          "DELETE",
          apiPathHelpers.domainById(DEFAULT_DOMAIN_ID),
          409,
          undefined,
          "DEFAULT_DOMAIN_LOCKED",
        );
        await api.expectError("POST", API_PATHS.DOMAINS, 422, {
          name: "工程笔记",
          match_tags: ["架构"],
        });
        await api.expectError("POST", API_PATHS.DOMAINS, 422, {
          name: "坏色域",
          color: "red",
        });

        // v1.3（ADR-073）：授权唯一真身 = access_policy（默认全空 Fail-Closed），
        // 新库（非旧库迁移）必须 migrated_from_legacy=false
        const policy = await api.expectSuccess(
          "GET",
          API_PATHS.SETTINGS_ACCESS_POLICY,
          GetAccessPolicyResponseSchema,
        );
        assert.deepEqual(policy.access_policy.ai_processing, {
          allowed_dir_prefixes: [],
          allowed_doc_ids: [],
        });
        assert.deepEqual(policy.access_policy.mcp_exposure, { allowed_domain_ids: [] });
        assert.equal(policy.migrated_from_legacy, false, "新建库严禁误报旧库迁移态");
      },
    );

    await runCase(
      "M8 段 13②: 模型槽位与连通测试 —— /api/ai/status 0 明文密钥、mock 端点 ok:true 且携带 Bearer、未配置槽位明确报错绝不回落 (AC-R8-02 / EC-12)",
      async () => {
        const status = await api.expectSuccess("GET", API_PATHS.AI_STATUS, AiStatusResponseSchema);
        assert.equal(status.models.length, 3, "discovery/clustering/wiki 三槽位必须齐备");
        const discovery = status.models.find((m) => m.task === "discovery");
        assert.ok(discovery, "discovery 槽位必须存在");
        assert.equal(discovery.enabled, true, "discovery 槽位经 env 注入后必须启用");
        assert.equal(discovery.api_key_configured, true);
        assert.equal(discovery.api_key_var, MOCK_KEY_ENV_VAR, "密钥仅以 ${VAR} 变量名回显");
        const clustering = status.models.find((m) => m.task === "clustering");
        assert.ok(clustering);
        assert.equal(clustering.enabled, false, "clustering 留空必须视为关闭（绝不静默回落）");
        assertNoPlaintextLeakage(JSON.stringify(status), "GET /api/ai/status");

        // 连通测试成功路径：真实打到 mock 端点并携带 Bearer 密钥
        mock.clearRequests();
        const tested = await api.expectSuccess(
          "POST",
          API_PATHS.AI_MODELS_TEST,
          TestAiModelResponseSchema,
          { task: "discovery" },
        );
        assert.equal(tested.ok, true, "mock 端点连通测试必须成功");
        assert.equal(tested.model, "e2e-mock-model");
        assert.ok(mock.requests.length >= 1, "连通测试必须真实出网到 mock 端点");
        assert.equal(
          mock.requests[0]?.authorization,
          `Bearer ${MOCK_API_KEY}`,
          "服务端出网必须携带真实密钥（UI/API 侧 0 明文的对照组）",
        );
        assertNoPlaintextLeakage(JSON.stringify(tested), "POST /api/ai/models/test 响应");

        // 未配置路径（阶段 B 校准：后端恒以 200 契约形态返回 ok:false + 缺失键位，绝不回落）
        const mockCountBefore = mock.requests.length;
        const res = await api.request("POST", API_PATHS.AI_MODELS_TEST, { task: "clustering" });
        assert.equal(
          res.status,
          200,
          `未配置连通测试必须以契约形态 200 返回，实际 HTTP ${res.status}: ${res.rawText.slice(0, 200)}`,
        );
        const parsed = TestAiModelResponseSchema.safeParse(res.json);
        assert.ok(parsed.success, `未配置连通测试响应必须符合契约: ${res.rawText.slice(0, 200)}`);
        assert.equal(parsed.data.ok, false, "未配置槽位连通测试必须 ok:false");
        assert.ok(
          (parsed.data.error ?? "").includes("CHEESES_AI_CLUSTERING"),
          `明确报错必须指出缺失键位，实际: ${parsed.data.error ?? "(空)"}`,
        );
        assert.equal(
          mock.requests.length,
          mockCountBefore,
          "未配置槽位连通测试严禁静默回落到已配置端点（mock 0 新增请求）",
        );
        void server;
      },
    );

    await runCase(
      "M8 段 13③: 设置安全配置契约 —— 默认 PII 策略、个人信息项 CRUD、非法正则 422、保留天数生效与 0600 local-security.json (AC-R8-03 / ADR-050)",
      async () => {
        const security = await api.expectSuccess(
          "GET",
          API_PATHS.SETTINGS_SECURITY,
          SecuritySettingsResponseSchema,
        );
        assert.equal(security.pii.enabled_for_cloud, true, "PII 云端保护默认开启");
        assert.equal(security.pii.mode, "redact_and_restore", "默认模式=自动脱敏并继续");
        assert.deepEqual(
          Object.values(security.pii.builtin_categories),
          [true, true, true, true],
          "4 项内置规则默认全开",
        );
        assert.match(
          security.mcp_token_masked,
          /^[0-9a-f]{4}•{12}[0-9a-f]{4}$/,
          "MCP 令牌必须脱敏展示（契约 07 §1.2 形态）",
        );

        // 本机私有文件 0600（契约 06 §2.4；Windows 依赖用户目录 ACL，ADR-108）
        const securityPath = path.join(vault.dir, ".cheeses/local-security.json");
        assert.ok(fs.existsSync(securityPath), "必须生成 .cheeses/local-security.json");
        if (process.platform !== "win32") {
          const fileMode = fs.statSync(securityPath).mode & 0o777;
          assert.equal(
            fileMode,
            0o600,
            `local-security.json 必须为 0600 权限，实际 ${fileMode.toString(8)}`,
          );
        }

        // 个人信息项 CRUD（id 服务端生成；四条路由复用 SecuritySettingsResponse 形态）
        const created = await api.expectSuccess(
          "POST",
          API_PATHS.SETTINGS_PII_ITEMS,
          SecuritySettingsResponseSchema,
          {
            name: "真实姓名",
            match_type: "exact",
            pattern: MOCK_PERSON_NAME,
            placeholder: MOCK_NAME_PLACEHOLDER,
          },
        );
        const item = created.pii.custom_items.find((i) => i.pattern === MOCK_PERSON_NAME);
        assert.ok(item, "新建项必须出现在 custom_items");
        assert.equal(item.placeholder, MOCK_NAME_PLACEHOLDER);
        assert.equal(item.enabled, true, "新建项默认启用");

        await api.expectSuccess(
          "POST",
          API_PATHS.SETTINGS_PII_ITEMS,
          SecuritySettingsResponseSchema,
          {
            name: "工号码",
            match_type: "regex",
            pattern: "GH-\\d{6}",
            placeholder: "[REDACTED_CODE]",
          },
        );

        const patched = await api.expectSuccess(
          "PATCH",
          API_PATHS.SETTINGS_PII_ITEMS,
          SecuritySettingsResponseSchema,
          { id: item!.id, enabled: false },
        );
        assert.equal(
          patched.pii.custom_items.find((i) => i.id === item!.id)?.enabled,
          false,
          "单条项独立开关必须可关",
        );

        const removed = await api.expectSuccess(
          "DELETE",
          API_PATHS.SETTINGS_PII_ITEMS,
          SecuritySettingsResponseSchema,
          { id: item!.id },
        );
        assert.ok(
          !removed.pii.custom_items.some((i) => i.id === item!.id),
          "删除后 custom_items 不得残留",
        );

        // 非法正则 → 422 PII_PATTERN_INVALID
        const invalidRegex = await api.expectError(
          "POST",
          API_PATHS.SETTINGS_PII_ITEMS,
          422,
          { name: "坏正则", match_type: "regex", pattern: "([bad", placeholder: "[X]" },
          "PII_PATTERN_INVALID",
        );
        assert.ok(
          !invalidRegex.error.message.includes(MOCK_PERSON_NAME),
          "错误信息严禁回显敏感样本",
        );

        // 处置模式切换 + 白名单操作式写通道 + 内置规则开关（契约阶段 B 扩展形态）
        const modeSwitched = await api.expectSuccess(
          "PATCH",
          API_PATHS.SETTINGS_PII,
          SecuritySettingsResponseSchema,
          { mode: "skip_document" },
        );
        assert.equal(modeSwitched.pii.mode, "skip_document");

        const allowlistAdded = await api.expectSuccess(
          "PATCH",
          API_PATHS.SETTINGS_PII,
          SecuritySettingsResponseSchema,
          { allowlist_add: [ALLOWLIST_EMAIL, ALLOWLIST_EMAIL] },
        );
        assert.deepEqual(
          allowlistAdded.pii.allowlist,
          [ALLOWLIST_EMAIL],
          "白名单 allowlist_add 必须追加去重（重复入参只留一条）",
        );
        const allowlistRemoved = await api.expectSuccess(
          "PATCH",
          API_PATHS.SETTINGS_PII,
          SecuritySettingsResponseSchema,
          { allowlist_remove: [ALLOWLIST_EMAIL] },
        );
        assert.deepEqual(allowlistRemoved.pii.allowlist, [], "allowlist_remove 必须移除条目");
        await api.expectSuccess("PATCH", API_PATHS.SETTINGS_PII, SecuritySettingsResponseSchema, {
          allowlist_add: [ALLOWLIST_EMAIL],
        });

        const builtinOff = await api.expectSuccess(
          "PATCH",
          API_PATHS.SETTINGS_PII,
          SecuritySettingsResponseSchema,
          { builtin_categories: { api_key: false } },
        );
        assert.equal(
          builtinOff.pii.builtin_categories.api_key,
          false,
          "内置规则单条开关必须可关（部分更新语义）",
        );
        assert.equal(builtinOff.pii.builtin_categories.email, true, "未传键必须保持原值");
        await api.expectSuccess("PATCH", API_PATHS.SETTINGS_PII, SecuritySettingsResponseSchema, {
          builtin_categories: { api_key: true },
        });

        // 保留天数调整生效（含越界 422）
        const retention = await api.expectSuccess(
          "PATCH",
          API_PATHS.SETTINGS_AUDIT_RETENTION,
          SecuritySettingsResponseSchema,
          { audit_retention_days: 60 },
        );
        assert.equal(retention.audit_retention_days, 60);
        const logsAfterRetention = await api.expectSuccess(
          "GET",
          `${API_PATHS.AUDIT_LOGS}?limit=10`,
          AuditLogsResponseSchema,
        );
        assert.equal(logsAfterRetention.retention_days, 60, "审计流水必须回显新保留天数");
        await api.expectError("PATCH", API_PATHS.SETTINGS_AUDIT_RETENTION, 422, {
          audit_retention_days: 0,
        });
        await api.expectError("PATCH", API_PATHS.SETTINGS_AUDIT_RETENTION, 422, {
          audit_retention_days: 3651,
        });
        await api.expectSuccess("PATCH", API_PATHS.SETTINGS_PII, SecuritySettingsResponseSchema, {
          mode: "redact_and_restore",
        });
      },
    );

    await runCase(
      "M8 段 13④: 统一审计流水 —— sync 与 llm_call 合并呈现、按类别筛选、limit 生效且不含正文与明文 (AC-R8-04)",
      async () => {
        // 制造两类事件：手动校准（sync）+ 连通测试（llm_call）
        await scanLibraryViaApi(server.baseUrl);
        await api.expectSuccess("POST", API_PATHS.AI_MODELS_TEST, TestAiModelResponseSchema, {
          task: "discovery",
        });

        const all = await api.expectSuccess(
          "GET",
          `${API_PATHS.AUDIT_LOGS}?limit=100&category=all`,
          AuditLogsResponseSchema,
        );
        const sources = new Set(all.items.map((i) => i.source));
        assert.ok(sources.has("sync"), "统一流水必须合并 sync_logs");
        assert.ok(sources.has("ai"), "统一流水必须合并 ai_audit_logs");
        assert.ok(
          all.items.some((i) => i.category === "llm_call"),
          "连通测试必须记 llm_call 审计",
        );
        const allSerialized = JSON.stringify(all);
        assertNoPlaintextLeakage(allSerialized, "GET /api/audit/logs");
        assertNoNoteBodyInLogs(allSerialized, "统一审计流水");

        const syncOnly = await api.expectSuccess(
          "GET",
          `${API_PATHS.AUDIT_LOGS}?limit=100&category=sync`,
          AuditLogsResponseSchema,
        );
        assert.ok(syncOnly.items.length > 0, "sync 筛选必须非空");
        assert.ok(
          syncOnly.items.every((i) => i.source === "sync" && i.category === "sync"),
          "category=sync 严禁混入 AI/PII/MCP 条目",
        );

        const llmOnly = await api.expectSuccess(
          "GET",
          `${API_PATHS.AUDIT_LOGS}?limit=100&category=llm_call`,
          AuditLogsResponseSchema,
        );
        assert.ok(
          llmOnly.items.every((i) => i.category === "llm_call"),
          "category=llm_call 必须只含 LLM 审计",
        );

        // 契约 07 §2.2 精确类别过滤（Server 已按契约修复，临时收缩断言随之收紧）：
        // category=pii_event 必须只含 pii_event（本库暂无 PII 事件时为空集），严禁混入
        // llm_call/mcp_query/sync；total 为过滤后全量口径。
        const piiOnly = await api.expectSuccess(
          "GET",
          `${API_PATHS.AUDIT_LOGS}?limit=100&category=pii_event`,
          AuditLogsResponseSchema,
        );
        assert.ok(
          piiOnly.items.every((i) => i.source === "ai" && i.category === "pii_event"),
          "category=pii_event 必须精确只含 PII 审计（严禁混入 llm_call/mcp_query/sync）",
        );

        const limited = await api.expectSuccess(
          "GET",
          `${API_PATHS.AUDIT_LOGS}?limit=1`,
          AuditLogsResponseSchema,
        );
        assert.ok(limited.items.length <= 1, "limit 分页必须生效");
      },
    );
  });

  // ------------------------------------------------------------------
  // 金库 B：未授权 403 Fail-Closed + PII 双模式（自动跳过 / 自动脱敏还原）
  // 【ADR-055：M9 已解封】13⑤⑥⑦（含前置播种）无条件执行（断言体全保留）。
  // ------------------------------------------------------------------
  await withM8StoryVault(
    runCase,
    { seedSecurity: { allowlist: [ALLOWLIST_EMAIL] }, endpoint: "cloud" },
    async ({ api, vault, server, mock }) => {
      let authorizedDocId = "";
      let privateOnlyDocId = "";
      let bothTagsDocId = "";

      await runCase(
        "M8 段 13⑤ 前置: 知识域与对抗笔记播种（域纯语义化 + 授权改经 access-policy 白名单生效）",
        async () => {
          // v1.3（ADR-073）：域仅承担主题组织（match_tags 逻辑关联），不再有授权开关
          await createDomain(api, {
            name: "工程笔记",
            description: "主题域（对照：域归属不等于 AI 授权）",
            color: "sky",
            match_tags: ["架构"],
          });
          await createDomain(api, {
            name: "个人空间",
            description: "私有主题域",
            color: "pink",
            match_tags: ["私密"],
          });
          // 自建人名项（13⑦ 脱敏还原与回包占位符还原断言的前提；与 13③ vault A 等价的 API 通道）
          await api.expectSuccess(
            "POST",
            API_PATHS.SETTINGS_PII_ITEMS,
            SecuritySettingsResponseSchema,
            {
              name: "真实姓名",
              match_type: "exact",
              pattern: MOCK_PERSON_NAME,
              placeholder: MOCK_NAME_PLACEHOLDER,
            },
          );
          // 四篇对照：仅 #架构（白名单单篇授权）/ 仅 #私密 / 双标 / 无标（全部范围外 Fail-Closed）
          writeTextFile(vault.dir, "notes/authorized-pii.md", buildContaminatedNoteContent("架构"));
          writeTextFile(vault.dir, "notes/private-only.md", buildPlainNoteContent(["私密"]));
          writeTextFile(vault.dir, "notes/both-tags.md", buildPlainNoteContent(["架构", "私密"]));
          writeTextFile(vault.dir, "notes/untagged.md", buildPlainNoteContent([]));
          await scanLibraryViaApi(server.baseUrl);
          const tree = await getDocumentsTreeViaApi(server.baseUrl, vault);
          const byPath = (rel: string): string => {
            const found = tree.items.find((d) => d.relative_path === rel);
            assert.ok(found, `播种笔记必须入池: ${rel}`);
            return found.id;
          };
          authorizedDocId = byPath("notes/authorized-pii.md");
          privateOnlyDocId = byPath("notes/private-only.md");
          bothTagsDocId = byPath("notes/both-tags.md");
          // v1.3：授权唯一写通道 = PATCH access_policy——仅把授权篇显式加入
          // ai_processing.allowed_doc_ids（云端口径白名单；其余三篇保持范围外）
          const patched = await api.expectSuccess(
            "PATCH",
            API_PATHS.SETTINGS_ACCESS_POLICY,
            UpdateAccessPolicyResponseSchema,
            { ai_processing: { allowed_doc_ids: [authorizedDocId] } },
          );
          assert.deepEqual(patched.access_policy.ai_processing.allowed_doc_ids, [authorizedDocId]);
        },
      );

      await runCase(
        "M8 段 13⑤: 范围外 Fail-Closed —— 白名单外文档未带 one_time_consent 一律 403 AI_CONSENT_REQUIRED 且云端 0 请求；带单次确认可放行并记审计 (剧本 10③ v1.3 语义 / AC-R13-06)",
        async () => {
          mock.clearRequests();
          for (const [label, docId] of [
            ["私有主题域文档", privateOnlyDocId],
            ["双标范围外文档", bothTagsDocId],
          ] as const) {
            const rejected = await api.expectError(
              "POST",
              AI_DISCOVERY_RUN,
              403,
              { scope: "document", document_id: docId },
              "AI_CONSENT_REQUIRED",
            );
            assert.ok(
              !rejected.error.message.includes(MOCK_PERSON_NAME),
              `${label} 403 错误文案严禁泄露敏感样本`,
            );
          }
          assert.equal(mock.requests.length, 0, "范围外拒发必须发生在出网前（云端 0 请求）");

          // v1.3 单次确认通道：范围外文档带 one_time_consent=true 仅放行当次并记审计
          mock.setResponseScript(() => undefined);
          const consented = await api.expectSuccess(
            "POST",
            AI_DISCOVERY_RUN,
            DiscoveryRunResponseSchema,
            { scope: "document", document_id: privateOnlyDocId, one_time_consent: true },
          );
          assert.equal(consented.status, "completed", "单次确认后范围外文档必须跑通发现");
          const audits = await api.expectSuccess(
            "GET",
            `${API_PATHS.AUDIT_LOGS}?limit=100&category=llm_call`,
            AuditLogsResponseSchema,
          );
          const consentRow = audits.items.find((row) => row.summary.includes("one_time_consent"));
          assert.ok(consentRow, "单次确认放行必须记入 ai_audit_logs（one_time_consent 摘要）");
          assert.equal(consentRow.operation, "discovery", "单次确认审计必须挂在 discovery 操作上");

          // 单次确认绝不改写策略真身：白名单仍只含授权篇
          const policyAfter = await api.expectSuccess(
            "GET",
            API_PATHS.SETTINGS_ACCESS_POLICY,
            GetAccessPolicyResponseSchema,
          );
          assert.deepEqual(
            policyAfter.access_policy.ai_processing.allowed_doc_ids,
            [authorizedDocId],
            "one_time_consent 仅当次放行，严禁改写 access_policy.ai_processing",
          );
        },
      );

      await runCase(
        "M8 段 13⑥: PII 自动跳过模式 —— 含密钥/人名/邮箱授权文档跳过、摘要标明命中、云端 0 出域 (AC-R8-03 / EC-13)",
        async () => {
          await api.expectSuccess("PATCH", API_PATHS.SETTINGS_PII, SecuritySettingsResponseSchema, {
            mode: "skip_document",
          });
          mock.clearRequests();
          const skipped = await api.expectSuccess(
            "POST",
            AI_DISCOVERY_RUN,
            DiscoveryRunResponseSchema,
            { scope: "document", document_id: authorizedDocId },
          );
          assert.equal(skipped.status, "skipped_pii", "跳过模式 run 状态必须为 skipped_pii");
          assert.equal(skipped.pii_skipped_count, 1, "摘要必须标明 1 篇含敏感项被跳过");
          assert.equal(skipped.processed_docs, 0, "被跳过文档严禁进入模型处理");
          assert.equal(mock.requests.length, 0, "自动跳过模式严禁任何出网请求（零明文出域）");

          const logs = await api.expectSuccess(
            "GET",
            `${API_PATHS.AUDIT_LOGS}?limit=50&category=pii_event`,
            AuditLogsResponseSchema,
          );
          const piiEvent = logs.items.find((i) => i.operation === "discovery");
          assert.ok(piiEvent, "跳过事件必须记入 pii_event 审计");
          assert.equal(piiEvent.status, "skipped");
          const logsSerialized = JSON.stringify(logs);
          assertNoPlaintextLeakage(logsSerialized, "pii_event 审计");
          assertNoNoteBodyInLogs(logsSerialized, "pii_event 审计");
        },
      );

      await runCase(
        "M8 段 13⑦: PII 自动脱敏还原模式 —— 出域请求体占位符替换与白名单豁免、回包还原提案 0 残留占位符、真身磁盘零改动 (AC-R8-03 / EC-13 / ADR-051)",
        async () => {
          await api.expectSuccess("PATCH", API_PATHS.SETTINGS_PII, SecuritySettingsResponseSchema, {
            mode: "redact_and_restore",
          });

          // mock 回包脚本（PROVISIONAL-RESPONSE-SHAPE，夹具共用）：返回名为占位符的概念
          // 提案，服务端必须按当次内存映射还原为原文人名后才允许进入派生提案表。
          installPlaceholderRestoreScript(mock);

          // 真身快照（存在性容忍：relations.yaml 仅在首条关系落盘后才存在）
          const truthRelPaths = [
            "ontology/ontology.yaml",
            "ontology/relations.yaml",
            "ontology/decisions.yaml",
          ].filter((rel) => fs.existsSync(path.join(vault.dir, rel)));
          const truthBefore = snapshotVaultFiles(vault.dir, truthRelPaths);

          mock.clearRequests();
          const redacted = await api.expectSuccess(
            "POST",
            AI_DISCOVERY_RUN,
            DiscoveryRunResponseSchema,
            { scope: "document", document_id: authorizedDocId },
          );
          assert.ok(redacted.pii_redacted_count >= 1, "摘要必须标明脱敏处数");
          assert.equal(redacted.pii_skipped_count, 0, "脱敏模式下不得产生跳过计数");

          assert.ok(mock.requests.length >= 1, "脱敏模式必须真实出网到 mock 端点");
          const outbound = mock.requests.map((r) => r.rawBody).join("\n");
          assert.ok(outbound.includes(MOCK_NAME_PLACEHOLDER), "出域请求体必须把人名替换为占位符");
          assert.ok(outbound.includes(ALLOWLIST_EMAIL), "白名单邮箱必须豁免并保持明文出域");
          for (const needle of collectForbiddenPlaintexts()) {
            assert.ok(
              !outbound.includes(needle),
              `出域请求体严禁明文出现 "${needle.slice(0, 12)}…"（0 明文出域红线）`,
            );
          }
          assert.equal(
            mock.requests[0]?.authorization,
            `Bearer ${MOCK_API_KEY}`,
            "服务端出网必须携带真实密钥（对照组；任何响应/UI 侧均 0 明文）",
          );

          // 回包还原：派生提案不得残留占位符（PROVISIONAL：随 M9 提案契约校准）
          const pending = await api.expectSuccess(
            "GET",
            `${API_PATHS.CONCEPTS}?status=pending`,
            ListConceptsResponseSchema,
          );
          const pendingSerialized = JSON.stringify(pending);
          assert.ok(
            !pendingSerialized.includes(MOCK_NAME_PLACEHOLDER),
            "派生提案严禁残留占位符（回包必须当次内存还原）",
          );
          assert.ok(
            pending.items.some((c) => c.name.includes(MOCK_PERSON_NAME)),
            "占位符还原后提案应还原出原人名",
          );

          // 真身磁盘零改动：未确认提案仅驻留 .cheeses/index.sqlite（ADR-050）
          for (const [rel, snapshot] of truthBefore) {
            assert.equal(
              Buffer.compare(fs.readFileSync(path.join(vault.dir, rel)), snapshot.bytes),
              0,
              `发现流水严禁改写 ${rel}`,
            );
          }

          // llm_call + pii_event 审计齐备且不含正文与明文
          const logs = await api.expectSuccess(
            "GET",
            `${API_PATHS.AUDIT_LOGS}?limit=100&category=llm_call`,
            AuditLogsResponseSchema,
          );
          assert.ok(
            logs.items.some((i) => i.operation === "discovery"),
            "出网必须记 llm_call",
          );
          const piiLogs = await api.expectSuccess(
            "GET",
            `${API_PATHS.AUDIT_LOGS}?limit=100&category=pii_event`,
            AuditLogsResponseSchema,
          );
          assert.ok(
            piiLogs.items.some((i) => i.status === "ok"),
            "脱敏事件必须记入 pii_event（status=ok）",
          );
          const logsSerialized = JSON.stringify({ logs: logs.items, piiLogs: piiLogs.items });
          assertNoPlaintextLeakage(logsSerialized, "脱敏模式审计流水");
          assertNoNoteBodyInLogs(logsSerialized, "脱敏模式审计流水");
        },
      );
    },
  );
}
