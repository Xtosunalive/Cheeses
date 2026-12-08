import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import {
  AI_MODEL_ENV_KEYS,
  type AiTask,
  LOCAL_SECURITY_SCHEMA_VERSION,
  createDefaultLocalSecurityFile,
} from "../../packages/shared/src/index.js";

/**
 * M8（剧本 10 / AC-R8 / EC-12 / EC-13）对抗夹具：
 * - `startMockLlmEndpoint()`：OpenAI-Compatible 形态的本机 mock 云端模型端点
 *   （仅绑定 127.0.0.1 随机空闲端口），逐条记录收到的请求（头 + 原始体）供
 *   「0 明文出域 / 占位符替换 / 白名单豁免」断言；响应脚本可按用例注入。
 * - `MOCK_*` 对抗数据集：全部为虚构示例值（示例密钥格式 / 校验位合法的虚构身份证 /
 *   运营商示例号段 / example.com 邮箱 / 虚构人名），严禁换成真实个人内容或真实密钥。
 * 本文件属 tests/e2e 夹具层（knip entry 覆盖），API 级双模式行为套件见
 * api-sections/m8-zones-pii-security.ts，浏览器级剧本 10 见 m8-zones-pii-safety.spec.ts。
 */

// ---------------------------------------------------------------------------
// 对抗数据集（全部虚构示例值）
// ---------------------------------------------------------------------------

/** 内置「密钥」规则应命中的示例 API Key（纯虚构格式，无任何真实权限）。 */
export const MOCK_API_KEY = "sk-e2e-mock-0123456789abcdef-DO-NOT-USE";
/** mock 端点模型名与注入服务端 env 的密钥变量名（${VAR} 引用形态，契约 06 §2.5）。 */
export const MOCK_LLM_MODEL = "e2e-mock-model";
export const MOCK_KEY_ENV_VAR = "CHEESES_E2E_MOCK_DISCOVERY_KEY";
/** 虚构身份证示例（按 GB11643 校验位算法生成的合成号，非任何真实证件）。 */
export const MOCK_ID_CARD = "110101199003077774";
/** 运营商文档通用示例号段（非真实个人号码）。 */
export const MOCK_PHONE = "13800138000";
/** `[+ 新建个人信息项]` 的虚构人名精确词（示例姓名，非真实人物）。 */
export const MOCK_PERSON_NAME = "柳知秋";
export const MOCK_NAME_PLACEHOLDER = "[REDACTED_NAME]";
/** 误报白名单豁免项（example.com 公开示例邮箱，出域时必须保持明文）。 */
export const ALLOWLIST_EMAIL = "demo@example.com";
/** 非白名单邮箱（内置「邮箱」规则命中物，出域时必须被替换/拦截）。 */
export const PRIVATE_EMAIL = "private.user@example.com";

/** 授权文档正文行（含全部对抗样本；行号用于 mock 回包证据的 PROVISIONAL 定位）。 */
function buildContaminatedNoteLines(): string[] {
  return [
    "# 含敏感项的架构授权笔记",
    "",
    "本文档为隔离临时库中的对抗夹具笔记，用于验证 PII 双模式策略。",
    `本次对接演练使用示例密钥 ${MOCK_API_KEY}（虚构格式，仅用于命中内置规则）。`,
    `负责人：${MOCK_PERSON_NAME}（虚构示例人名，命中自建个人信息项）。`,
    `内部联系邮箱 ${PRIVATE_EMAIL}（非白名单，内置邮箱规则命中物）。`,
    `公开示例邮箱 ${ALLOWLIST_EMAIL} 已加入误报白名单，出域时必须豁免保持明文。`,
    `证件号（合成示例）${MOCK_ID_CARD}；备用手机号 ${MOCK_PHONE}。`,
    "",
    "以上敏感内容均应按设置页策略在出域前处理，回包还原后不得残留占位符。",
  ];
}

/** 带 frontmatter 标签的授权笔记（`tags: [架构]` 供知识域 match_tags 逻辑关联）。 */
export function buildContaminatedNoteContent(tag: string): string {
  return [
    "---",
    `title: 含敏感项的授权笔记（${tag}）`,
    "tags:",
    `  - ${tag}`,
    "---",
    ...buildContaminatedNoteLines(),
    "",
  ].join("\n");
}

/**
 * 未授权对照笔记：`tags` 传 `["私密"]` 即落入未授权私有域（Fail-Closed 拒发），
 * 传 `["架构", "私密"]` 构造多域全授权 Fail-Closed 的双标样本，传 `[]` 归默认未授权域。
 */
export function buildPlainNoteContent(tags: readonly string[]): string {
  return [
    "---",
    "title: 域授权对照笔记",
    ...(tags.length > 0 ? ["tags:", ...tags.map((t) => `  - ${t}`)] : ["tags: []"]),
    "---",
    "# 域授权对照笔记",
    "",
    "这是一篇不含敏感项的普通架构对照笔记，仅用于验证知识域授权边界与 403 拒发。",
    "",
  ].join("\n");
}

// ---------------------------------------------------------------------------
// mock OpenAI-Compatible 端点
// ---------------------------------------------------------------------------

export interface RecordedLlmRequest {
  readonly method: string;
  readonly path: string;
  /** 原始 Authorization 头（断言「服务端带真密钥出域」与「UI/API 0 明文」的对照组）。 */
  readonly authorization: string;
  readonly rawBody: string;
  readonly json: unknown;
  readonly receivedAt: number;
}

export interface MockLlmScriptResult {
  readonly status: number;
  readonly body: unknown;
}

export interface MockLlmEndpoint {
  readonly port: number;
  /** OpenAI-Compatible base_url（含 /v1 前缀，供 CHEESES_AI_*_BASE_URL 直接使用）。 */
  readonly baseUrl: string;
  /**
   * 非回环「云端形态」base_url（本机非内网 IPv4 双绑；供 PII 双模式用例把服务端
   * 出域槽位指向非回环端点——PII 守卫对回环端点按 ADR-051 直通不拦）。
   * 本机无非内网 IPv4 时为 null（PII 云端模式用例将显式失败，绝不静默假绿）。
   */
  readonly cloudBaseUrl: string | null;
  readonly requests: readonly RecordedLlmRequest[];
  clearRequests(): void;
  /**
   * 注入响应脚本；返回 undefined 时走默认 chat.completion 回包。
   * PROVISIONAL-RESPONSE-SHAPE：发现流水线的请求/响应正体契约随 M9
   * `domains/ai/discovery-pipeline` 定稿，阶段 B 按实际契约校准回包脚本。
   */
  setResponseScript(script: (req: RecordedLlmRequest) => MockLlmScriptResult | undefined): void;
  stop(): Promise<void>;
}

/** 构造指定 content 的最小合法 chat.completion 回包（连通测试与响应脚本共用）。 */
export function buildChatCompletion(content: string): unknown {
  return {
    id: `chatcmpl-e2e-${crypto.randomUUID()}`,
    object: "chat.completion",
    created: Math.floor(Date.now() / 1000),
    model: MOCK_LLM_MODEL,
    choices: [
      {
        index: 0,
        message: { role: "assistant", content },
        finish_reason: "stop",
      },
    ],
    usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
  };
}

/** 默认回包：content 为空提案对象（连通测试与冒烟均可用）。 */
function defaultChatCompletion(): unknown {
  return buildChatCompletion("{}");
}

/**
 * 本机非内网 IPv4（模拟「云端端点」监听形态；全部为夹具假数据，绝无真实出域）。
 * 无非内网接口时返回 null（隔离容器等场景；PII 云端模式用例将显式失败并说明原因）。
 */
function detectCloudListenHost(): string | null {
  for (const addrs of Object.values(os.networkInterfaces())) {
    for (const addr of addrs ?? []) {
      if (addr.family === "IPv4" && !addr.internal) {
        return addr.address;
      }
    }
  }
  return null;
}

/**
 * 启动本机 mock 云端 LLM 端点：双绑 127.0.0.1（回环形态）与本机非内网 IPv4
 * （云端形态，供 PII 双模式用例绕开「回环端点直通」守卫捷径），均只取随机空闲端口、
 * 共享同一请求记录与响应脚本，接受任意 POST 路径（连通测试与 chat/completions 形态均可）。
 */
export function startMockLlmEndpoint(): Promise<MockLlmEndpoint> {
  const requests: RecordedLlmRequest[] = [];
  let responseScript: (req: RecordedLlmRequest) => MockLlmScriptResult | undefined = () =>
    undefined;

  const createServer = (): http.Server =>
    http.createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on("data", (chunk: Buffer) => chunks.push(chunk));
      req.on("end", () => {
        const rawBody = Buffer.concat(chunks).toString("utf8");
        let json: unknown = null;
        try {
          json = rawBody.length > 0 ? JSON.parse(rawBody) : null;
        } catch {
          json = null;
        }
        const record: RecordedLlmRequest = {
          method: req.method ?? "",
          path: req.url ?? "/",
          authorization: req.headers.authorization ?? "",
          rawBody,
          json,
          receivedAt: Date.now(),
        };

        if (record.method !== "POST") {
          res.writeHead(405, { "content-type": "application/json" });
          res.end(JSON.stringify({ error: "mock endpoint only accepts POST" }));
          return;
        }

        requests.push(record);
        // 跨篇同义归并请求（M10 验收期新增阶段，契约 R9 阶段 2）：响应脚本优先——
        // M18（R18/AC-R18-01）跨人网络效应用例需脚本化归并回包（跨作者归并组）；
        // 脚本未接管（返回 undefined）时维持既有口径统一回空簇，既有用例零回归
        const bodyText =
          typeof record.json === "string" ? record.json : JSON.stringify(record.json);
        if (bodyText.includes("【跨篇同义归并候选清单】")) {
          const scripted = responseScript(record);
          res.writeHead(scripted?.status ?? 200, { "content-type": "application/json" });
          res.end(JSON.stringify(scripted?.body ?? buildChatCompletion('{"clusters":[]}')));
          return;
        }
        const scripted = responseScript(record);
        const status = scripted?.status ?? 200;
        const body = scripted?.body ?? defaultChatCompletion();
        res.writeHead(status, { "content-type": "application/json" });
        res.end(JSON.stringify(body));
      });
    });

  const listenOn = (host: string): Promise<{ server: http.Server; port: number }> =>
    new Promise((resolve, reject) => {
      const server = createServer();
      server.once("error", reject);
      server.listen(0, host, () => {
        resolve({ server, port: (server.address() as AddressInfo).port });
      });
    });

  return (async () => {
    const loopback = await listenOn("127.0.0.1");
    const cloudHost = detectCloudListenHost();
    const cloud = cloudHost === null ? null : await listenOn(cloudHost);
    const servers = cloud ? [loopback.server, cloud.server] : [loopback.server];
    let stopped = false;

    const endpoint: MockLlmEndpoint = {
      port: loopback.port,
      baseUrl: `http://127.0.0.1:${loopback.port}/v1`,
      cloudBaseUrl: cloud && cloudHost ? `http://${cloudHost}:${cloud.port}/v1` : null,
      requests,
      clearRequests(): void {
        requests.splice(0, requests.length);
      },
      setResponseScript(script): void {
        responseScript = script;
      },
      stop(): Promise<void> {
        if (stopped) {
          return Promise.resolve();
        }
        stopped = true;
        return Promise.all(
          servers.map(
            (server) =>
              new Promise<void>((resolveStop) => {
                server.closeAllConnections?.();
                server.close(() => resolveStop());
              }),
          ),
        ).then(() => undefined);
      },
    };
    return endpoint;
  })();
}

/** 把 discovery 槽位指向 mock 端点的服务端 env（经 fixtures extraEnv 注入，绝不落盘）。 */
export function buildMockAiEnv(mock: MockLlmEndpoint): Record<string, string> {
  return buildMockAiEnvForTasks(mock, ["discovery"]);
}

/**
 * 按任务槽位构造 env：默认仅 discovery 指向 mock 回环形态（clustering/wiki 留空以验证
 * 「单任务留空即关闭 + 连通测试绝不静默回落」）；`endpoint: "cloud"` 时改指非回环
 * 「云端形态」端点（PII 双模式用例专用——守卫对回环端点按 ADR-051 直通不拦）。
 */
export function buildMockAiEnvForTasks(
  mock: MockLlmEndpoint,
  tasks: readonly AiTask[],
  options: { readonly endpoint?: "loopback" | "cloud" } = {},
): Record<string, string> {
  const baseUrl =
    options.endpoint === "cloud"
      ? (mock.cloudBaseUrl ??
        (() => {
          throw new Error(
            "本机无非内网 IPv4，无法构造「云端形态」mock 端点；PII 双模式用例要求非回环端点（守卫对回环端点直通不拦）",
          );
        })())
      : mock.baseUrl;
  const env: Record<string, string> = {
    [MOCK_KEY_ENV_VAR]: MOCK_API_KEY,
  };
  for (const task of tasks) {
    const keys = AI_MODEL_ENV_KEYS[task];
    env[keys.base_url] = baseUrl;
    env[keys.model] = MOCK_LLM_MODEL;
    env[keys.api_key_var] = MOCK_KEY_ENV_VAR;
  }
  return env;
}

// ---------------------------------------------------------------------------
// `.cheeses/local-security.json` 预置（隔离临时库夹具，绝不离库）
// ---------------------------------------------------------------------------

export interface SeedSecurityFileOptions {
  readonly customItems?: ReadonlyArray<{
    id: string;
    name: string;
    matchType: "exact" | "regex";
    pattern: string;
    placeholder: string;
    enabled?: boolean;
  }>;
  readonly allowlist?: readonly string[];
  readonly mode?: "redact_and_restore" | "skip_document";
  readonly retentionDays?: number;
}

/**
 * 在隔离临时库预置合法的 `.cheeses/local-security.json`（契约 06 §2.4 形态）。
 * 仅用于 API 级双模式套件 seeding（浏览器级用例一律走设置页 UI 配置）；
 * 服务端启动时按 LocalSecurityFileSchema 校验，写入即代表走「文件加载」真路径。
 */
export function seedLocalSecurityFile(
  vaultDir: string,
  options: SeedSecurityFileOptions = {},
): void {
  const security = createDefaultLocalSecurityFile(crypto.randomBytes(32).toString("hex"));
  const seeded = {
    ...security,
    schema_version: LOCAL_SECURITY_SCHEMA_VERSION,
    pii: {
      ...security.pii,
      mode: options.mode ?? security.pii.mode,
      custom_items: (options.customItems ?? []).map((item) => ({
        id: item.id,
        name: item.name,
        match_type: item.matchType,
        pattern: item.pattern,
        placeholder: item.placeholder,
        enabled: item.enabled ?? true,
      })),
      allowlist: [...(options.allowlist ?? [])],
    },
    audit_retention_days: options.retentionDays ?? security.audit_retention_days,
  };
  const cheesesDir = path.join(vaultDir, ".cheeses");
  fs.mkdirSync(cheesesDir, { recursive: true });
  const target = path.join(cheesesDir, "local-security.json");
  fs.writeFileSync(target, `${JSON.stringify(seeded, null, 2)}\n`, { mode: 0o600 });
  fs.chmodSync(target, 0o600);
}

/**
 * 断言辅助：序列化载荷中 0 明文出域（示例密钥/人名/非白名单邮箱/证件/手机号）。
 * 供 API 与浏览器两侧共用；白名单豁免项（demo@example.com）不在其列。
 */
export function collectForbiddenPlaintexts(): string[] {
  return [MOCK_API_KEY, MOCK_PERSON_NAME, PRIVATE_EMAIL, MOCK_ID_CARD, MOCK_PHONE];
}

/**
 * 注入「占位符还原」回包脚本（API 段与浏览器剧本 10④ 共用）：
 * 请求体中出现人名占位符时，返回一个以占位符命名的概念提案——
 * 服务端必须按当次内存映射还原为原文人名后才允许进入派生提案表。
 * PROVISIONAL-RESPONSE-SHAPE：随 M9 discovery-pipeline 请求/响应契约校准。
 */
export function installPlaceholderRestoreScript(mock: MockLlmEndpoint): void {
  mock.setResponseScript((req) => {
    if (!req.rawBody.includes(MOCK_NAME_PLACEHOLDER)) {
      return undefined;
    }
    return {
      status: 200,
      body: buildChatCompletion(
        JSON.stringify({
          concepts: [
            {
              name: `${MOCK_NAME_PLACEHOLDER}注意事项`,
              summary: "mock 端点基于脱敏正文生成的占位符概念（回包还原验证）。",
              key_points: ["占位符必须在当次内存还原后进入提案"],
              evidence: [
                {
                  locator: "L10",
                  excerpt: `负责人：${MOCK_NAME_PLACEHOLDER}（虚构示例人名，命中自建个人信息项）。`,
                },
              ],
            },
          ],
          relations: [],
          clusters: [],
        }),
      ),
    };
  });
}
