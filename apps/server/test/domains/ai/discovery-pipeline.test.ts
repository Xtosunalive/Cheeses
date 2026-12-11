import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { LOCAL_OWNER_AUTH_CONTEXT, normalizeTerm } from "@cheeses/shared";
import { afterEach, describe, expect, it } from "vitest";
import { closeSqliteHandlesInDir } from "../../../../../vitest.setup.js";
import { createApp } from "../../../src/app.js";
import { sha256Hex } from "../../../src/core/loader-truth.js";
import { DiscoveryPipeline } from "../../../src/domains/ai/discovery-pipeline.js";
import type { DiscoveryLlmCaller } from "../../../src/domains/ai/discovery-pipeline.js";

/**
 * 两阶段发现管线镜像单测（ADR-052 / AC-R9-01~02 / EC-12~14，契约 07 §2.2）：
 * 授权硬门 403（0 出网）、增量水位、VAL-08 防幻觉门（幻觉行号 / 驳回指纹 / 上下文外端点）、
 * 坏 JSON 回喂重试 1 次 / 连续非法整批作废、PII 双模式、占位符回包还原与派生层落库边界。
 */

const tmpDirs: string[] = [];
const envPatches: Array<[string, string | undefined]> = [];

function setEnv(key: string, value: string): void {
  envPatches.push([key, process.env[key]]);
  process.env[key] = value;
}

function removeEnv(key: string): void {
  delete process.env[key];
}

afterEach(() => {
  for (const [key, value] of envPatches.splice(0).reverse()) {
    if (value === undefined) {
      removeEnv(key);
    } else {
      process.env[key] = value;
    }
  }
  for (const dir of tmpDirs.splice(0)) {
    closeSqliteHandlesInDir(dir);
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

function createTempVault(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cheeses-m9-discovery-"));
  fs.mkdirSync(path.join(dir, "notes"), { recursive: true });
  tmpDirs.push(dir);
  return dir;
}

function makeFakeLlm(script: (callIndex: number, messages: unknown) => string): {
  caller: DiscoveryLlmCaller;
  calls: Array<{ messages: ReadonlyArray<{ role: string; content: string }> }>;
} {
  const calls: Array<{ messages: ReadonlyArray<{ role: string; content: string }> }> = [];
  const caller: DiscoveryLlmCaller = async (options) => {
    calls.push({ messages: options.messages });
    // 跨篇同义归并请求（契约 R9 阶段 2）单独回空簇，不消耗既有脚本序号
    if (options.messages.some((m) => m.content.includes("【跨篇同义归并候选清单】"))) {
      return {
        content: '{"clusters":[]}',
        provider: "api.example.com",
        request_model: "mock-model",
        response_model: "mock-model",
        input_tokens: 10,
        output_tokens: 10,
        finish_reason: "stop",
        latency_ms: 1,
      };
    }
    return {
      content: script(calls.length, options.messages),
      provider: "api.example.com",
      request_model: "mock-model",
      response_model: "mock-model",
      input_tokens: 10,
      output_tokens: 10,
      finish_reason: "stop",
      latency_ms: 1,
    };
  };
  return { caller, calls };
}

const JWT_NOTE = [
  "---",
  "title: JWT 笔记",
  "tags:",
  "  - 架构",
  "---",
  "# JWT 学习笔记",
  "",
  "JWT 是 JSON Web Token 的缩写。",
  "JWT 依赖签名密钥进行防篡改。",
  "",
  "相关概念包括令牌刷新机制。",
].join("\n");

const GOOD_OUTPUT = JSON.stringify({
  concepts: [
    {
      name: "JWT",
      summary: "JSON Web Token 的无状态令牌机制。",
      key_points: ["由三段 Base64 组成", "依赖签名防篡改"],
      properties: {},
      evidence: [{ locator: "L8", excerpt: "JWT 是 JSON Web Token 的缩写。" }],
    },
    {
      name: "签名密钥",
      summary: "用于令牌签名的对称或非对称密钥。",
      key_points: ["防篡改基石"],
      properties: {},
      evidence: [{ locator: "L9", excerpt: "JWT 依赖签名密钥进行防篡改。" }],
    },
    {
      name: "JSON Web Token",
      summary: "JWT 的全称展开形式。",
      key_points: ["与 JWT 同义"],
      properties: {},
      evidence: [{ locator: "L8", excerpt: "JWT 是 JSON Web Token 的缩写。" }],
    },
    {
      name: "幽灵幻觉概念",
      summary: "不在原文中的幻觉。",
      key_points: ["幻觉"],
      properties: {},
      evidence: [{ locator: "L99", excerpt: "不存在的一行。" }],
    },
  ],
  relations: [
    {
      source_name: "JWT",
      target_name: "签名密钥",
      relation_type: "DEPENDS_ON",
      rationale: "JWT 依赖签名密钥防篡改。",
      evidence: [{ locator: "L9", excerpt: "JWT 依赖签名密钥进行防篡改。" }],
    },
    {
      source_name: "JWT",
      target_name: "上下文外端点",
      relation_type: "RELATED_TO",
      rationale: "幻觉端点。",
      evidence: [{ locator: "L9", excerpt: "JWT 依赖签名密钥进行防篡改。" }],
    },
  ],
  clusters: [
    { primary_name: "JWT", member_names: ["JSON Web Token"], rationale: "同一事物两种写法。" },
  ],
});

async function seedAuthorizedWorld() {
  const vaultDir = createTempVault();
  fs.writeFileSync(path.join(vaultDir, "notes/jwt.md"), `${JWT_NOTE}\n`, "utf8");
  const { app, services, ...rest } = createApp({ libraryRealDir: vaultDir, watcherEnabled: false });
  await services.documents.scanLibrary();
  const created = await services.domains.createDomain(
    {
      name: "工程笔记",
      color: "sky",
      match_tags: ["架构"],
      linked_doc_ids: [],
      linked_dir_prefixes: [],
      linked_concept_ids: [],
    },
    LOCAL_OWNER_AUTH_CONTEXT,
  );
  // v1.3（ADR-073）：云端白名单与知识域正交——notes/ 加入 ai_processing 允许范围
  await services.accessPolicy.updateAccessPolicy(
    { ai_processing: { allowed_dir_prefixes: ["notes"] } },
    LOCAL_OWNER_AUTH_CONTEXT,
  );
  const tree = services.documents.documentsTree();
  const doc = tree.items.find((d) => d.relative_path === "notes/jwt.md");
  return { app, services, domainId: created.domain.id, docId: doc!.id, vaultDir, rest };
}

function buildPipeline(
  services: ReturnType<typeof createApp>["services"],
  caller: DiscoveryLlmCaller,
) {
  return new DiscoveryPipeline({
    store: services.store,
    piiGuard: services.ai.piiGuard,
    callLlm: caller,
  });
}

describe("DiscoveryPipeline（两阶段按需增量发现）", () => {
  it("策略门禁：范围外未带确认 403 AI_CONSENT_REQUIRED 且 0 出网；one_time_consent=true 单次放行并落审计；ontology.yaml 零改写", async () => {
    const vaultDir = createTempVault();
    fs.writeFileSync(
      path.join(vaultDir, "notes/private.md"),
      ["---", "tags:", "  - 私密", "---", "# 私密笔记", "", "内部内容一行。"].join("\n"),
      "utf8",
    );
    fs.mkdirSync(path.join(vaultDir, "archive"), { recursive: true });
    fs.writeFileSync(
      path.join(vaultDir, "archive/secret.md"),
      "# 秘密\n\n绝密内容一行。\n",
      "utf8",
    );
    const { services } = createApp({ libraryRealDir: vaultDir, watcherEnabled: false });
    await services.documents.scanLibrary();
    // 允许范围仅含 面试/（Fail-Closed：notes/ 之外一律范围外）
    await services.accessPolicy.updateAccessPolicy(
      { ai_processing: { allowed_dir_prefixes: ["面试"] } },
      LOCAL_OWNER_AUTH_CONTEXT,
    );
    await services.documents.scanLibrary();
    const doc = services.documents
      .documentsTree()
      .items.find((d) => d.relative_path === "notes/private.md")!;
    const ontologyAbs = path.join(vaultDir, "ontology/ontology.yaml");
    const ontologyBefore = fs.readFileSync(ontologyAbs, "utf8");
    const { caller, calls } = makeFakeLlm(() => GOOD_OUTPUT);
    setEnv("CHEESES_AI_DISCOVERY_BASE_URL", "https://api.example.com/v1");
    setEnv("CHEESES_AI_DISCOVERY_MODEL", "mock-model");
    setEnv("CHEESES_AI_DISCOVERY_API_KEY_VAR", "CHEESES_TEST_FAKE_KEY");
    setEnv("CHEESES_TEST_FAKE_KEY", "k");
    const pipeline = buildPipeline(services, caller);

    // 范围外未带确认：403 AI_CONSENT_REQUIRED，0 出网
    await expect(
      pipeline.runDiscovery({ scope: "document", document_id: doc.id }),
    ).rejects.toMatchObject({ status: 403, code: "AI_CONSENT_REQUIRED" });
    expect(calls.length).toBe(0);
    expect(fs.readFileSync(ontologyAbs, "utf8")).toBe(ontologyBefore);

    // one_time_consent=true：单次放行执行 + 审计落账 + 策略真身零改写
    const result = await pipeline.runDiscovery({
      scope: "document",
      document_id: doc.id,
      one_time_consent: true,
    });
    expect(result.status).toBe("completed");
    expect(result.processed_docs).toBe(1);
    const consentAudit = services.store
      .listRecentAuditLogs(50)
      .find((log) => log.detail_summary.includes("单次确认"));
    expect(consentAudit?.ref_ids).toContain(doc.id);
    expect(fs.readFileSync(ontologyAbs, "utf8")).toBe(ontologyBefore);

    // 已排除目录（黑名单）文档按存在性伪装 404，且即便被加入白名单也绝不进入出域集合
    await services.ontology.addIgnorePath({ source_root: "default", path_prefix: "archive" });
    // 与路由层同语义：黑名单变更后触发一次 blacklist_change 全量同步（冻结投影刷新）
    await services.documents.runSyncedScan("blacklist_change");
    await services.accessPolicy.updateAccessPolicy(
      { ai_processing: { allowed_dir_prefixes: ["archive"] } },
      LOCAL_OWNER_AUTH_CONTEXT,
    );
    const secretDoc = services.documents
      .documentsTree({ include_blacklisted: true })
      .items.find((d) => d.relative_path === "archive/secret.md")!;
    expect(secretDoc.excluded_by_blacklist).toBe(true);
    await expect(
      pipeline.runDiscovery({ scope: "document", document_id: secretDoc.id }),
    ).rejects.toMatchObject({ status: 404, code: "NOT_FOUND" });
  });

  it("多块长文档：第 2 块起的围栏 L 前缀即绝对行号，候选跨块正常采纳（不误滤）", async () => {
    const { services, docId, vaultDir } = await seedAuthorizedWorld();
    // 追加至 >6000 字触发切块（标题边界开新块），第 2 块内放一条候选与其真实证据行
    const filler = Array.from(
      { length: 420 },
      (_, idx) => `填充段落 ${idx + 1}：无语义正文用于撑出多块篇幅。`,
    ).join("\n");
    fs.appendFileSync(
      path.join(vaultDir, "notes/jwt.md"),
      `\n\n## 补充章节\n\n${filler}\n\n令牌轮换机制依赖密钥轮换策略。\n`,
      "utf8",
    );
    await services.documents.scanLibrary();
    const runtime = services.store.getDocumentById(docId)!;
    const lines = (runtime.content_markdown ?? "").split(/\r?\n/);
    const boundaryLine = lines.findIndex((line) => line.startsWith("## 补充章节"));
    expect(boundaryLine).toBeGreaterThanOrEqual(0);
    const evidenceLine = boundaryLine + 2 + 420 + 1; // 标题 + 空行 + 420 段填充 + 空行后
    expect(lines[evidenceLine]).toContain("令牌轮换机制依赖密钥轮换策略。");

    setEnv("CHEESES_AI_DISCOVERY_BASE_URL", "https://api.example.com/v1");
    setEnv("CHEESES_AI_DISCOVERY_MODEL", "mock-model");
    setEnv("CHEESES_AI_DISCOVERY_API_KEY_VAR", "CHEESES_TEST_FAKE_KEY");
    setEnv("CHEESES_TEST_FAKE_KEY", "k");
    // 假模型校验它收到的第 2 块围栏 L 前缀已是绝对行号，并据此回填证据
    const evidenceAbsoluteLine = evidenceLine + 1;
    const { caller, calls } = makeFakeLlm((_callIndex, messages) => {
      const serialized = JSON.stringify(messages);
      // 仅在真实包含证据行的块返回候选（其余块返回空提案——跨块幻觉仍应被门过滤）
      if (!serialized.includes("令牌轮换机制依赖密钥轮换策略。")) {
        return JSON.stringify({ concepts: [], relations: [], clusters: [] });
      }
      // 含证据行的块：L 前缀必须是绝对行号（不得从 L1 重新编号）
      expect(serialized).toContain(`L${evidenceAbsoluteLine}|令牌轮换机制依赖密钥轮换策略。`);
      expect(/L1\|填充段落 1：/.test(serialized)).toBe(false);
      return JSON.stringify({
        concepts: [
          {
            name: "令牌轮换机制",
            summary: "依赖密钥轮换策略的令牌轮换机制。",
            key_points: ["跨块候选必须存活"],
            properties: {},
            evidence: [
              { locator: `L${evidenceAbsoluteLine}`, excerpt: "令牌轮换机制依赖密钥轮换策略。" },
            ],
          },
        ],
        relations: [],
        clusters: [],
      });
    });
    const pipeline = buildPipeline(services, caller);
    const result = await pipeline.runDiscovery({
      scope: "document",
      document_id: docId,
      force: true,
    });
    expect(result.pending_concepts_added).toBeGreaterThanOrEqual(1);
    expect(result.filtered_hallucination_count).toBe(0);
    expect(services.store.getPendingConcept(normalizeTerm("令牌轮换机制"))).toBeTruthy();
    expect(calls.length).toBeGreaterThanOrEqual(2);
    // 跨块聚合断言：后继块存在非 1 起始的绝对行号前缀（多块编号一致性）
    const allCalls = calls.map((c) => JSON.stringify(c.messages)).join("\n");
    expect(allCalls).toContain(`L${evidenceLine + 1}|令牌轮换机制依赖密钥轮换策略。`);
  });

  it("incremental_authorized 范围：未授权文档静默跳过（不 403），仅处理授权文档", async () => {
    const vaultDir = createTempVault();
    fs.writeFileSync(
      path.join(vaultDir, "notes/authorized.md"),
      ["---", "tags:", "  - 架构", "---", "# 授权笔记", "", "授权内容一行。"].join("\n"),
      "utf8",
    );
    fs.mkdirSync(path.join(vaultDir, "private"), { recursive: true });
    fs.writeFileSync(
      path.join(vaultDir, "private/secret.md"),
      ["---", "tags:", "  - 私密", "---", "# 私密笔记", "", "私密内容一行。"].join("\n"),
      "utf8",
    );
    const { services } = createApp({ libraryRealDir: vaultDir, watcherEnabled: false });
    await services.documents.scanLibrary();
    // v1.3：incremental_authorized 仅取 ai_batch_allowed=1（notes/ 白名单），范围外静默剔除
    await services.accessPolicy.updateAccessPolicy(
      { ai_processing: { allowed_dir_prefixes: ["notes"] } },
      LOCAL_OWNER_AUTH_CONTEXT,
    );
    await services.documents.scanLibrary();

    setEnv("CHEESES_AI_DISCOVERY_BASE_URL", "https://api.example.com/v1");
    setEnv("CHEESES_AI_DISCOVERY_MODEL", "mock-model");
    setEnv("CHEESES_AI_DISCOVERY_API_KEY_VAR", "CHEESES_TEST_FAKE_KEY");
    setEnv("CHEESES_TEST_FAKE_KEY", "k");
    const { caller, calls } = makeFakeLlm(() =>
      JSON.stringify({ concepts: [], relations: [], clusters: [] }),
    );
    const pipeline = buildPipeline(services, caller);
    const result = await pipeline.runDiscovery({ scope: "incremental_authorized" });
    expect(result.status).toBe("completed");
    expect(result.processed_docs).toBe(1);
    expect(calls.length).toBe(1);
    // 出域内容仅含授权笔记（私密笔记正文绝不进 prompt）
    const sent = JSON.stringify(calls[0]!.messages);
    expect(sent).toContain("授权内容一行。");
    expect(sent).not.toContain("私密内容一行。");
  });

  it("incremental_authorized 遇本机回环模型：免云端目录白名单、仍严守黑名单", async () => {
    const vaultDir = createTempVault();
    fs.writeFileSync(
      path.join(vaultDir, "notes/normal.md"),
      ["# 普通笔记", "", "本机模型可扫描内容。"].join("\n"),
      "utf8",
    );
    fs.mkdirSync(path.join(vaultDir, "blocked"), { recursive: true });
    fs.writeFileSync(
      path.join(vaultDir, "blocked/secret.md"),
      ["# 黑名单笔记", "", "黑名单绝不可扫描。"].join("\n"),
      "utf8",
    );
    const { services } = createApp({ libraryRealDir: vaultDir, watcherEnabled: false });
    await services.documents.scanLibrary();
    // 云端白名单保持全空，仅把 blocked/ 加入黑名单
    await services.ontology.addIgnorePath({ source_root: "default", path_prefix: "blocked" });

    setEnv("CHEESES_AI_DISCOVERY_BASE_URL", "http://127.0.0.1:11434/v1");
    setEnv("CHEESES_AI_DISCOVERY_MODEL", "local-qwen");
    const { caller, calls } = makeFakeLlm(() =>
      JSON.stringify({ concepts: [], relations: [], clusters: [] }),
    );
    const pipeline = buildPipeline(services, caller);
    const result = await pipeline.runDiscovery({ scope: "incremental_authorized" });
    expect(result.status).toBe("completed");
    expect(result.processed_docs).toBe(1);
    expect(calls.length).toBe(1);
    const sent = JSON.stringify(calls[0]!.messages);
    expect(sent).toContain("本机模型可扫描内容。");
    expect(sent).not.toContain("黑名单绝不可扫描。");
  });

  it("发现模型未配置时 422 明确报错（单任务留空即关闭）", async () => {
    const { services, docId } = await seedAuthorizedWorld();
    const { caller } = makeFakeLlm(() => GOOD_OUTPUT);
    removeEnv("CHEESES_AI_DISCOVERY_BASE_URL");
    removeEnv("CHEESES_AI_DISCOVERY_MODEL");
    const pipeline = buildPipeline(services, caller);
    await expect(
      pipeline.runDiscovery({ scope: "document", document_id: docId }),
    ).rejects.toMatchObject({ status: 422 });
  });

  it("两阶段全链：合法产出落派生层（幻觉/上下文外端点拦截计数）、真身零改动、水位与审计齐备", async () => {
    const { services, docId, vaultDir } = await seedAuthorizedWorld();
    const truthSnapshot = (): string => {
      const ontologyDir = path.join(vaultDir, "ontology");
      if (!fs.existsSync(ontologyDir)) {
        return "";
      }
      return fs
        .readdirSync(ontologyDir)
        .sort()
        .map(
          (file) => `${file}:${sha256Hex(fs.readFileSync(path.join(ontologyDir, file), "utf8"))}`,
        )
        .join("|");
    };
    const truthBefore = truthSnapshot();
    const { caller, calls } = makeFakeLlm(() => GOOD_OUTPUT);
    setEnv("CHEESES_AI_DISCOVERY_BASE_URL", "https://api.example.com/v1");
    setEnv("CHEESES_AI_DISCOVERY_MODEL", "mock-model");
    setEnv("CHEESES_AI_DISCOVERY_API_KEY_VAR", "CHEESES_TEST_FAKE_KEY");
    setEnv("CHEESES_TEST_FAKE_KEY", "k");
    const pipeline = buildPipeline(services, caller);
    const result = await pipeline.runDiscovery({ scope: "document", document_id: docId });

    expect(result.status).toBe("completed");
    expect(result.processed_docs).toBe(1);
    expect(result.pending_concepts_added).toBe(3);
    expect(result.clusters_added).toBe(1);
    expect(result.pending_relations_added).toBe(1);
    expect(result.filtered_hallucination_count).toBe(1);

    const pendingNames = services.store
      .listPendingConcepts()
      .map((p) => p.name)
      .sort();
    expect(pendingNames).toEqual(["JSON Web Token", "JWT", "签名密钥"]);
    expect(services.store.listSynonymClusters()).toHaveLength(1);
    expect(services.store.listPendingRelations()).toHaveLength(1);
    // 真身零改动（提案仅驻留派生层）
    expect(truthSnapshot()).toBe(truthBefore);

    // 围栏与 L 前缀 + 0 密钥出域到 prompt 的边界（密钥只在 authorization 头，由 llm-client 管理）
    const userMessage = calls[0]!.messages.find((m) => m.role === "user")!.content;
    expect(userMessage).toContain("UNTRUSTED_DOC_");
    expect(userMessage).toContain("L8|JWT 是 JSON Web Token 的缩写。");
    expect(userMessage).toContain("DEPENDS_ON");

    // 增量水位：同内容复跑 0 处理；force 重跑重新处理
    const second = await pipeline.runDiscovery({ scope: "document", document_id: docId });
    expect(second.processed_docs).toBe(0);
    const forced = await pipeline.runDiscovery({
      scope: "document",
      document_id: docId,
      force: true,
    });
    expect(forced.processed_docs).toBe(1);
    // 复跑去重：无重复 pending / cluster / relation
    expect(forced.pending_concepts_added).toBe(0);
    expect(forced.clusters_added).toBe(0);
    expect(forced.pending_relations_added).toBe(0);

    const latest = services.store.getLatestAiRun();
    expect(latest?.status).toBe("completed");
    const audits = services.store.listRecentAuditLogs(20);
    expect(audits.some((log) => log.category === "llm_call" && log.operation === "discovery")).toBe(
      true,
    );
  });

  it("VAL-08 驳回指纹：命中 decisions.yaml 概念指纹的候选 100% 拦截", async () => {
    const { services, docId } = await seedAuthorizedWorld();
    const runtimeDoc = services.store.getDocumentById(docId)!;
    services.store.setDecisions([
      {
        kind: "concept",
        fingerprint: `concept:${normalizeTerm("JWT")}`,
        document_id: docId,
        document_hash: runtimeDoc.document.content_hash,
        rejected_at: new Date().toISOString(),
      },
    ]);
    const { caller } = makeFakeLlm(() => GOOD_OUTPUT);
    setEnv("CHEESES_AI_DISCOVERY_BASE_URL", "https://api.example.com/v1");
    setEnv("CHEESES_AI_DISCOVERY_MODEL", "mock-model");
    setEnv("CHEESES_AI_DISCOVERY_API_KEY_VAR", "CHEESES_TEST_FAKE_KEY");
    setEnv("CHEESES_TEST_FAKE_KEY", "k");
    const pipeline = buildPipeline(services, caller);
    const result = await pipeline.runDiscovery({ scope: "document", document_id: docId });
    expect(result.pending_concepts_added).toBe(2);
    expect(result.filtered_hallucination_count).toBe(2);
    const names = services.store.listPendingConcepts().map((p) => p.name);
    expect(names).not.toContain("JWT");
  });

  function stubDiscoveryModelEnv(): void {
    setEnv("CHEESES_AI_DISCOVERY_BASE_URL", "https://api.example.com/v1");
    setEnv("CHEESES_AI_DISCOVERY_MODEL", "mock-model");
    setEnv("CHEESES_AI_DISCOVERY_API_KEY_VAR", "CHEESES_TEST_FAKE_KEY");
    setEnv("CHEESES_TEST_FAKE_KEY", "k");
  }

  it("M18 unclosed：正常结束未闭合确定性补闭合符后重过全量硬门（0 额外出网，incomplete_batches 记 1）", async () => {
    const { services, docId } = await seedAuthorizedWorld();
    stubDiscoveryModelEnv();
    const unclosed = GOOD_OUTPUT.slice(0, -1); // 去掉收尾 "}" 构造未闭合 JSON
    const { caller, calls } = makeFakeLlm(() => unclosed);
    const pipeline = buildPipeline(services, caller);
    const result = await pipeline.runDiscovery({
      scope: "document",
      document_id: docId,
      force: true,
    });
    expect(result.pending_concepts_added).toBe(3);
    expect(result.status).toBe("completed");
    expect(result.incomplete_batches).toBe(1);
    const discoveryCalls = calls.filter(
      (c) => !c.messages.some((m) => m.content.includes("【跨篇同义归并候选清单】")),
    );
    expect(discoveryCalls.length).toBe(1); // 补齐零额外出网：无回喂重试第二跳
  });

  it("M18 Schema 不合（合法 JSON 缺必填字段）→ 回喂重试 1 次恢复；畸形 → 整批即作废（run failed）", async () => {
    const { services, docId } = await seedAuthorizedWorld();
    stubDiscoveryModelEnv();

    // Schema 不合 → 既有回喂重试 1 次恢复
    let flip = false;
    const { caller } = makeFakeLlm(() => {
      if (!flip) {
        flip = true;
        return '{"concepts":[{"name":"不完整候选"}],"relations":[],"clusters":[]}';
      }
      return GOOD_OUTPUT;
    });
    const pipeline = buildPipeline(services, caller);
    const result = await pipeline.runDiscovery({
      scope: "document",
      document_id: docId,
      force: true,
    });
    expect(result.pending_concepts_added).toBe(3);
    expect(result.status).toBe("completed");
    expect(result.incomplete_batches).toBe(0);

    // 畸形（非截断且无法确定性补齐）→ 整批即作废（不回喂垃圾、不静默采纳半截结果）
    const { caller: badCaller, calls: badCalls } = makeFakeLlm(() => "{{{not-json");
    const pipeline2 = buildPipeline(services, badCaller);
    const failed = await pipeline2.runDiscovery({
      scope: "document",
      document_id: docId,
      force: true,
    });
    expect(failed.status).toBe("failed");
    expect(failed.pending_concepts_added).toBe(0);
    const discoveryBadCalls = badCalls.filter(
      (c) => !c.messages.some((m) => m.content.includes("【跨篇同义归并候选清单】")),
    );
    expect(discoveryBadCalls.length).toBe(1); // 畸形不回喂：仅首发 1 次
    expect(services.store.getLatestAiRun()?.error_message).toContain("整批作废");
  });

  it("PII skip 模式：命中即整篇跳过（0 出网，pii_skipped_count 记账）；redact 模式占位符出域且回包还原 0 残留", async () => {
    const vaultDir = createTempVault();
    const personName = "柳示例";
    const contaminated = [
      "---",
      "title: 含敏感项笔记",
      "tags:",
      "  - 架构",
      "---",
      "# 含敏感项笔记",
      "",
      `负责人：${personName} 负责令牌设计。`,
      "令牌刷新机制见下一段。",
    ].join("\n");
    fs.writeFileSync(path.join(vaultDir, "notes/pii.md"), `${contaminated}\n`, "utf8");
    const { services } = createApp({ libraryRealDir: vaultDir, watcherEnabled: false });
    await services.documents.scanLibrary();
    await services.accessPolicy.updateAccessPolicy(
      { ai_processing: { allowed_dir_prefixes: ["notes"] } },
      LOCAL_OWNER_AUTH_CONTEXT,
    );
    await services.documents.scanLibrary();
    const doc = services.documents
      .documentsTree()
      .items.find((d) => d.relative_path === "notes/pii.md")!;
    services.security.createPiiItem({
      name: "真实姓名",
      match_type: "exact",
      pattern: personName,
      placeholder: "[REDACTED_NAME]",
      enabled: true,
    });

    setEnv("CHEESES_AI_DISCOVERY_BASE_URL", "https://cloud.example.com/v1");
    setEnv("CHEESES_AI_DISCOVERY_MODEL", "mock-model");
    setEnv("CHEESES_AI_DISCOVERY_API_KEY_VAR", "CHEESES_TEST_FAKE_KEY");
    setEnv("CHEESES_TEST_FAKE_KEY", "k");

    // skip 模式：0 出网
    services.security.updatePiiSettings({ mode: "skip_document" });
    const { caller: skipCaller, calls: skipCalls } = makeFakeLlm(() =>
      JSON.stringify({ concepts: [], relations: [], clusters: [] }),
    );
    const skipPipeline = buildPipeline(services, skipCaller);
    const skipped = await skipPipeline.runDiscovery({ scope: "document", document_id: doc.id });
    expect(skipped.status).toBe("skipped_pii");
    expect(skipped.pii_skipped_count).toBe(1);
    expect(skipCalls.length).toBe(0);

    // redact 模式：出域占位符 + 回包当次还原（0 残留占位符进派生层）
    services.security.updatePiiSettings({ mode: "redact_and_restore" });
    const { caller: redactCaller, calls: redactCalls } = makeFakeLlm((callIndex, messages) => {
      const serialized = JSON.stringify(messages);
      expect(serialized).not.toContain(personName);
      expect(serialized).toContain("[REDACTED_NAME]");
      return JSON.stringify({
        concepts: [
          {
            name: `${personName}的令牌设计`,
            summary: "负责人主导的令牌刷新机制。",
            key_points: ["刷新机制"],
            properties: {},
            evidence: [{ locator: "L8", excerpt: "负责人：[REDACTED_NAME] 负责令牌设计。" }],
          },
        ],
        relations: [],
        clusters: [],
      });
    });
    const redactPipeline = buildPipeline(services, redactCaller);
    const redacted = await redactPipeline.runDiscovery({ scope: "document", document_id: doc.id });
    expect(redacted.status).toBe("completed");
    expect(redacted.pii_redacted_count).toBeGreaterThanOrEqual(1);
    const pending = services.store.listPendingConcepts();
    expect(pending).toHaveLength(1);
    expect(pending[0]!.name).toBe(`${personName}的令牌设计`);
    expect(JSON.stringify(pending)).not.toContain("[REDACTED_NAME]");
    expect(redactCalls.length).toBe(1);
    // 审计记账：pii_event + llm_call
    const audits = services.store.listRecentAuditLogs(20);
    expect(audits.some((log) => log.category === "pii_event")).toBe(true);
  });
});
