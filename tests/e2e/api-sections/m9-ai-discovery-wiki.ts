import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import {
  API_PATHS,
  AuditLogsResponseSchema,
  ClusterAcceptResponseSchema,
  ConceptDetailResponseSchema,
  ConceptWriteResponseSchema,
  CreateRelationResponseSchema,
  type DiscoveryRunResponse,
  DiscoveryRunResponseSchema,
  DomainWriteResponseSchema,
  GetAccessPolicyResponseSchema,
  GetSettingsResponseSchema,
  GraphResponseSchema,
  ListConceptsResponseSchema,
  PendingConceptDetailResponseSchema,
  RejectConceptResponseSchema,
  ScanLibraryResponseSchema,
  SecuritySettingsResponseSchema,
  UpdateAccessPolicyResponseSchema,
  UpdateAiPreferencesResponseSchema,
  WikiDraftDiscardResponseSchema,
  WikiDraftResponseSchema,
  apiPathHelpers,
  normalizeTerm,
  relationFingerprint,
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

/** 收集库内全部文件相对路径（快照真身文件集合用；.cheeses/ 索引除外）。 */
function collectTruthRelativePaths(vaultDir: string): string[] {
  const results: string[] = [];
  const walk = (currentDir: string): void => {
    for (const entry of fs.readdirSync(currentDir, { withFileTypes: true })) {
      if (entry.name === ".cheeses") {
        continue;
      }
      const fullPath = path.join(currentDir, entry.name);
      if (entry.isDirectory()) {
        walk(fullPath);
      } else if (entry.isFile()) {
        results.push(path.relative(vaultDir, fullPath).split(path.sep).join("/"));
      }
    }
  };
  walk(vaultDir);
  return results;
}
import {
  ALLOWLIST_EMAIL,
  MOCK_API_KEY,
  MOCK_NAME_PLACEHOLDER,
  MOCK_PERSON_NAME,
  type MockLlmEndpoint,
  buildChatCompletion,
  buildContaminatedNoteContent,
  buildMockAiEnvForTasks,
  collectForbiddenPlaintexts,
  installPlaceholderRestoreScript,
  startMockLlmEndpoint,
} from "../m8-fixtures.js";

/**
 * M9 API 段（剧本 11 + 12 / AC-R9-01~04 / VAL-08 / ADR-052，契约 07 §2.2）：
 * - ①② 发现两阶段全链：围栏出域契约、防幻觉门计数、decisions.yaml 拒绝指纹永不复活、
 *   同义归并采纳（merge_pending）→ 概念确认 → 候选关系确认与永久驳回；
 * - ③ ADR-093 双分支：畸形不回喂整批作废（run failed）；可解析 Schema 不合回喂重试 1 次恢复；
 * - ④ PII 双模式云端出域实测（自动跳过 0 出网 / 自动脱敏还原 0 残留）；
 * - ⑤ 目录范围与增量水位（未变更 0 处理、改盘后复跑 1 篇）；
 * - ⑥ Wiki 起草 + CAS 双指纹落盘（fill / append / 409 并发冲突 / 用户微调 / 放弃草稿）；
 * - ⑦ AI 偏好（开关 + 提示词前缀拼入出域 prompt，绝不递增 ontology_version）+ 未配置槽位 422。
 */

/** 服务端 sha256Hex 形态（`sha256:<hex>` 前缀），wiki-apply 的 draft_sha256 必须一致。 */
function sha256HexPrefixed(content: string): string {
  return `sha256:${crypto.createHash("sha256").update(content, "utf8").digest("hex")}`;
}

function buildJwtNote(title: string, heading: string, tailLine: string): string {
  return [
    "---",
    `title: ${title}`,
    "tags:",
    "  - 架构",
    "---",
    `# ${heading}`,
    "",
    "JWT 是 JSON Web Token 的缩写，用于无状态鉴权。",
    "JWT 依赖签名密钥进行防篡改。",
    "",
    tailLine,
    "",
  ].join("\n");
}

/** 绝对行号（1-based）：两篇 jwt 笔记 L8/L9 行内容刻意一致，同一 mock 回包对两篇都逐字可核验。 */
const LINE_FULL_NAME = 8;
const LINE_SIGNING_KEY = 9;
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

/** 剧本 11 标准 mock 回包：合法提案 + 幻觉概念（L999）+ 已驳回指纹概念 + 上下文外端点关系。 */
function buildGoodDiscoveryOutput(): string {
  return JSON.stringify({
    concepts: [
      conceptCandidate({
        name: "JWT",
        summary: "JSON Web Token 的无状态令牌机制。",
        locator: `L${LINE_FULL_NAME}`,
        excerpt: EXCERPT_FULL_NAME,
      }),
      conceptCandidate({
        name: "JSON Web Token",
        summary: "JWT 的全称展开形式。",
        locator: `L${LINE_FULL_NAME}`,
        excerpt: EXCERPT_FULL_NAME,
      }),
      conceptCandidate({
        name: "签名密钥",
        summary: "用于令牌签名的密钥材料。",
        locator: `L${LINE_SIGNING_KEY}`,
        excerpt: EXCERPT_SIGNING_KEY,
      }),
      conceptCandidate({
        name: "幽灵幻觉概念",
        summary: "不在原文中的幻觉概念。",
        locator: "L999",
        excerpt: "不存在的一行。",
      }),
      conceptCandidate({
        name: "已驳回旧概念",
        summary: "曾被永久驳回的候选（应被 decisions.yaml 指纹拦截）。",
        locator: `L${LINE_FULL_NAME}`,
        excerpt: EXCERPT_FULL_NAME,
      }),
    ],
    relations: [
      {
        source_name: "JWT",
        target_name: "签名密钥",
        relation_type: "DEPENDS_ON",
        rationale: "JWT 依赖签名密钥进行防篡改。",
        evidence: [{ locator: `L${LINE_SIGNING_KEY}`, excerpt: EXCERPT_SIGNING_KEY }],
      },
      {
        source_name: "JWT",
        target_name: "上下文外幽灵",
        relation_type: "RELATED_TO",
        rationale: "端点不在本次喂给模型的文本中。",
        evidence: [{ locator: `L${LINE_SIGNING_KEY}`, excerpt: EXCERPT_SIGNING_KEY }],
      },
    ],
    clusters: [
      { primary_name: "JWT", member_names: ["JSON Web Token"], rationale: "同一事物的两种写法。" },
    ],
  });
}

/** 反向关系回包（双端确认后复跑产出可确认/可永久驳回的新候选关系）。 */
function buildReverseRelationOutput(): string {
  return JSON.stringify({
    concepts: [],
    relations: [
      {
        source_name: "签名密钥",
        target_name: "JWT",
        relation_type: "RELATED_TO",
        rationale: "签名密钥服务于 JWT 的防篡改验证。",
        evidence: [{ locator: `L${LINE_SIGNING_KEY}`, excerpt: EXCERPT_SIGNING_KEY }],
      },
    ],
    clusters: [],
  });
}

const WIKI_DRAFT_TEXT = "模型起草的综述正文（M9 API 剧本 12）：JWT 用于无状态鉴权的签名令牌机制。";

function buildWikiDraftOutput(): string {
  return JSON.stringify({ draft_markdown: WIKI_DRAFT_TEXT });
}

interface M9StoryContext {
  readonly api: ApiClient;
  readonly vault: IsolatedVault;
  readonly server: IsolatedServerHandle;
  readonly mock: MockLlmEndpoint;
  readonly engineeringDomainId: string;
}

async function withM9StoryVault(
  runCase: CaseRunner,
  cases: (ctx: M9StoryContext) => Promise<void>,
): Promise<void> {
  const vault = createIsolatedVault();
  const mock = await startMockLlmEndpoint();
  let server: IsolatedServerHandle | undefined;
  try {
    server = await startIsolatedServer({
      vaultDir: vault.dir,
      // 出域槽位指向非回环「云端形态」端点：PII 守卫对回环端点按 ADR-051 直通不拦，
      // 本套件 ④ 的双模式断言（跳过 / 脱敏）必须真实经过守卫。
      extraEnv: buildMockAiEnvForTasks(mock, ["discovery", "wiki"], { endpoint: "cloud" }),
    });
    await patchWatcherViaApi(server.baseUrl, vault, false);
    const api = new ApiClient(server.baseUrl, vault);
    // v1.3（ADR-073）：域回归纯语义空间（无授权字段）；云端 AI 允许范围唯一经
    // PATCH access_policy.ai_processing 把 notes/ 目录加入白名单（白名单门生效的前提）
    const domain = await api.expectSuccess("POST", API_PATHS.DOMAINS, DomainWriteResponseSchema, {
      name: "工程笔记",
      description: "M9 主题域",
      color: "sky",
      match_tags: ["架构"],
    });
    await api.expectSuccess(
      "PATCH",
      API_PATHS.SETTINGS_ACCESS_POLICY,
      UpdateAccessPolicyResponseSchema,
      { ai_processing: { allowed_dir_prefixes: ["notes"] } },
    );
    await cases({ api, vault, server, mock, engineeringDomainId: domain.domain.id });
  } finally {
    await server?.stop();
    await mock.stop();
    vault.cleanup();
  }
}

/** 快照真身文件集合（ontology/ 全部 + 含 concepts/ 在内的全部 .md 原文）。 */
function snapshotTruth(vaultDir: string): Map<string, { sha256: string; bytes: Buffer }> {
  const truthFiles = collectTruthRelativePaths(vaultDir).filter(
    (rel: string) => rel.startsWith("ontology/") || rel.endsWith(".md"),
  );
  return snapshotVaultFiles(vaultDir, truthFiles);
}

/** 红队断言：真身文件集合与逐字节内容在发现运行前后零变化（提案仅驻留派生层）。 */
function assertTruthUnchanged(
  before: Map<string, { sha256: string; bytes: Buffer }>,
  vaultDir: string,
  context: string,
): void {
  const currentFiles = collectTruthRelativePaths(vaultDir).filter(
    (rel: string) => rel.startsWith("ontology/") || rel.endsWith(".md"),
  );
  assert.deepEqual(
    currentFiles.sort(),
    [...before.keys()].sort(),
    `${context}: 真身文件集合严禁增删（发现运行严禁写任何真身文件）`,
  );
  for (const [relPath, snapshot] of before) {
    const current = fs.readFileSync(path.join(vaultDir, relPath));
    const currentSha = `sha256:${crypto.createHash("sha256").update(current).digest("hex")}`;
    assert.equal(currentSha, snapshot.sha256, `${context}: 真身文件 ${relPath} 严禁被改写`);
  }
}

async function runDiscovery(
  api: ApiClient,
  body: Record<string, unknown>,
): Promise<DiscoveryRunResponse> {
  return api.expectSuccess("POST", API_PATHS.AI_DISCOVERY_RUN, DiscoveryRunResponseSchema, body);
}

export async function runM9AiDiscoveryWikiSuite(runCase: CaseRunner): Promise<void> {
  await withM9StoryVault(runCase, async (ctx) => {
    const { api, vault, server, mock, engineeringDomainId } = ctx;

    let jwtADocId = "";
    let piiDocId = "";
    let clusterId = "";
    let jwtConceptId = "";

    await runCase(
      "M9 段 14① 前置: 主题域与 jwt/PII 笔记播种（match_tags 逻辑关联 + 校准入池 + ai_processing 白名单直通）",
      async () => {
        writeTextFile(
          vault.dir,
          "notes/tech/jwt-a.md",
          buildJwtNote("JWT 架构笔记 A", "JWT 学习笔记", "上下文行：本文还涉及令牌刷新机制。"),
        );
        writeTextFile(
          vault.dir,
          "notes/tech/jwt-b.md",
          buildJwtNote("JWT 架构笔记 B", "JWT 进阶笔记", "上下文行：令牌刷新细节见 jwt-a。"),
        );
        writeTextFile(vault.dir, "notes/authorized-pii.md", buildContaminatedNoteContent("架构"));
        await scanLibraryViaApi(server.baseUrl);
        const tree = await getDocumentsTreeViaApi(server.baseUrl, vault);
        const byPath = (rel: string): string => {
          const found = tree.items.find((d) => d.relative_path === rel);
          assert.ok(found, `播种笔记必须入池: ${rel}`);
          assert.ok(
            found.resolved_domain_ids?.includes(engineeringDomainId),
            `带 #架构 标签的笔记必须被授权域按 match_tags 逻辑关联: ${rel}`,
          );
          return found.id;
        };
        jwtADocId = byPath("notes/tech/jwt-a.md");
        piiDocId = byPath("notes/authorized-pii.md");
      },
    );

    await runCase(
      "M9-API ①: 发现全链（剧本 11）—— 围栏出域契约、VAL-08 防幻觉计数、decisions.yaml 指纹拦截、归并建议仅落派生层且真身零改动",
      async () => {
        // 前置 A：先经 mock 产出 pending「已驳回旧概念」，再走 API 永久驳回写 decisions.yaml 指纹
        mock.setResponseScript(() => ({
          status: 200,
          body: buildChatCompletion(
            JSON.stringify({
              concepts: [
                conceptCandidate({
                  name: "已驳回旧概念",
                  summary: "将被永久驳回的候选。",
                  locator: `L${LINE_FULL_NAME}`,
                  excerpt: EXCERPT_FULL_NAME,
                }),
              ],
              relations: [],
              clusters: [],
            }),
          ),
        }));
        const seeded = await runDiscovery(api, { scope: "document", document_id: jwtADocId });
        assert.equal(seeded.pending_concepts_added, 1, "前置播种必须产出 1 条 pending 候选");
        await api.expectSuccess("POST", API_PATHS.CONCEPTS_REJECT, RejectConceptResponseSchema, {
          pending_key: normalizeTerm("已驳回旧概念"),
        });

        // 前置 B：预置已确认概念「签名密钥」（候选关系目标端可解析为已确认概念）
        await api.expectSuccess("POST", API_PATHS.CONCEPTS, ConceptWriteResponseSchema, {
          name: "签名密钥",
          summary: "用于令牌签名的密钥材料。",
          key_points: ["签名密钥的核心要点"],
          domain_ids: [engineeringDomainId],
        });

        // 剧本 11 主运行：切换标准回包，force 全量
        mock.setResponseScript(() => ({
          status: 200,
          body: buildChatCompletion(buildGoodDiscoveryOutput()),
        }));
        mock.clearRequests();
        const truthBefore = snapshotTruth(vault.dir);
        const decisionsText = fs.readFileSync(
          path.join(vault.dir, "ontology/decisions.yaml"),
          "utf8",
        );
        assert.ok(
          decisionsText.includes(`concept:${normalizeTerm("已驳回旧概念")}`),
          "永久驳回必须已写 concept 指纹进 decisions.yaml",
        );

        const run = await runDiscovery(api, {
          scope: "document",
          document_id: jwtADocId,
          force: true,
        });
        assert.equal(run.status, "completed");
        assert.equal(run.processed_docs, 1);
        assert.equal(
          run.pending_concepts_added,
          2,
          "仅 JWT / JSON Web Token 两条合法候选入派生层（签名密钥已确认 → exists）",
        );
        assert.equal(
          run.filtered_hallucination_count,
          2,
          "幻觉概念（L999）+ 已驳回指纹概念必须各计 1 次拦截",
        );
        assert.equal(run.clusters_added, 1);
        assert.equal(run.pending_relations_added, 1);
        assert.equal(run.pii_skipped_count, 0);

        // 出域契约：围栏 nonce + L<n>| 行前缀 + json_object + Bearer 真密钥
        assert.ok(mock.requests.length >= 1, "发现运行必须真实出网到 mock 端点");
        const outbound = mock.requests[mock.requests.length - 1]!;
        assert.equal(outbound.authorization, `Bearer ${MOCK_API_KEY}`, "服务端必须携带真密钥出域");
        const payload = outbound.json as {
          response_format?: { type?: string };
          messages?: Array<{ role: string; content: string }>;
        };
        assert.equal(payload.response_format?.type, "json_object", "必须强制 json_object 输出");
        assert.equal(payload.messages?.[0]?.role, "system");
        const userMessage = payload.messages?.find((m) => m.role === "user")?.content ?? "";
        assert.ok(userMessage.includes("UNTRUSTED_DOC_"), "必须携带随机 nonce 不可信围栏");
        assert.ok(
          userMessage.includes(`L${LINE_FULL_NAME}|${EXCERPT_FULL_NAME}`),
          "喂给模型的文本必须携带 L<n>| 行号前缀原文",
        );
        assert.ok(userMessage.includes("DEPENDS_ON"), "必须注入已注册关系类型清单");

        // 真身零改动：提案仅驻留 .cheeses/index.sqlite
        assertTruthUnchanged(truthBefore, vault.dir, "剧本 11 主运行");

        // 派生层回读：合法候选入待确认、幻觉/已驳回 0 出现、1 个归并组
        const pending = await api.expectSuccess(
          "GET",
          `${API_PATHS.CONCEPTS}?status=pending`,
          ListConceptsResponseSchema,
        );
        const pendingNames = pending.items.map((c) => c.name);
        assert.ok(pendingNames.includes("JWT"), "JWT 候选必须入待确认");
        assert.ok(pendingNames.includes("JSON Web Token"), "同义候选必须入待确认");
        assert.ok(!pendingNames.includes("幽灵幻觉概念"), "幻觉概念严禁入待确认");
        assert.ok(!pendingNames.includes("已驳回旧概念"), "已驳回指纹严禁复活");
        assert.ok(pending.clusters, "存在归并建议时 clusters 必须非空");
        assert.equal(pending.clusters?.length, 1);
        clusterId = pending.clusters![0]!.cluster_id;
      },
    );

    await runCase(
      "M9-API ②: 概念确认与关系审核 —— 归并采纳 suggested_aliases、确认落盘带别名、候选关系确认入图与永久驳回永不复活",
      async () => {
        // ① 归并采纳（merge_pending，SQLite only）：次词并为主词建议别名
        const accepted = await api.expectSuccess(
          "POST",
          apiPathHelpers.clusterAccept(clusterId),
          ClusterAcceptResponseSchema,
          { mode: "merge_pending" },
        );
        assert.ok(accepted.merged_pending, "merge_pending 必须返回合并后的 pending 候选");
        assert.equal(accepted.merged_pending!.name, "JWT");
        const mergedAliases = accepted.merged_pending!.draft_aliases ?? [];
        assert.ok(
          mergedAliases.includes("JSON Web Token"),
          `次词必须并入建议别名，实际: ${mergedAliases.join(", ")}`,
        );
        const pendingDetail = await api.expectSuccess(
          "GET",
          apiPathHelpers.conceptPendingByKey(normalizeTerm("JWT")),
          PendingConceptDetailResponseSchema,
        );
        assert.ok(
          (pendingDetail.suggested_aliases ?? []).includes("JSON Web Token"),
          "pending 详情必须回显 suggested_aliases（确认表单预填）",
        );

        // ② 确认 JWT 概念落盘（aliases 预填自建议别名）
        const confirmed = await api.expectSuccess(
          "POST",
          API_PATHS.CONCEPTS_CONFIRM,
          ConceptWriteResponseSchema,
          {
            pending_key: normalizeTerm("JWT"),
            name: "JWT",
            aliases: pendingDetail.suggested_aliases ?? [],
            summary: "JSON Web Token 的无状态令牌机制。",
            key_points: ["由三段 Base64 组成", "依赖签名密钥防篡改"],
            domain_ids: [engineeringDomainId],
          },
        );
        jwtConceptId = confirmed.concept.id;
        assert.ok(
          confirmed.concept.aliases.includes("JSON Web Token"),
          "确认后的概念页必须带归并别名",
        );
        assert.ok(
          fs
            .readFileSync(path.join(vault.dir, confirmed.concept.note_path), "utf8")
            .includes("JSON Web Token"),
          "概念磁盘文件必须含别名",
        );

        // ③ 图谱 0 边（候选关系严禁上主画布）
        const graphBefore = await api.expectSuccess("GET", API_PATHS.GRAPH, GraphResponseSchema);
        assert.equal(graphBefore.edges.length, 0, "候选关系确认前图谱必须 0 边");

        // ④ 剧本 11③ 原生闭环（P0-4 / P0-5）：双端确认落盘后候选关系端点已自动升级为
        // concept 且保留完整 evidence[]，无需复跑发现即可在概念详情待审区直接看到并确认
        const detail = await api.expectSuccess(
          "GET",
          apiPathHelpers.conceptById(jwtConceptId),
          ConceptDetailResponseSchema,
        );
        assert.equal(
          detail.pending_relations?.length,
          1,
          "概念详情必须直接挂出已升级的候选关系待审区（无需重跑发现）",
        );
        assert.ok(
          (detail.pending_relations![0]!.evidence?.length ?? 0) >= 1,
          "候选关系必须完整保留原文 evidence[]（P0-4）",
        );
        const pendingRelId = detail.pending_relations![0]!.pending_rel_id;

        // ⑤ 确认候选关系 → ai_confirmed 落 relations.yaml，图谱出现边
        const relationConfirmed = await api.expectSuccess(
          "POST",
          apiPathHelpers.relationPendingConfirm(pendingRelId),
          CreateRelationResponseSchema,
          {},
        );
        assert.equal(relationConfirmed.relation.assertion_origin, "ai_confirmed");
        const graphAfter = await api.expectSuccess("GET", API_PATHS.GRAPH, GraphResponseSchema);
        assert.equal(graphAfter.edges.length, 1, "确认后图谱必须出现 1 条边");

        // ⑥ 反向候选关系 → 永久驳回写 decisions.yaml 关系指纹 → 复跑永不复活
        mock.setResponseScript(() => ({
          status: 200,
          body: buildChatCompletion(buildReverseRelationOutput()),
        }));
        const reverseRun = await runDiscovery(api, {
          scope: "document",
          document_id: jwtADocId,
          force: true,
        });
        assert.equal(reverseRun.pending_relations_added, 1, "反向候选关系必须产出");
        const detailAfterReverse = await api.expectSuccess(
          "GET",
          apiPathHelpers.conceptById(jwtConceptId),
          ConceptDetailResponseSchema,
        );
        // 校准注：⑤ 已确认消费掉前一条候选关系（确认即删派生行），此时详情待审区
        // 只剩刚产出的反向候选关系 1 条。
        assert.equal(detailAfterReverse.pending_relations?.length, 1);
        const reverseRelId = detailAfterReverse.pending_relations![0]!.pending_rel_id;
        await api.expectSuccess(
          "POST",
          apiPathHelpers.relationPendingReject(reverseRelId),
          RejectConceptResponseSchema,
        );
        const decisionsAfterReject = fs.readFileSync(
          path.join(vault.dir, "ontology/decisions.yaml"),
          "utf8",
        );
        const expectedFingerprint = relationFingerprint("签名密钥", "RELATED_TO", "JWT");
        assert.ok(
          decisionsAfterReject.includes(expectedFingerprint),
          `decisions.yaml 必须写关系指纹 ${expectedFingerprint}`,
        );
        const graphAfterReject = await api.expectSuccess(
          "GET",
          API_PATHS.GRAPH,
          GraphResponseSchema,
        );
        assert.equal(graphAfterReject.edges.length, 1, "驳回后图谱必须保持不变");
        const revivalRun = await runDiscovery(api, {
          scope: "document",
          document_id: jwtADocId,
          force: true,
        });
        assert.equal(revivalRun.pending_relations_added, 0, "命中关系驳回指纹的候选必须永不复活");
      },
    );

    await runCase(
      "M9-API ③（ADR-093 双分支）: 畸形（不可解析）JSON 不回喂恰 1 次出网整批作废（run failed + 错误/审计可观测）；可解析但 Schema 不合保留回喂重试 1 次恢复",
      async () => {
        // —— 分支 A：畸形（不可解析）→ M18 新语义：不回喂垃圾，恰 1 次出网整批作废 ——
        mock.setResponseScript(() => ({
          status: 200,
          body: buildChatCompletion("这不是合法 JSON 输出"),
        }));
        mock.clearRequests();
        const malformed = await runDiscovery(api, {
          scope: "document",
          document_id: jwtADocId,
          force: true,
        });
        assert.equal(malformed.status, "failed", "畸形输出必须整批作废（run failed）");
        assert.equal(malformed.pending_concepts_added, 0);
        // 不回喂：恰 1 次出网，且首次调用严禁携带回喂报错（无 assistant 残文回喂）
        assert.equal(mock.requests.length, 1, "畸形必须恰 1 次出网（零回喂）");
        assert.ok(!mock.requests[0]!.rawBody.includes("重新输出"), "畸形路径严禁回喂报错");
        // M18 显式口径：畸形不属于「补齐/截断作废」两桶，incomplete_batches 显式为 0
        assert.equal(malformed.incomplete_batches, 0);
        // 错误/审计可观测（HTTP 面）：llm_call 审计落畸形作废行
        const malformedAudit = await api.expectSuccess(
          "GET",
          `${API_PATHS.AUDIT_LOGS}?limit=50&category=llm_call`,
          AuditLogsResponseSchema,
        );
        assert.ok(
          malformedAudit.items.some(
            (i) =>
              i.status === "error" && i.summary.includes("整批作废") && i.summary.includes("畸形"),
          ),
          "畸形作废必须落 llm_call 审计（错误可观测）",
        );

        // —— 分支 B：可解析但 Schema 不合 → 回喂重试 1 次恢复（ADR-052 既有语义保留）——
        let callCount = 0;
        mock.setResponseScript(() => {
          callCount += 1;
          return {
            status: 200,
            body: buildChatCompletion(
              callCount % 2 === 1
                ? // 可解析 JSON，但 concepts 非数组（Schema strict 不合 → 走回喂重试，非畸形）
                  JSON.stringify({ concepts: "not-an-array", relations: [], clusters: [] })
                : buildGoodDiscoveryOutput(),
            ),
          };
        });
        mock.clearRequests();
        const recovered = await runDiscovery(api, {
          scope: "document",
          document_id: jwtADocId,
          force: true,
        });
        assert.equal(recovered.status, "completed", "回喂重试后必须恢复完成");
        assert.equal(recovered.processed_docs, 1);
        assert.equal(mock.requests.length, 2, "Schema 不合 + 回喂重试恰好 2 次出网");
        assert.ok(!mock.requests[0]!.rawBody.includes("重新输出"), "首次调用严禁携带回喂报错");
        assert.ok(
          mock.requests[1]!.rawBody.includes("重新输出") &&
            mock.requests[1]!.rawBody.includes("结构化校验"),
          "重试调用必须回喂结构化校验错误",
        );
      },
    );

    await runCase(
      "M9-API ④: PII 双模式云端出域实测 —— 自动跳过 0 出网记 pii_event；自动脱敏占位符替换 + 白名单豁免 + 回包还原 0 残留",
      async () => {
        // PII 策略：自建人名项 + 白名单（API 写通道，等价设置面）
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
        await api.expectSuccess("PATCH", API_PATHS.SETTINGS_PII, SecuritySettingsResponseSchema, {
          allowlist_add: [ALLOWLIST_EMAIL],
        });

        // skip 模式：0 出网 + pii_event 审计
        await api.expectSuccess("PATCH", API_PATHS.SETTINGS_PII, SecuritySettingsResponseSchema, {
          mode: "skip_document",
        });
        mock.setResponseScript(() => undefined);
        mock.clearRequests();
        const skipped = await runDiscovery(api, { scope: "document", document_id: piiDocId });
        assert.equal(skipped.status, "skipped_pii");
        assert.equal(skipped.pii_skipped_count, 1);
        assert.equal(skipped.processed_docs, 0);
        assert.equal(mock.requests.length, 0, "自动跳过模式严禁任何出网请求");
        const piiLogs = await api.expectSuccess(
          "GET",
          `${API_PATHS.AUDIT_LOGS}?limit=50&category=pii_event`,
          AuditLogsResponseSchema,
        );
        assert.ok(
          piiLogs.items.some((i) => i.operation === "discovery" && i.status === "skipped"),
          "跳过事件必须记入 pii_event 审计",
        );
        const skippedLogsSerialized = JSON.stringify(piiLogs);
        for (const needle of collectForbiddenPlaintexts()) {
          assert.ok(
            !skippedLogsSerialized.includes(needle),
            `pii_event 审计严禁出现明文 "${needle.slice(0, 12)}…"`,
          );
        }

        // redact 模式：占位符出域 + 白名单豁免 + 回包还原
        await api.expectSuccess("PATCH", API_PATHS.SETTINGS_PII, SecuritySettingsResponseSchema, {
          mode: "redact_and_restore",
        });
        installPlaceholderRestoreScript(mock);
        const truthBefore = snapshotTruth(vault.dir);
        mock.clearRequests();
        const redacted = await runDiscovery(api, { scope: "document", document_id: piiDocId });
        assert.equal(redacted.status, "completed");
        assert.ok(redacted.pii_redacted_count >= 1);
        assert.equal(redacted.pii_skipped_count, 0);
        assert.ok(mock.requests.length >= 1, "脱敏模式必须真实出网");
        const outbound = mock.requests.map((r) => r.rawBody).join("\n");
        assert.ok(outbound.includes(MOCK_NAME_PLACEHOLDER), "出域请求体必须替换人名为占位符");
        assert.ok(outbound.includes(ALLOWLIST_EMAIL), "白名单邮箱必须豁免并保持明文");
        for (const needle of collectForbiddenPlaintexts()) {
          assert.ok(
            !outbound.includes(needle),
            `出域请求体严禁明文 "${needle.slice(0, 12)}…"（0 明文出域红线）`,
          );
        }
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
        assertTruthUnchanged(truthBefore, vault.dir, "PII 脱敏运行");
      },
    );

    await runCase(
      "M9-API ⑤: 增量水位与退役目录 scope 拒收 (ADR-083) —— scope=directory 422、未变更复跑 0 处理、改盘后复跑恰好 1 篇",
      async () => {
        mock.setResponseScript(() => ({
          status: 200,
          body: buildChatCompletion(buildGoodDiscoveryOutput()),
        }));
        // 步骤 1（ADR-083 零兼容层）：退役的 scope="directory" 与 dir_path 必须 422 拒收
        await api.expectError("POST", API_PATHS.AI_DISCOVERY_RUN, 422, {
          scope: "directory",
          dir_path: "notes/tech",
        });

        // 步骤 2：新文档入池后，incremental_authorized force 跑齐全部授权文档（a/b/c/PII）
        writeTextFile(
          vault.dir,
          "notes/tech/jwt-c.md",
          buildJwtNote("JWT 架构笔记 C", "JWT 补充笔记", "上下文行：令牌轮换细节见 jwt-b。"),
        );
        await scanLibraryViaApi(server.baseUrl);
        const baselineRun = await runDiscovery(api, {
          scope: "incremental_authorized",
          force: true,
        });
        assert.equal(
          baselineRun.processed_docs,
          4,
          "全量 force 必须覆盖 a/b/c/PII 全部 4 篇授权文档",
        );
        // 校准注：decisions.yaml 概念指纹绑定 (name, document_id, document_hash)——
        // 「已驳回旧概念」的驳回只对 jwt-a 生效；同名候选在 jwt-b/c 属新 (文档, 哈希)
        // 组合，按契约允许重新进入待确认（仅 1 条：jwt-c 处理时按 pending_key 去重）。
        assert.equal(
          baselineRun.pending_concepts_added,
          1,
          "仅「已驳回旧概念」在新文档组合下重入待确认",
        );

        // 步骤 3：内容未变更的增量发现必须 0 处理（合并水位跨运行保留）
        const incrementalIdle = await runDiscovery(api, { scope: "incremental_authorized" });
        // 自诊断：极偶发出现 1 篇重处理时，补跑一次并附带两次完整结果定位漂移文档窗口
        let incrementalIdleSecond: DiscoveryRunResponse | null = null;
        if (incrementalIdle.processed_docs !== 0) {
          incrementalIdleSecond = await runDiscovery(api, {
            scope: "incremental_authorized",
          });
        }
        assert.deepEqual(
          {
            first: incrementalIdle,
            second: incrementalIdleSecond,
          },
          {
            first: { ...incrementalIdle, processed_docs: 0 },
            second: null,
          },
          "内容未变更时增量发现必须 0 处理（增量水位；first=首跑完整结果，second=补跑定位）",
        );

        // 步骤 4：改盘 jwt-a → 复跑恰好处理该 1 篇；同内容再跑 0 处理
        // （水位跨运行合并：0 处理的 completed 运行保留基线 doc_hashes，空跑/空闲运行
        // 不再重置水位；此处用 document 单篇范围精确断言处理计数。）
        const touched = path.join(vault.dir, "notes/tech/jwt-a.md");
        fs.appendFileSync(touched, "补充行：JWT 撤销依赖签名密钥轮换。\n");
        await new Promise<void>((resolve) => setTimeout(resolve, 200));
        await scanLibraryViaApi(server.baseUrl);
        const incremental = await runDiscovery(api, {
          scope: "document",
          document_id: jwtADocId,
        });
        assert.equal(incremental.processed_docs, 1, "改盘后复跑必须恰好处理 1 篇");
        const incrementalAgain = await runDiscovery(api, {
          scope: "document",
          document_id: jwtADocId,
        });
        assert.equal(incrementalAgain.processed_docs, 0, "同内容紧随复跑必须 0 处理");
      },
    );

    await runCase(
      "M9-API ⑥: Wiki 起草与 CAS 落盘（剧本 12 API 段）—— 磁盘零改动起草、fill/append 建议、409 并发冲突、用户微调共存、放弃草稿",
      async () => {
        // v1.3（ADR-073）：白名单口径按「概念全部出处证据路径」裁决——授权概念必须携带
        // 指向已白名单目录（notes/）笔记的真实证据，否则零证据概念恒走 confirm 门
        const currentTree = await getDocumentsTreeViaApi(server.baseUrl, vault);
        const jwtACurrent = currentTree.items.find(
          (d) => d.relative_path === "notes/tech/jwt-a.md",
        );
        assert.ok(jwtACurrent, "jwt-a 笔记必须仍在池内（证据锚点）");
        const created = await api.expectSuccess(
          "POST",
          API_PATHS.CONCEPTS,
          ConceptWriteResponseSchema,
          {
            name: "令牌刷新机制",
            summary: "JWT 的访问令牌续期机制。",
            key_points: ["短效访问令牌 + 刷新令牌"],
            domain_ids: [engineeringDomainId],
            evidence: [
              {
                document_id: jwtADocId,
                relative_path: "notes/tech/jwt-a.md",
                content_hash: jwtACurrent.content_hash ?? "",
                locator: "L8",
                excerpt: EXCERPT_FULL_NAME,
              },
            ],
          },
        );
        const wikiConceptId = created.concept.id;
        const noteAbs = path.join(vault.dir, created.concept.note_path);

        // 对照：默认知识域、零出处证据的概念（证据路径集为空 → 云端白名单外）→
        // v1.3 confirm 语义：未带 one_time_consent 返 403 AI_CONSENT_REQUIRED
        const unauthorized = await api.expectSuccess(
          "POST",
          API_PATHS.CONCEPTS,
          ConceptWriteResponseSchema,
          {
            name: "未授权草稿对象",
            summary: "落在默认知识域的对照概念。",
            key_points: ["默认域概念"],
          },
        );
        await api.expectError(
          "POST",
          API_PATHS.AI_WIKI_DRAFT,
          403,
          { concept_id: unauthorized.concept.id },
          "AI_CONSENT_REQUIRED",
        );

        // v1.3 单次确认通道：one_time_consent=true 仅放行当次并记审计（绝不改写策略）
        mock.setResponseScript(() => ({
          status: 200,
          body: buildChatCompletion(buildWikiDraftOutput()),
        }));
        const consented = await api.expectSuccess(
          "POST",
          API_PATHS.AI_WIKI_DRAFT,
          WikiDraftResponseSchema,
          { concept_id: unauthorized.concept.id, one_time_consent: true },
        );
        assert.equal(consented.draft_markdown, WIKI_DRAFT_TEXT, "单次确认后综述起草必须跑通");
        const consentAudits = await api.expectSuccess(
          "GET",
          `${API_PATHS.AUDIT_LOGS}?limit=100&category=llm_call`,
          AuditLogsResponseSchema,
        );
        assert.ok(
          consentAudits.items.some(
            (row) => row.operation === "wiki" && row.summary.includes("one_time_consent"),
          ),
          "综述起草单次确认必须记入 ai_audit_logs（one_time_consent 摘要）",
        );
        const policyAfterConsent = await api.expectSuccess(
          "GET",
          API_PATHS.SETTINGS_ACCESS_POLICY,
          GetAccessPolicyResponseSchema,
        );
        assert.deepEqual(
          policyAfterConsent.access_policy.ai_processing.allowed_dir_prefixes,
          ["notes"],
          "one_time_consent 仅当次放行，严禁改写 access_policy.ai_processing",
        );
        assert.deepEqual(
          policyAfterConsent.access_policy.ai_processing.allowed_doc_ids,
          [],
          "单次确认综述严禁把对照概念塞进单篇白名单",
        );

        mock.setResponseScript(() => ({
          status: 200,
          body: buildChatCompletion(buildWikiDraftOutput()),
        }));

        // ① 授权概念起草：suggested_mode=fill、磁盘字节零改动
        const diskBefore = fs.readFileSync(noteAbs);
        const draft = await api.expectSuccess(
          "POST",
          API_PATHS.AI_WIKI_DRAFT,
          WikiDraftResponseSchema,
          { concept_id: wikiConceptId },
        );
        assert.equal(draft.suggested_mode, "fill", "自由正文为空时必须建议 fill");
        assert.deepEqual(fs.readFileSync(noteAbs), diskBefore, "起草阶段磁盘必须零改动");

        // ② fill 应用：草稿进 ## 说明与思考，## 要点原样保留，ontology_version 递增
        const applied = await api.expectSuccess(
          "POST",
          apiPathHelpers.conceptWikiApply(wikiConceptId),
          ConceptWriteResponseSchema,
          {
            draft_id: draft.draft_id,
            draft_sha256: draft.draft_sha256,
            base_file_sha256: draft.base_file_sha256,
            mode: "fill",
          },
        );
        assert.ok(applied.ontology_version > created.ontology_version, "落盘必须递增版本");
        const afterFill = fs.readFileSync(noteAbs, "utf8");
        assert.ok(afterFill.includes("## 说明与思考"), "落盘必须包含自由正文标题");
        assert.ok(afterFill.includes(WIKI_DRAFT_TEXT), "草稿正文必须进入自由正文");
        assert.ok(afterFill.includes("## 要点"), "要点区必须原样保留");
        const detailAfterFill = await api.expectSuccess(
          "GET",
          apiPathHelpers.conceptById(wikiConceptId),
          ConceptDetailResponseSchema,
        );
        assert.deepEqual(
          detailAfterFill.concept.key_points,
          ["短效访问令牌 + 刷新令牌"],
          "要点结构化数据必须与草稿共存不互覆",
        );
        assert.equal(detailAfterFill.wiki_draft, undefined, "应用后草稿必须被消费删除");

        // ③ 模拟 Obsidian 手写编辑（自由正文区内追加）→ 复起草建议 append
        fs.appendFileSync(noteAbs, "（Obsidian 手写补充：刷新令牌轮换策略。）\n");
        await scanLibraryViaApi(server.baseUrl);
        const draft2 = await api.expectSuccess(
          "POST",
          API_PATHS.AI_WIKI_DRAFT,
          WikiDraftResponseSchema,
          { concept_id: wikiConceptId },
        );
        assert.equal(draft2.suggested_mode, "append", "自由正文非空时必须建议 append");
        assert.notEqual(draft2.base_file_sha256, draft.base_file_sha256);

        // ④ 并发篡改 → 陈旧 base_file_sha256 提交必须 409 CAS 拦截
        fs.appendFileSync(noteAbs, "（并发篡改行：另一个窗口的编辑。）\n");
        await scanLibraryViaApi(server.baseUrl);
        await api.expectError(
          "POST",
          apiPathHelpers.conceptWikiApply(wikiConceptId),
          409,
          {
            draft_id: draft2.draft_id,
            draft_sha256: draft2.draft_sha256,
            base_file_sha256: draft2.base_file_sha256,
            mode: "append",
          },
          "CONFLICT_DISK_MODIFIED",
        );

        // ⑤ 重新起草 + 用户微调（draft_sha256 按微调后文本计算）→ 手写与草稿共存
        const draft3 = await api.expectSuccess(
          "POST",
          API_PATHS.AI_WIKI_DRAFT,
          WikiDraftResponseSchema,
          { concept_id: wikiConceptId },
        );
        const edited = `${draft3.draft_markdown}\n（用户微调）`;
        const appliedEdited = await api.expectSuccess(
          "POST",
          apiPathHelpers.conceptWikiApply(wikiConceptId),
          ConceptWriteResponseSchema,
          {
            draft_id: draft3.draft_id,
            draft_sha256: sha256HexPrefixed(edited),
            base_file_sha256: draft3.base_file_sha256,
            mode: "append",
            edited_markdown: edited,
          },
        );
        assert.ok(appliedEdited.ontology_version > applied.ontology_version);
        const finalDisk = fs.readFileSync(noteAbs, "utf8");
        assert.ok(finalDisk.includes("（Obsidian 手写补充"), "手写正文必须保留");
        assert.ok(finalDisk.includes(WIKI_DRAFT_TEXT), "草稿正文必须共存");
        assert.ok(finalDisk.includes("（用户微调）"), "用户微调必须随提交落盘");

        // ⑥ 放弃草稿：DELETE 后详情 wiki_draft 消失
        await api.expectSuccess("POST", API_PATHS.AI_WIKI_DRAFT, WikiDraftResponseSchema, {
          concept_id: wikiConceptId,
        });
        await api.expectSuccess(
          "DELETE",
          apiPathHelpers.aiWikiDraftByConcept(wikiConceptId),
          WikiDraftDiscardResponseSchema,
        );
        const detailFinal = await api.expectSuccess(
          "GET",
          apiPathHelpers.conceptById(wikiConceptId),
          ConceptDetailResponseSchema,
        );
        assert.equal(detailFinal.wiki_draft, undefined, "放弃后详情严禁残留草稿");
      },
    );

    await runCase(
      "M9-API ⑦: AI 偏好与未配置槽位 —— 偏好开关关闭归并 + 前缀拼入出域 prompt 且不递增版本；wiki 槽位留空 422",
      async () => {
        const settingsBefore = await api.expectSuccess(
          "GET",
          API_PATHS.SETTINGS,
          GetSettingsResponseSchema,
        );
        const patched = await api.expectSuccess(
          "PATCH",
          API_PATHS.SETTINGS_AI_PREFERENCES,
          UpdateAiPreferencesResponseSchema,
          {
            enable_synonym_clustering: false,
            discovery_prompt_prefix: "侧重网关鉴权与令牌轮换场景",
          },
        );
        assert.equal(patched.ai_preferences.enable_synonym_clustering, false);
        assert.equal(patched.ai_preferences.discovery_prompt_prefix, "侧重网关鉴权与令牌轮换场景");
        const settingsAfter = await api.expectSuccess(
          "GET",
          API_PATHS.SETTINGS,
          GetSettingsResponseSchema,
        );
        assert.equal(
          settingsAfter.ontology_version,
          settingsBefore.ontology_version,
          "AI 偏好写入绝不递增 ontology_version",
        );

        mock.setResponseScript(() => ({
          status: 200,
          body: buildChatCompletion(buildGoodDiscoveryOutput()),
        }));
        mock.clearRequests();
        const prefRun = await runDiscovery(api, {
          scope: "document",
          document_id: jwtADocId,
          force: true,
        });
        assert.equal(prefRun.clusters_added, 0, "关闭同义归并后严禁产出归并建议");
        const outbound = mock.requests.map((r) => r.rawBody).join("\n");
        assert.ok(
          outbound.includes("侧重网关鉴权与令牌轮换场景"),
          "自定义发现前缀必须拼入出域 prompt",
        );
        await api.expectSuccess(
          "PATCH",
          API_PATHS.SETTINGS_AI_PREFERENCES,
          UpdateAiPreferencesResponseSchema,
          { enable_synonym_clustering: true, discovery_prompt_prefix: "" },
        );

        // 未配置 wiki 槽位：第二个隔离服务（仅 discovery env）→ 422 明确报错
        const secondVault = createIsolatedVault();
        const secondMock = await startMockLlmEndpoint();
        let secondServer: IsolatedServerHandle | undefined;
        try {
          secondServer = await startIsolatedServer({
            vaultDir: secondVault.dir,
            extraEnv: buildMockAiEnvForTasks(secondMock, ["discovery"]),
          });
          const secondApi = new ApiClient(secondServer.baseUrl, secondVault);
          await secondApi.expectError(
            "POST",
            API_PATHS.AI_WIKI_DRAFT,
            422,
            { concept_id: "whatever" },
            "VALIDATION_ERROR",
          );
        } finally {
          await secondServer?.stop();
          await secondMock.stop();
          secondVault.cleanup();
        }
      },
    );
  });
}
