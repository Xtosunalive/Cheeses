import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { LOCAL_OWNER_AUTH_CONTEXT } from "@cheeses/shared";
import { afterEach, describe, expect, it } from "vitest";
import { createApp } from "../../apps/server/src/app.js";
import {
  type DiscoveryLlmCaller,
  DiscoveryPipeline,
} from "../../apps/server/src/domains/ai/discovery-pipeline.js";
import { collectCrossAuthorSynonymClusters } from "../../apps/server/src/domains/ai/index.js";
import { routeCrossAuthorSynonymClusterProposals } from "../../apps/server/src/domains/governance/cross-user-routing.js";
import { formatAuthorDisplayLabel } from "../../apps/server/src/domains/org/disambiguation.js";
import { closeSqliteHandlesInDir } from "../../vitest.setup.js";

/**
 * v2.0 M18 跨人网络效应 8 类离线对抗夹具（AC-R18-01 / AC-R18-02 / 剧本 21 / ADR-093，
 * m18-preflight-checklist 第 12 条）：进程内 `createApp` + 假 LLM 调用器（零真实出网、
 * 零真实笔记内容，人名/部门全部虚构），直接驱动 `domains/ai/discovery-pipeline` 与
 * `domains/org/disambiguation` 等模块做离线断言。
 *
 * 8 类基准划分（对照 AC-R18-01「8 类离线对抗夹具消歧命中率 100%」——8 类全部绿即 100%）：
 * ① 同名异人跨部门消歧：李明·研发部·架构师 vs 李明·财务部·会计（虚构），候选 /
 *    检索 / 划词三位置按作者 id 正确区分，位置命中率显式断言 100%；
 * ② 同人花名/别名归一不误拆：同一作者候选的同义归并保持 L1 `merge_pending`
 *    （不被误拆、也不被误升级为跨人 Steward 提案）；
 * ③ 跨作者同义归并路由 Steward 提案（不直落 L1）：跨人归并经既有 governance 机制
 *    落 `change_proposals`（target_kind="cluster"，标双方作者 id 与部门展示标签，
 *    两候选在审批前绝不静默就地合并）；
 * ④ 零假边：纯共现文档对（LLM 未产出任何关系）绝不生成任何候选边，图谱边集不变；
 * ⑤ 既有 Stage 2 语义候选关系双端作者+部门出处标注完整性：跨作者端点的候选关系
 *    双端均可经作者 id 联表到「姓名（部门 · 角色）」，出处链逐端可核验且确认前图谱 0 渲染；
 * ⑥ 首轮截断 → 缩量重试成功且分类正确（截断 ≠ 校验失败：不回喂残文、缩量重发）；
 * ⑦ 持续截断 → 诚实判块失败 + `truncated:<model_fingerprint>:<content_hash>` 水位
 *    不推进完成水位 + 重发防白烧（增量复跑 0 次重复出网）；
 * ⑧ 畸形输出 → 整批作废不静默采纳（与截断分流：畸形不回喂垃圾直接作废，绝无半截入库）。
 *
 * 落地门（诚实失败，绝不 skip 造假绿）：②③ 依赖跨人路由面
 * `domains/ai/{cross-user-growth,org-pii-bridge}.ts`，⑥⑦⑧ 依赖
 * `domains/ai/llm-output-classify.ts`；缺失时显式失败并注明「待 Agent-Server 落地后运行」。
 * ②③ 直接 import 新模块（`collectCrossAuthorSynonymClusters` /
 * `routeCrossAuthorSynonymClusterProposals`）做模块级断言；管线级接线断言在
 * tests/e2e/m18-network-effect-mcp.spec.ts 承担。
 */

const tmpDirs: string[] = [];
const envPatches: Array<[string, string | undefined]> = [];

function setEnv(key: string, value: string): void {
  envPatches.push([key, process.env[key]]);
  process.env[key] = value;
}

afterEach(() => {
  for (const [key, value] of envPatches.splice(0).reverse()) {
    if (value === undefined) {
      delete process.env[key];
    } else {
      process.env[key] = value;
    }
  }
  for (const dir of tmpDirs.splice(0)) {
    closeSqliteHandlesInDir(dir);
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

function setDiscoveryEnv(endpoint = "https://cloud-e2e.example.com/v1"): void {
  setEnv("CHEESES_AI_DISCOVERY_BASE_URL", endpoint);
  setEnv("CHEESES_AI_DISCOVERY_MODEL", "eval-mock-model");
  setEnv("CHEESES_AI_DISCOVERY_API_KEY_VAR", "CHEESES_EVAL_FAKE_KEY");
  setEnv("CHEESES_EVAL_FAKE_KEY", "eval-fake-key");
}

/** 阶段 2 归并槽位也指向假调用器（①–③ 需要 Stage 2 跨篇归并真实触发）。 */
function setClusteringEnv(endpoint = "https://cloud-e2e.example.com/v1"): void {
  setEnv("CHEESES_AI_CLUSTERING_BASE_URL", endpoint);
  setEnv("CHEESES_AI_CLUSTERING_MODEL", "eval-mock-model");
  setEnv("CHEESES_AI_CLUSTERING_API_KEY_VAR", "CHEESES_EVAL_FAKE_KEY");
}

/** M18 依赖的业务面落地的诚实失败门（文件缺失 = 显式失败，绝不静默跳过）。 */
function assertM18ServerSurfaceReady(required: readonly string[]): void {
  const aiDir = path.resolve(import.meta.dirname, "../../apps/server/src/domains/ai");
  const missing = required.filter((name) => !fs.existsSync(path.join(aiDir, name)));
  expect(
    missing,
    `M18 业务面未就绪：domains/ai 缺少 ${missing.join(", ")}（待 Agent-Server 落地后运行本类用例）`,
  ).toEqual([]);
}

/** 跨人网络效应（Stage 2 归并路由 / 双端出处）依赖面。 */
const CROSS_USER_SURFACE = ["cross-user-growth.ts", "org-pii-bridge.ts"] as const;
/** 截断四分类（ADR-093）依赖面。 */
const TRUNCATION_SURFACE = ["llm-output-classify.ts"] as const;

interface ScriptedCall {
  readonly messages: ReadonlyArray<{ role: string; content: string }>;
}

interface ScriptedResponse {
  readonly content: string;
  readonly finish_reason: string;
}

interface ScriptedCallerHandles {
  readonly caller: DiscoveryLlmCaller;
  readonly clusteringLlm: DiscoveryLlmCaller;
  readonly calls: ScriptedCall[];
}

const EMPTY_CLUSTER_RESPONSE: ScriptedResponse = {
  content: '{"clusters":[]}',
  finish_reason: "stop",
};

function isClusteringRequest(messages: ScriptedCall["messages"]): boolean {
  return messages.some((m) => m.content.includes("【跨篇同义归并候选清单】"));
}

function docMarkerOf(messages: ScriptedCall["messages"]): string {
  const user = messages.find((m) => m.role === "user")?.content ?? "";
  for (const marker of DOC_MARKERS) {
    if (user.includes(marker)) {
      return marker;
    }
  }
  return "(单文档)";
}

/**
 * 假 LLM 调用器：发现调用按「用户消息含哪篇文档标记」确定性分流（两篇文档并发 2
 * 时调用顺序不定，严禁按调用序号猜文档）；跨篇同义归并请求由 cluster 脚本单独承接；
 * 全部调用（含归并）均记录进 `calls` 供断言。
 */
function makeScriptedCaller(options: {
  discover: (docMarker: string, messages: ScriptedCall["messages"]) => ScriptedResponse;
  cluster?: () => ScriptedResponse;
}): ScriptedCallerHandles {
  const calls: ScriptedCall[] = [];
  const build = (): DiscoveryLlmCaller => {
    return async (callOptions) => {
      calls.push({ messages: callOptions.messages });
      const scripted = isClusteringRequest(callOptions.messages)
        ? (options.cluster?.() ?? EMPTY_CLUSTER_RESPONSE)
        : options.discover(docMarkerOf(callOptions.messages), callOptions.messages);
      return {
        content: scripted.content,
        provider: "cloud-e2e.example.com",
        request_model: "eval-mock-model",
        response_model: "eval-mock-model",
        input_tokens: 10,
        output_tokens: 10,
        finish_reason: scripted.finish_reason,
        latency_ms: 1,
      };
    };
  };
  return { caller: build(), clusteringLlm: build(), calls };
}

function conceptCandidate(input: {
  name: string;
  summary: string;
  locator: string;
  excerpt: string;
}): unknown {
  return {
    name: input.name,
    summary: input.summary,
    key_points: [`${input.name} 的核心要点`],
    properties: {},
    evidence: [{ locator: input.locator, excerpt: input.excerpt }],
  };
}

function discoveryOutput(payload: {
  concepts: readonly unknown[];
  relations?: readonly unknown[];
}): string {
  return JSON.stringify({
    concepts: payload.concepts,
    relations: payload.relations ?? [],
    clusters: [],
  });
}

/** 阶段 2 归并组（prompt-fence LlmClusterCandidateSchema 严格三字段形态）。 */
function clusterCandidate(input: {
  primaryName: string;
  memberNames: readonly string[];
  rationale: string;
}): unknown {
  return {
    primary_name: input.primaryName,
    member_names: [...input.memberNames],
    rationale: input.rationale,
  };
}

// ---------------------------------------------------------------------------
// ①–⑤ 共用世界：两个同名「李明」（研发部·架构师 / 财务部·会计，全部虚构）
// ---------------------------------------------------------------------------

/** 虚构同名人员：仅用于消歧对抗夹具，非任何真实人物。 */
const LM_RD = {
  name: "李明",
  alias: "明叔",
  department: "研发部",
  role: "架构师",
  ref: "emp-rd-001",
};
const LM_FIN = { name: "李明", alias: "", department: "财务部", role: "会计", ref: "emp-fin-002" };

const RD_DOC = "members/lm-rd/网关设计笔记.md";
const FIN_DOC = "members/lm-fin/结算台账笔记.md";
const RD_MARKER = "网关设计笔记";
const FIN_MARKER = "结算台账笔记";
const DOC_MARKERS = [RD_MARKER, FIN_MARKER] as const;

/** 研发部李明的笔记（行号固定：L8=限流器句，L9=令牌桶句，L10=事件时钟句，L11=共现噪音句）。 */
const RD_NOTE = [
  "---",
  "title: 网关设计笔记",
  "tags:",
  "  - 架构",
  "---",
  "# 网关设计笔记",
  "",
  "网关限流器 在高并发入口处保护下游服务。",
  "令牌桶算法 是 网关限流器 的默认配额模型，另有 TB 算法 简称。",
  "事件时钟对齐 决定限流窗口的统计口径。",
  "结算流水账本 与 网关限流器 出现在同一篇笔记中（纯共现噪音）。",
  "",
].join("\n");

/** 财务部李明的笔记（行号固定：L8=流量令牌桶句，L9=结算句）。 */
const FIN_NOTE = [
  "---",
  "title: 结算台账笔记",
  "tags:",
  "  - 架构",
  "---",
  "# 结算台账笔记",
  "",
  "流量令牌桶 是结算侧对配额扣减口径的俗称。",
  "结算流水账本 记录每日对账结果。",
  "",
].join("\n");

const RD_LINE_LIMITER = 8;
const RD_LINE_BUCKET = 9;
const RD_LINE_CLOCK = 10;
const FIN_LINE_FLOWBUCKET = 8;
const FIN_LINE_LEDGER = 9;

type AppFetch = (req: Request) => Promise<Response>;
type Services = ReturnType<typeof createApp>["services"];

interface NetworkWorld {
  readonly vaultDir: string;
  readonly app: { fetch: AppFetch };
  readonly services: Services;
  readonly docRdId: string;
  readonly docFinId: string;
  readonly contentHashRd: string;
  readonly contentHashFin: string;
  readonly userRdId: string;
  readonly userFinId: string;
}

async function seedNetworkWorld(): Promise<NetworkWorld> {
  const vaultDir = fs.mkdtempSync(path.join(os.tmpdir(), "cheeses-eval-net-"));
  tmpDirs.push(vaultDir);
  fs.mkdirSync(path.join(vaultDir, path.dirname(RD_DOC)), { recursive: true });
  fs.mkdirSync(path.join(vaultDir, path.dirname(FIN_DOC)), { recursive: true });
  fs.writeFileSync(path.join(vaultDir, RD_DOC), `${RD_NOTE}\n`, "utf8");
  fs.writeFileSync(path.join(vaultDir, FIN_DOC), `${FIN_NOTE}\n`, "utf8");

  const { app, services } = createApp({ libraryRealDir: vaultDir, watcherEnabled: false });
  await services.documents.scanLibrary();

  // 组织通讯录导入（CSV，全部虚构）：两个同名「李明」，研发部·架构师 / 财务部·会计
  const csv = [
    "external_ref,employee_code,name,aliases,department,role_title,email,phone,status",
    `${LM_RD.ref},E1001,${LM_RD.name},${LM_RD.alias},${LM_RD.department},${LM_RD.role},${LM_RD.ref}@example.com,13800010001,active`,
    `${LM_FIN.ref},E1002,${LM_FIN.name},,${LM_FIN.department},${LM_FIN.role},${LM_FIN.ref}@example.com,13800010002,active`,
  ].join("\n");
  const synced = await services.org.syncOrganization(
    { format: "csv", payload: csv },
    LOCAL_OWNER_AUTH_CONTEXT,
  );
  expect(synced.synced_users).toBe(2);
  const users = services.org.listUsers().users;
  const userRd = users.find((u) => u.department_name === LM_RD.department);
  const userFin = users.find((u) => u.department_name === LM_FIN.department);
  if (!userRd || !userFin) {
    throw new Error("同名消歧夹具播种失败：两个部门各应有且仅有一个「李明」");
  }

  // 云端 AI 允许范围：members/ 目录整体入白名单（与既有 eval 同口径）；
  // 该写动作经 Command 持久化 ontology.yaml，为下一步追加 member_source_dirs 落盘打底。
  await services.accessPolicy.updateAccessPolicy(
    { ai_processing: { allowed_dir_prefixes: ["members"] } },
    LOCAL_OWNER_AUTH_CONTEXT,
  );

  // member_source_dirs 按目录前缀锁定作者（与 m17 e2e 同惯法：追加 ontology.yaml 后重扫）
  const ontologyPath = path.join(vaultDir, "ontology/ontology.yaml");
  const memberDirs = [
    "member_source_dirs:",
    `  - user_id: "${userRd.user_id}"`,
    `    path_prefix: "${path.dirname(RD_DOC)}/"`,
    `  - user_id: "${userFin.user_id}"`,
    `    path_prefix: "${path.dirname(FIN_DOC)}/"`,
    "",
  ].join("\n");
  fs.writeFileSync(
    ontologyPath,
    `${fs.readFileSync(ontologyPath, "utf8").trimEnd()}\n${memberDirs}`,
    "utf8",
  );

  await services.documents.scanLibrary();
  const tree = services.documents.documentsTree();
  const docRd = tree.items.find((d) => d.relative_path === RD_DOC);
  const docFin = tree.items.find((d) => d.relative_path === FIN_DOC);
  if (!docRd || !docFin) {
    throw new Error("成员笔记必须全部入池");
  }
  expect(docRd.author_user_id).toBe(userRd.user_id);
  expect(docFin.author_user_id).toBe(userFin.user_id);
  return {
    vaultDir,
    app,
    services,
    docRdId: docRd.id,
    docFinId: docFin.id,
    contentHashRd: docRd.content_hash,
    contentHashFin: docFin.content_hash,
    userRdId: userRd.user_id,
    userFinId: userFin.user_id,
  };
}

function buildNetworkPipeline(
  world: NetworkWorld,
  handles: Pick<ScriptedCallerHandles, "caller" | "clusteringLlm">,
): DiscoveryPipeline {
  return new DiscoveryPipeline({
    store: world.services.store,
    piiGuard: world.services.ai.piiGuard,
    callLlm: handles.caller,
    clusteringLlm: handles.clusteringLlm,
  });
}

/** 进程内 hono `app.fetch` 请求面（eval 默认 disabled_local_only 注入 local-owner，零 socket）。 */
async function callAppJson(
  world: { app: { fetch: AppFetch } },
  method: "GET" | "POST",
  routePath: string,
  body?: unknown,
): Promise<unknown> {
  const res = await world.app.fetch(
    new Request(`http://127.0.0.1${routePath}`, {
      method,
      headers: body === undefined ? undefined : { "content-type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    }),
  );
  const rawText = await res.text();
  expect(res.status, `${method} ${routePath} 必须 200: ${rawText.slice(0, 300)}`).toBe(200);
  return JSON.parse(rawText) as unknown;
}

describe("v2-network-effect（M18 八类离线对抗夹具 / AC-R18-01 / AC-R18-02）", () => {
  it("①同名异人跨部门消歧：候选/检索/划词三位置按作者 id 正确区分，命中率 100%", async () => {
    const world = await seedNetworkWorld();
    setDiscoveryEnv();
    setClusteringEnv();
    const handles = makeScriptedCaller({
      discover: (docMarker) => {
        if (docMarker === RD_MARKER) {
          // 研发部李明的候选
          return {
            content: discoveryOutput({
              concepts: [
                conceptCandidate({
                  name: "网关限流器",
                  summary: "入口高并发下保护下游的限流组件。",
                  locator: `L${RD_LINE_LIMITER}`,
                  excerpt: "网关限流器 在高并发入口处保护下游服务。",
                }),
                conceptCandidate({
                  name: "令牌桶算法",
                  summary: "以令牌投放速率控制突发流量的配额模型。",
                  locator: `L${RD_LINE_BUCKET}`,
                  excerpt: "令牌桶算法 是 网关限流器 的默认配额模型，另有 TB 算法 简称。",
                }),
                conceptCandidate({
                  name: "TB 算法",
                  summary: "令牌桶算法的工程简称。",
                  locator: `L${RD_LINE_BUCKET}`,
                  excerpt: "令牌桶算法 是 网关限流器 的默认配额模型，另有 TB 算法 简称。",
                }),
              ],
            }),
            finish_reason: "stop",
          };
        }
        // 财务部李明的候选
        return {
          content: discoveryOutput({
            concepts: [
              conceptCandidate({
                name: "流量令牌桶",
                summary: "结算侧对配额扣减口径的俗称。",
                locator: `L${FIN_LINE_FLOWBUCKET}`,
                excerpt: "流量令牌桶 是结算侧对配额扣减口径的俗称。",
              }),
              conceptCandidate({
                name: "结算流水账本",
                summary: "记录每日对账结果的台账。",
                locator: `L${FIN_LINE_LEDGER}`,
                excerpt: "结算流水账本 记录每日对账结果。",
              }),
            ],
          }),
          finish_reason: "stop",
        };
      },
    });
    const runRd = await buildNetworkPipeline(world, handles).runDiscovery({
      scope: "document",
      document_id: world.docRdId,
    });
    expect(runRd.status).toBe("completed");
    const runFin = await buildNetworkPipeline(world, handles).runDiscovery({
      scope: "document",
      document_id: world.docFinId,
    });
    expect(runFin.status).toBe("completed");

    // ---- 位置 A：候选列表（PendingConcept.owner_user_id，ADR-094 按证据文档作者归属）----
    const pendings = world.services.store.listPendingConcepts();
    expect(pendings).toHaveLength(5);
    const byName = new Map(pendings.map((p) => [p.name, p] as const));
    let positionsTotal = 0;
    let positionsCorrect = 0;
    const judge = (label: string, actual: unknown, expected: unknown): void => {
      positionsTotal += 1;
      if (actual === expected) {
        positionsCorrect += 1;
        return;
      }
      throw new Error(`${label} 消歧命中失败：期望 ${String(expected)}，实际 ${String(actual)}`);
    };
    judge("候选[网关限流器]作者", byName.get("网关限流器")?.owner_user_id ?? null, world.userRdId);
    judge("候选[流量令牌桶]作者", byName.get("流量令牌桶")?.owner_user_id ?? null, world.userFinId);

    // ---- 位置 B：全局 ⌘K 检索（SearchConceptHit.owner_user_id / SearchDocumentHit.author_user_id）----
    const searchRd = (await callAppJson(world, "GET", "/api/search?q=令牌桶算法")) as {
      concepts: Array<{ name: string; owner_user_id?: string | null }>;
    };
    const hitRd = searchRd.concepts.find((hit) => hit.name === "令牌桶算法");
    expect(hitRd, "检索必须命中研发部候选「令牌桶算法」").toBeDefined();
    judge("检索[令牌桶算法]作者", hitRd?.owner_user_id ?? null, world.userRdId);
    const searchFin = (await callAppJson(world, "GET", "/api/search?q=流量令牌桶")) as {
      concepts: Array<{ name: string; owner_user_id?: string | null }>;
    };
    const hitFin = searchFin.concepts.find((hit) => hit.name === "流量令牌桶");
    expect(hitFin, "检索必须命中财务部候选「流量令牌桶」").toBeDefined();
    judge("检索[流量令牌桶]作者", hitFin?.owner_user_id ?? null, world.userFinId);

    // ---- 位置 C：划词 1 击暂存（manual_selection 候选按证据文档作者归属）----
    const stashRd = (await callAppJson(world, "POST", "/api/concepts/pending", {
      name: "网关限流器口令",
      evidence: {
        document_id: world.docRdId,
        relative_path: RD_DOC,
        content_hash: world.contentHashRd,
        locator: `L${RD_LINE_LIMITER}`,
        excerpt: "网关限流器 在高并发入口处保护下游服务。",
      },
    })) as { status: string; pending?: { owner_user_id?: string | null } };
    expect(stashRd.status).toBe("created");
    judge("划词暂存（研发部文档）作者", stashRd.pending?.owner_user_id ?? null, world.userRdId);
    const stashFin = (await callAppJson(world, "POST", "/api/concepts/pending", {
      name: "结算对账口径",
      evidence: {
        document_id: world.docFinId,
        relative_path: FIN_DOC,
        content_hash: world.contentHashFin,
        locator: `L${FIN_LINE_LEDGER}`,
        excerpt: "结算流水账本 记录每日对账结果。",
      },
    })) as { status: string; pending?: { owner_user_id?: string | null } };
    expect(stashFin.status).toBe("created");
    judge("划词暂存（财务部文档）作者", stashFin.pending?.owner_user_id ?? null, world.userFinId);

    // ---- 消歧标签单源（前端组织联表渲染的同一格式化函数）----
    expect(
      formatAuthorDisplayLabel({
        name: LM_RD.name,
        department_name: LM_RD.department,
        role_title: LM_RD.role,
      }),
    ).toBe("李明（研发部 · 架构师）");
    expect(
      formatAuthorDisplayLabel({
        name: LM_FIN.name,
        department_name: LM_FIN.department,
        role_title: LM_FIN.role,
      }),
    ).toBe("李明（财务部 · 会计）");

    // ---- AC-R18-01 显式口径：三位置消歧命中率必须 100% ----
    expect(positionsTotal).toBeGreaterThanOrEqual(6);
    expect(positionsCorrect).toBe(positionsTotal);
    expect(positionsCorrect / positionsTotal).toBe(1);
  });

  it("②同人花名/别名归一不误拆：同作者候选保持 L1 merge_pending，跨作者组被识别送审", async () => {
    assertM18ServerSurfaceReady(CROSS_USER_SURFACE);
    const world = await seedNetworkWorld();
    setDiscoveryEnv();
    setClusteringEnv();
    const handles = makeScriptedCaller({
      discover: (docMarker) => {
        if (docMarker === RD_MARKER) {
          return {
            content: discoveryOutput({
              concepts: [
                conceptCandidate({
                  name: "网关限流器",
                  summary: "入口高并发下保护下游的限流组件。",
                  locator: `L${RD_LINE_LIMITER}`,
                  excerpt: "网关限流器 在高并发入口处保护下游服务。",
                }),
                conceptCandidate({
                  name: "限流阀门",
                  summary: "限流组件的工程同义说法。",
                  locator: `L${RD_LINE_LIMITER}`,
                  excerpt: "网关限流器 在高并发入口处保护下游服务。",
                }),
                conceptCandidate({
                  name: "令牌桶算法",
                  summary: "以令牌投放速率控制突发流量的配额模型。",
                  locator: `L${RD_LINE_BUCKET}`,
                  excerpt: "令牌桶算法 是 网关限流器 的默认配额模型，另有 TB 算法 简称。",
                }),
              ],
            }),
            finish_reason: "stop",
          };
        }
        return {
          content: discoveryOutput({
            concepts: [
              conceptCandidate({
                name: "流量调节器",
                summary: "结算侧对限流配额的俗称。",
                locator: `L${FIN_LINE_FLOWBUCKET}`,
                excerpt: "流量令牌桶 是结算侧对配额扣减口径的俗称。",
              }),
            ],
          }),
          finish_reason: "stop",
        };
      },
      // 阶段 2 一次喂两组归并：同作者（网关限流器+限流阀门）与跨作者（成员跨两作者：
      // 限流阀门〔研发〕+ 流量调节器〔财务〕，与 collectCrossAuthor 成员作者集合口径对齐）
      cluster: () => ({
        content: JSON.stringify({
          clusters: [
            clusterCandidate({
              primaryName: "网关限流器",
              memberNames: ["限流阀门"],
              rationale: "同一作者文档内的工程同义说法",
            }),
            clusterCandidate({
              primaryName: "令牌桶算法",
              memberNames: ["限流阀门", "流量调节器"],
              rationale: "限流配额同族，跨作者俗称需要送审",
            }),
          ],
        }),
        finish_reason: "stop",
      }),
    });
    const run = await buildNetworkPipeline(world, handles).runDiscovery({
      scope: "incremental_authorized",
    });
    expect(run.status).toBe("completed");
    expect(run.clusters_added).toBeGreaterThanOrEqual(1);

    const pendings = world.services.store.listPendingConcepts();
    const nameOf = (key: string): string => pendings.find((p) => p.pending_key === key)?.name ?? "";
    const clusters = world.services.store.listSynonymClusters();
    // ② 断言：同作者归并组直落 L1（merge_pending 可作者自理），成员不误拆
    const sameAuthor = clusters.find((c) => {
      const names = c.member_pending_keys.map(nameOf);
      return names.includes("限流阀门") && names.length === 1;
    });
    expect(sameAuthor, "同作者同义归并组必须存在").toBeDefined();
    expect(sameAuthor!.target_mode).toBe("merge_pending");

    // ② 边界（直接 import domains/ai 新模块）：跨作者归并组必须被
    // collectCrossAuthorSynonymClusters 识别为待送审组（双方作者 id 齐全），
    // 同作者组绝不混入送审清单
    const crossAuthor = collectCrossAuthorSynonymClusters(world.services.store);
    const flagged = crossAuthor.find((c) => c.member_names.includes("流量调节器"));
    expect(flagged, "跨作者归并组必须被识别送审").toBeDefined();
    expect(flagged!.author_user_ids).toContain(world.userRdId);
    expect(flagged!.author_user_ids).toContain(world.userFinId);
    expect(
      crossAuthor.find((c) => c.cluster_id === sameAuthor!.cluster_id),
      "同作者归并组绝不被误判为跨作者送审",
    ).toBeUndefined();
  });

  it("③跨作者同义归并路由 Steward 提案：不直落 L1，提案标双方作者与部门标签", async () => {
    assertM18ServerSurfaceReady(CROSS_USER_SURFACE);
    const world = await seedNetworkWorld();
    setDiscoveryEnv();
    setClusteringEnv();
    const handles = makeScriptedCaller({
      discover: (docMarker) => {
        if (docMarker === RD_MARKER) {
          return {
            content: discoveryOutput({
              concepts: [
                conceptCandidate({
                  name: "令牌桶算法",
                  summary: "以令牌投放速率控制突发流量的配额模型。",
                  locator: `L${RD_LINE_BUCKET}`,
                  excerpt: "令牌桶算法 是 网关限流器 的默认配额模型，另有 TB 算法 简称。",
                }),
                conceptCandidate({
                  name: "限流阀门",
                  summary: "限流组件的工程同义说法。",
                  locator: `L${RD_LINE_LIMITER}`,
                  excerpt: "网关限流器 在高并发入口处保护下游服务。",
                }),
              ],
            }),
            finish_reason: "stop",
          };
        }
        return {
          content: discoveryOutput({
            concepts: [
              conceptCandidate({
                name: "流量调节器",
                summary: "结算侧对限流配额的俗称。",
                locator: `L${FIN_LINE_FLOWBUCKET}`,
                excerpt: "流量令牌桶 是结算侧对配额扣减口径的俗称。",
              }),
            ],
          }),
          finish_reason: "stop",
        };
      },
      // 跨作者归并组：成员跨两作者（限流阀门〔研发〕+ 流量调节器〔财务〕）
      cluster: () => ({
        content: JSON.stringify({
          clusters: [
            clusterCandidate({
              primaryName: "令牌桶算法",
              memberNames: ["限流阀门", "流量调节器"],
              rationale: "限流配额同族，跨作者俗称需要送审",
            }),
          ],
        }),
        finish_reason: "stop",
      }),
    });
    const run = await buildNetworkPipeline(world, handles).runDiscovery({
      scope: "incremental_authorized",
    });
    expect(run.status).toBe("completed");

    // 直接复用 Server 侧同一路由函数（跨人归并 → Steward 提案唯一机制，治理同表同链）
    const created = routeCrossAuthorSynonymClusterProposals({
      store: world.services.store,
      collab: world.services.collab,
      auditChain: world.services.auditChain,
      auth: LOCAL_OWNER_AUTH_CONTEXT,
      createProposal: (input) =>
        world.services.governanceProposals.createProposal(input, LOCAL_OWNER_AUTH_CONTEXT),
    });
    expect(created, "跨作者归并必须路由出 Steward 提案").toBeGreaterThanOrEqual(1);

    // 不直落 L1：提案化的归并组绝不静默就地合并（候选在审批前仍独立存在）
    const pendings = world.services.store.listPendingConcepts();
    expect(pendings.map((p) => p.name).sort()).toEqual(["令牌桶算法", "流量调节器", "限流阀门"]);

    // 提案面：steward_queue 可见 + 标双方作者 id 与部门展示标签（org-pii-bridge 联表）
    const queue = world.services.triageQueue.listProposals(LOCAL_OWNER_AUTH_CONTEXT, {
      scope: "steward_queue",
      status: "pending",
    });
    const clusterProposals = queue.items.filter(
      (p) => p.target_kind === "cluster" && p.action_id === "cluster.accept",
    );
    expect(clusterProposals.length, "跨作者归并必须产生 Steward 提案").toBeGreaterThanOrEqual(1);
    const serialized = JSON.stringify(clusterProposals);
    expect(serialized).toContain(world.userRdId);
    expect(serialized).toContain(world.userFinId);
    expect(serialized).toContain("李明（研发部 · 架构师）");
    expect(serialized).toContain("李明（财务部 · 会计）");
    expect(serialized).toContain("令牌桶算法");
    expect(serialized).toContain("流量调节器");
  });

  it("④零假边：纯共现文档对不生成任何候选边，图谱边集逐字节不变", async () => {
    const world = await seedNetworkWorld();
    setDiscoveryEnv();
    setClusteringEnv();
    const graphBefore = (await callAppJson(world, "GET", "/api/graph")) as {
      edges: unknown[];
    };
    const edgesBefore = JSON.stringify(graphBefore.edges);
    const handles = makeScriptedCaller({
      discover: (docMarker) => {
        if (docMarker === RD_MARKER) {
          // 研发部笔记：概念照常抽取，但模型未产出任何关系（「结算流水账本」仅共现）
          return {
            content: discoveryOutput({
              concepts: [
                conceptCandidate({
                  name: "网关限流器",
                  summary: "入口高并发下保护下游的限流组件。",
                  locator: `L${RD_LINE_LIMITER}`,
                  excerpt: "网关限流器 在高并发入口处保护下游服务。",
                }),
              ],
            }),
            finish_reason: "stop",
          };
        }
        return {
          content: discoveryOutput({
            concepts: [
              conceptCandidate({
                name: "结算流水账本",
                summary: "记录每日对账结果的台账。",
                locator: `L${FIN_LINE_LEDGER}`,
                excerpt: "结算流水账本 记录每日对账结果。",
              }),
            ],
          }),
          finish_reason: "stop",
        };
      },
      // 阶段 2 也只回归并组、绝不回关系
      cluster: () => ({ content: '{"clusters":[]}', finish_reason: "stop" }),
    });
    const run = await buildNetworkPipeline(world, handles).runDiscovery({
      scope: "incremental_authorized",
    });
    expect(run.status).toBe("completed");
    expect(run.pending_concepts_added).toBe(2);
    // 零假边红线：纯共现绝不推导候选边（M18 跨人网络效应同样不得新增共现边）
    expect(run.pending_relations_added).toBe(0);
    expect(world.services.store.listPendingRelations()).toHaveLength(0);
    const graphAfter = (await callAppJson(world, "GET", "/api/graph")) as {
      edges: unknown[];
    };
    expect(JSON.stringify(graphAfter.edges)).toBe(edgesBefore);
  });

  it("⑤既有 Stage 2 语义候选关系双端作者+部门出处标注完整性", async () => {
    assertM18ServerSurfaceReady(CROSS_USER_SURFACE);
    const world = await seedNetworkWorld();
    setDiscoveryEnv();
    setClusteringEnv();
    // 财务部李明文档下的已确认概念（双端中的「远端」：出处落在财务部文档）
    const certified = await world.services.ontology.createConcept(
      {
        name: "事件时钟对齐",
        summary: "限流统计窗口的时间对齐口径。",
        key_points: ["以事件到达时间对齐窗口"],
        evidence: [
          {
            document_id: world.docFinId,
            relative_path: FIN_DOC,
            content_hash: world.contentHashFin,
            locator: `L${FIN_LINE_LEDGER}`,
            excerpt: "结算流水账本 记录每日对账结果。",
          },
        ],
      },
      LOCAL_OWNER_AUTH_CONTEXT,
    );
    const handles = makeScriptedCaller({
      discover: (docMarker) => {
        if (docMarker !== RD_MARKER) {
          return { content: discoveryOutput({ concepts: [] }), finish_reason: "stop" };
        }
        // 研发部笔记发现：近端 pending + 指向远端已确认概念（名称在正文与补料上下文中真实出现）
        return {
          content: discoveryOutput({
            concepts: [
              conceptCandidate({
                name: "网关限流器",
                summary: "入口高并发下保护下游的限流组件。",
                locator: `L${RD_LINE_LIMITER}`,
                excerpt: "网关限流器 在高并发入口处保护下游服务。",
              }),
            ],
            relations: [
              {
                source_name: "网关限流器",
                target_name: "事件时钟对齐",
                relation_type: "DEPENDS_ON",
                rationale: "限流窗口依赖事件时钟对齐口径。",
                evidence: [
                  {
                    locator: `L${RD_LINE_CLOCK}`,
                    excerpt: "事件时钟对齐 决定限流窗口的统计口径。",
                  },
                ],
              },
            ],
          }),
          finish_reason: "stop",
        };
      },
      cluster: () => ({ content: '{"clusters":[]}', finish_reason: "stop" }),
    });
    const run = await buildNetworkPipeline(world, handles).runDiscovery({
      scope: "document",
      document_id: world.docRdId,
    });
    expect(run.status).toBe("completed");
    expect(run.pending_relations_added).toBe(1);

    const relation = world.services.store.listPendingRelations()[0]!;
    // 近端（pending 端）作者 = 研发部李明；远端（已确认端）出处文档作者 = 财务部李明
    expect(relation.source_ref_kind).toBe("pending");
    expect(relation.target_ref_kind).toBe("concept");
    expect(relation.owner_user_id, "候选关系归属作者（M18 响应面 id）").toBe(world.userRdId);
    expect(relation.evidence.length).toBeGreaterThanOrEqual(1);
    for (const ev of relation.evidence) {
      const evDoc = world.services.documents
        .documentsTree()
        .items.find((d) => d.id === ev.document_id);
      expect(evDoc?.author_user_id).toBe(world.userRdId);
    }
    // 远端已确认概念出处逐条可核验到财务部李明（双端出处链完整性）
    const targetRecord = world.services.store.getConceptById(relation.target_ref);
    expect(targetRecord?.concept.id).toBe(certified.concept.id);
    expect(targetRecord!.concept.evidence.length).toBeGreaterThanOrEqual(1);
    for (const ev of targetRecord!.concept.evidence) {
      const evDoc = world.services.documents
        .documentsTree()
        .items.find((d) => d.id === ev.document_id);
      expect(evDoc?.author_user_id).toBe(world.userFinId);
    }
    // 双端联表消歧：两端各自可渲染出带部门·角色的不同标签
    const users = world.services.org.listUsers().users;
    expect(formatAuthorDisplayLabel(users.find((u) => u.user_id === world.userRdId)!)).toBe(
      "李明（研发部 · 架构师）",
    );
    expect(formatAuthorDisplayLabel(users.find((u) => u.user_id === world.userFinId)!)).toBe(
      "李明（财务部 · 会计）",
    );
    // 确认前图谱 0 渲染候选边
    const graph = (await callAppJson(world, "GET", "/api/graph")) as {
      edges: Array<{ source_id: string; target_id: string }>;
    };
    expect(
      graph.edges.some(
        (e) => e.source_id === relation.source_ref || e.target_id === relation.target_ref,
      ),
      "确认前候选关系绝不渲染进图谱",
    ).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// ⑥–⑧ 截断四分类世界（ADR-093 / AC-R18-02）：单篇短文档，按调用序号回放脚本
// ---------------------------------------------------------------------------

const TRUNC_MARKER = "截断对抗笔记";
const TRUNC_NOTE = [
  "---",
  "title: 截断对抗笔记",
  "tags:",
  "  - 架构",
  "---",
  "# 截断对抗笔记",
  "",
  "限界上下文 用于划分领域模型的边界。",
  "防腐层 隔离外部模型的语义差异。",
  "",
].join("\n");
const TRUNC_LINE_CTX = 8;
const TRUNC_LINE_ACL = 9;

const GOOD_TRUNC_OUTPUT = discoveryOutput({
  concepts: [
    conceptCandidate({
      name: "限界上下文",
      summary: "领域模型的显式边界。",
      locator: `L${TRUNC_LINE_CTX}`,
      excerpt: "限界上下文 用于划分领域模型的边界。",
    }),
    conceptCandidate({
      name: "防腐层",
      summary: "隔离外部语义差异的转换层。",
      locator: `L${TRUNC_LINE_ACL}`,
      excerpt: "防腐层 隔离外部模型的语义差异。",
    }),
  ],
});

/** 截断残文：合法 JSON 的前缀截断 + 独一无二的残文标记（用于「不回喂残文」断言）。 */
const RESIDUE_MARKER = "TRUNCATED_RESIDUE_9f2e-never-feed-back";
const TRUNCATED_OUTPUT = `${GOOD_TRUNC_OUTPUT.slice(0, GOOD_TRUNC_OUTPUT.length - 40)}${RESIDUE_MARKER}`;

interface TruncWorld {
  readonly app: { fetch: AppFetch };
  readonly services: Services;
  readonly docId: string;
  readonly contentHash: string;
}

async function seedTruncWorld(): Promise<TruncWorld> {
  const vaultDir = fs.mkdtempSync(path.join(os.tmpdir(), "cheeses-eval-trunc-"));
  tmpDirs.push(vaultDir);
  fs.mkdirSync(path.join(vaultDir, "notes"), { recursive: true });
  fs.writeFileSync(path.join(vaultDir, "notes/trunc.md"), `${TRUNC_NOTE}\n`, "utf8");
  const { app, services } = createApp({ libraryRealDir: vaultDir, watcherEnabled: false });
  await services.documents.scanLibrary();
  await services.accessPolicy.updateAccessPolicy(
    { ai_processing: { allowed_dir_prefixes: ["notes"] } },
    LOCAL_OWNER_AUTH_CONTEXT,
  );
  await services.documents.scanLibrary();
  const doc = services.documents
    .documentsTree()
    .items.find((d) => d.relative_path === "notes/trunc.md");
  if (!doc) {
    throw new Error("截断夹具笔记必须入池");
  }
  return { app, services, docId: doc.id, contentHash: doc.content_hash };
}

function buildTruncPipeline(
  world: TruncWorld,
  handles: Pick<ScriptedCallerHandles, "caller" | "clusteringLlm">,
): DiscoveryPipeline {
  return new DiscoveryPipeline({
    store: world.services.store,
    piiGuard: world.services.ai.piiGuard,
    callLlm: handles.caller,
    clusteringLlm: handles.clusteringLlm,
  });
}

describe("v2-network-effect 截断处置（ADR-093 四分类 / AC-R18-02 / incomplete_batches）", () => {
  it("⑥首轮截断 → 缩量重试 1 次成功：不回喂残文、请求缩量、分类正确、incomplete_batches 显式", async () => {
    assertM18ServerSurfaceReady(TRUNCATION_SURFACE);
    const world = await seedTruncWorld();
    setDiscoveryEnv();
    const KEY_LINE = "限界上下文 用于划分领域模型的边界。";
    const goodRetry = discoveryOutput({
      concepts: [
        conceptCandidate({
          name: "限界上下文",
          summary: "领域模型的显式边界。",
          locator: `L${TRUNC_LINE_CTX}`,
          excerpt: KEY_LINE,
        }),
      ],
    });
    const truncatedOnce = `${goodRetry.slice(0, goodRetry.length - 40)}${RESIDUE_MARKER}`;
    let keyAttempts = 0;
    const handles = makeScriptedCaller({
      discover: (_docMarker, messages) => {
        const user = messages.find((m) => m.role === "user")?.content ?? "";
        if (!user.includes(KEY_LINE)) {
          // 不承载概念行的小块照常成功（回空提案），保证计数断言只盯目标块
          return { content: discoveryOutput({ concepts: [] }), finish_reason: "stop" };
        }
        keyAttempts += 1;
        return keyAttempts === 1
          ? { content: truncatedOnce, finish_reason: "length" }
          : { content: goodRetry, finish_reason: "stop" };
      },
      cluster: () => ({ content: '{"clusters":[]}', finish_reason: "stop" }),
    });
    const run = await buildTruncPipeline(world, handles).runDiscovery({
      scope: "document",
      document_id: world.docId,
    });
    // 分类正确：截断走缩量重试（而非校验失败回喂），最终成功
    expect(run.status).toBe("completed");
    const keyCalls = handles.calls.filter((call) =>
      call.messages.some((m) => m.role === "user" && m.content.includes(KEY_LINE)),
    );
    expect(keyCalls).toHaveLength(2);
    const first = keyCalls[0]!;
    const second = keyCalls[1]!;
    // 不回喂残文：重试请求绝不携带首轮截断残文标记，也绝不以 assistant 残文消息回喂
    expect(JSON.stringify(second.messages)).not.toContain(RESIDUE_MARKER);
    expect(second.messages.some((m) => m.role === "assistant")).toBe(false);
    // 缩量：重试请求面严格小于首轮请求面
    const firstUser = first.messages
      .filter((m) => m.role === "user")
      .map((m) => m.content)
      .join("\n");
    const secondUser = second.messages
      .filter((m) => m.role === "user")
      .map((m) => m.content)
      .join("\n");
    expect(secondUser.length, "截断重试必须缩量（请求面变小）").toBeLessThan(firstUser.length);
    // 重试成功后候选真实落库
    expect(run.pending_concepts_added).toBe(1);
    expect(world.services.store.listPendingConcepts().map((p) => p.name)).toEqual(["限界上下文"]);
    // 文档完成水位正常推进（完成态 = contentHash）
    const latestRun = world.services.store.getLatestAiRun();
    expect(latestRun?.doc_hashes[world.docId]).toBe(world.contentHash);
    // incomplete_batches 显式（0 也显式）。口径与 Server 实测一致：两桶 =「正常未闭合补齐
    // 成功」+「缩量重试仍截断作废」；截断缩量重试【成功】（reduced_retry）既非补齐也非作废，
    // 不计入两桶 → 本用例为 0；截断恢复的可见性由 llm_call 审计与 ⑦ 的作废计数承担。
    expect(run.incomplete_batches, "incomplete_batches 必须显式输出（0 也显式）").toBeDefined();
    expect(run.incomplete_batches).toBe(0);
  });

  it("⑦持续截断 → 诚实判块失败 + truncated 水位不推进 + 重发防白烧", async () => {
    assertM18ServerSurfaceReady(TRUNCATION_SURFACE);
    const world = await seedTruncWorld();
    setDiscoveryEnv();
    const KEY_LINE = "限界上下文 用于划分领域模型的边界。";
    const handles = makeScriptedCaller({
      discover: (_docMarker, messages) => {
        const user = messages.find((m) => m.role === "user")?.content ?? "";
        if (!user.includes(KEY_LINE)) {
          return { content: discoveryOutput({ concepts: [] }), finish_reason: "stop" };
        }
        return { content: TRUNCATED_OUTPUT, finish_reason: "length" };
      },
      cluster: () => ({ content: '{"clusters":[]}', finish_reason: "stop" }),
    });
    const run = await buildTruncPipeline(world, handles).runDiscovery({
      scope: "document",
      document_id: world.docId,
    });
    // 诚实失败：不静默采纳半截结果
    expect(run.status).toBe("failed");
    // 缩量重试拓扑有界：整块/子块仍截断即诚实作废，绝不无限重试（恰 1 轮缩量拆半）
    const keyCalls = handles.calls.filter((call) =>
      call.messages.some((m) => m.role === "user" && m.content.includes(KEY_LINE)),
    );
    expect(keyCalls.length).toBeGreaterThanOrEqual(2);
    expect(keyCalls.length).toBeLessThanOrEqual(6);
    expect(run.pending_concepts_added).toBe(0);
    expect(world.services.store.listPendingConcepts()).toHaveLength(0);
    // 第 4 态水位：truncated:<model_fingerprint>:<content_hash>，绝不推进为完成态
    const latestRun = world.services.store.getLatestAiRun();
    const watermark = latestRun?.doc_hashes[world.docId] ?? "";
    expect(
      watermark.startsWith("truncated:"),
      `水位必须为 truncated:* 形态，实际 ${watermark}`,
    ).toBe(true);
    expect(watermark).toContain(world.contentHash);
    expect(watermark).not.toBe(world.contentHash);
    // 截断作废批次必须计入 incomplete_batches 且显式
    expect(run.incomplete_batches).toBeDefined();
    expect(run.incomplete_batches).toBeGreaterThanOrEqual(1);

    // 重发防白烧：不 force 的增量复跑绝不重复出网（truncated 水位锁定截断态）
    const callsBefore = handles.calls.length;
    const rerun = await buildTruncPipeline(world, handles).runDiscovery({
      scope: "document",
      document_id: world.docId,
    });
    expect(handles.calls).toHaveLength(callsBefore);
    expect(rerun.pending_concepts_added).toBe(0);
  });

  it("⑧畸形输出 → 整批作废不静默采纳：与截断分流（畸形不回喂垃圾，直接作废）", async () => {
    const world = await seedTruncWorld();
    setDiscoveryEnv();
    const KEY_LINE = "限界上下文 用于划分领域模型的边界。";
    const MALFORMED = `{"concepts":[{"name":"半截概念","summary":${RESIDUE_MARKER}`;
    const handles = makeScriptedCaller({
      discover: (_docMarker, messages) => {
        const user = messages.find((m) => m.role === "user")?.content ?? "";
        if (!user.includes(KEY_LINE)) {
          return { content: discoveryOutput({ concepts: [] }), finish_reason: "stop" };
        }
        return { content: MALFORMED, finish_reason: "stop" };
      },
      cluster: () => ({ content: '{"clusters":[]}', finish_reason: "stop" }),
    });
    const run = await buildTruncPipeline(world, handles).runDiscovery({
      scope: "document",
      document_id: world.docId,
    });
    expect(run.status).toBe("failed");
    // 畸形与截断分流：畸形（finish_reason=stop 但非法 JSON）整批作废，不回喂垃圾
    const keyCalls = handles.calls.filter((call) =>
      call.messages.some((m) => m.role === "user" && m.content.includes(KEY_LINE)),
    );
    expect(keyCalls).toHaveLength(1);
    // 整批作废：零半截候选静默入库
    expect(run.pending_concepts_added).toBe(0);
    expect(world.services.store.listPendingConcepts()).toHaveLength(0);
    expect(
      world.services.store.getLatestAiRun()?.error_message,
      "作废必须落审计可见（error_message 非空）",
    ).toBeTruthy();
    // 畸形不属于「补齐/截断作废」两桶：incomplete_batches 显式为 0
    expect(run.incomplete_batches, "incomplete_batches 必须显式输出（0 也显式）").toBe(0);
  });
});
