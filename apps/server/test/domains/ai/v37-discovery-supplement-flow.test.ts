import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createTempVault } from "../../../../../vitest.setup.js";
import { createApp } from "../../../src/app.js";
import { planDocumentChunks } from "../../../src/domains/ai/discovery-chunk-plan.js";
import { executeDocumentPlan } from "../../../src/domains/ai/discovery-document-plan.js";

/**
 * v3.7 W5 内置发现两条执行路径共用取材回归（UI-R9-03 / AC-R9-15 / 建议三）：
 * - 直接（/api/ai/discovery/run）与后台（/api/ai/discovery/jobs）共用同一补料装配：
 *   两次实际请求都含获准原句 + H1 短编号；旁证绝不含《巡检》自身；
 * - 历史段不进当前文件引文核验范围：模型引用历史原文行（逐字不符当前文档）的概念被
 *   VAL-08 证据门整条过滤，正常当前文档概念照常入待确认（数量分别断言）；
 * - 带补料的请求旁路块级派生缓存**读写**（重跑仍调模型），无补料块命中缓存零调用；
 * - 撤权后新请求补料为空（resolve 层已有独立回归，此处验路径整体）。
 * 全部夹具跑 `os.tmpdir()`，模型用回环替身，绝不真实出网。
 */

const servers: http.Server[] = [];
const tmpDirs: string[] = [];
const closeClosures: Array<() => void> = [];

afterEach(() => {
  for (const server of servers.splice(0)) server.close();
  for (const close of closeClosures.splice(0)) {
    try {
      close();
    } catch {
      // 已关闭跳过
    }
  }
  for (const dir of tmpDirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

const RETEST_QUOTE = "关闭重发后试了十次，每次一张";

/**
 * 内容可切换的回环模拟模型：证据组请求（含 E 编号行）返回全量分组；发现请求返回
 * `discoveryContent()` 当前值（测试可切换，含引用历史原文行的概念负例）。
 */
function startFakeModel(): Promise<{
  readonly port: number;
  readonly discoveryRequests: string[];
  setDiscoveryContent(content: string): void;
  stop(): void;
}> {
  const discoveryRequests: string[] = [];
  let discoveryContent = '{"concepts":[],"relations":[],"clusters":[]}';
  const server = http.createServer((req, res) => {
    let body = "";
    req.on("data", (chunk: Buffer) => {
      body += chunk;
    });
    req.on("end", () => {
      let userMessage = "";
      try {
        const parsed = JSON.parse(body) as { messages?: Array<{ role?: string; content: string }> };
        userMessage = parsed.messages?.find((m) => m.role === "user")?.content ?? "";
      } catch {
        userMessage = body;
      }
      const memberIds = [...userMessage.matchAll(/^E(\d+) /gm)].map((m) => `E${m[1]}`);
      let content: string;
      if (memberIds.length > 0) {
        content =
          memberIds.length >= 2
            ? JSON.stringify({
                groups: [
                  {
                    exclude: [],
                    members: memberIds,
                    topic: "同一实践过程的候选关联组",
                    event_type: "observed",
                    target_ref: memberIds[1],
                    rationale: "固定测试理由",
                  },
                ],
              })
            : '{"groups":[]}';
      } else {
        discoveryRequests.push(userMessage);
        content = discoveryContent;
      }
      res.setHeader("content-type", "application/json");
      res.end(
        JSON.stringify({
          choices: [{ message: { role: "assistant", content }, finish_reason: "stop" }],
        }),
      );
    });
  });
  return new Promise((resolve) => {
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      const port = typeof address === "object" && address ? address.port : 0;
      servers.push(server);
      resolve({
        port,
        discoveryRequests,
        setDiscoveryContent: (next) => {
          discoveryContent = next;
        },
        stop: () => server.close(),
      });
    });
  });
}

const BOOTSTRAP_TOKEN = "dsup-bootstrap-token";

async function bootstrapApp(vaultRealDir: string) {
  const { app, services } = createApp({
    libraryRealDir: vaultRealDir,
    authMode: "required",
    bootstrapToken: BOOTSTRAP_TOKEN,
  });
  closeClosures.push(() => {
    (services.store as unknown as { close?: () => void }).close?.();
    services.collab.close();
  });
  await services.system.initializeOnBoot();
  const bootRes = await app.request("/api/auth/bootstrap-owner", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      bootstrap_token: BOOTSTRAP_TOKEN,
      username: "alice",
      password: "dsup-owner-pass",
      name: "Alice",
    }),
  });
  expect(bootRes.status).toBe(200);
  const cookie = bootRes.headers.get("set-cookie")?.split(";")[0] ?? "";
  return { app, services, cookie };
}

async function configureLoopbackModel(
  app: ReturnType<typeof createApp>["app"],
  cookie: string,
  port: number,
) {
  const res = await app.request("/api/settings/ai-models", {
    method: "PATCH",
    headers: { "content-type": "application/json", cookie },
    body: JSON.stringify({
      default_model: { base_url: `http://127.0.0.1:${port}/v1`, model: "sim-m", api_key: "k" },
    }),
  });
  expect(res.status).toBe(200);
}

async function seedSameProjectVault(): Promise<{
  vaultRealDir: string;
  app: ReturnType<typeof createApp>["app"];
  services: ReturnType<typeof createApp>["services"];
  cookie: string;
  model: Awaited<ReturnType<typeof startFakeModel>>;
  inspectionId: string;
}> {
  const vault = createTempVault("dsup-vault-");
  tmpDirs.push(vault.dir);
  fs.mkdirSync(path.join(vault.realDir, "东馆"), { recursive: true });
  fs.writeFileSync(
    path.join(vault.realDir, "东馆", "巡检.md"),
    "---\nproject: 东馆\n---\n排练厅打印两张票，想再查关闭重发后的结果。\n",
  );
  fs.writeFileSync(
    path.join(vault.realDir, "东馆", "复验.md"),
    `---\nproject: 东馆\n---\n排练厅打印两张票的问题，${RETEST_QUOTE}。\n`,
  );
  const model = await startFakeModel();
  const { app, services, cookie } = await bootstrapApp(vault.realDir);
  await configureLoopbackModel(app, cookie, model.port);
  const scanRes = await app.request("/api/library/scan", {
    method: "POST",
    headers: { "content-type": "application/json", cookie },
    body: "{}",
  });
  expect(scanRes.status).toBe(200);
  const enableRes = await app.request("/api/settings/evidence-organize/enable", {
    method: "POST",
    headers: { "content-type": "application/json", cookie },
    body: JSON.stringify({ destination: "local_loopback", local_dir_prefixes: ["东馆/"] }),
  });
  expect(enableRes.status).toBe(200);
  const runOnceRes = await app.request("/api/settings/evidence-organize/run-once", {
    method: "POST",
    headers: { "content-type": "application/json", cookie },
    body: JSON.stringify({ destination: "local_loopback", local_dir_prefixes: ["东馆/"] }),
  });
  expect(runOnceRes.status).toBe(200);
  await until(() => services.evidenceOrganizeRunner.pendingCount() === 0);
  await until(() => services.store.getLatestAiRun()?.status !== "running");
  const inspectionId = [...services.store.listDocuments()].find(
    (item) => item.document.relative_path === "东馆/巡检.md",
  )!.document.id;
  return { vaultRealDir: vault.realDir, app, services, cookie, model, inspectionId };
}

async function until(condition: () => boolean, timeoutMs = 5000): Promise<void> {
  const start = Date.now();
  while (!condition()) {
    if (Date.now() - start > timeoutMs) throw new Error("until timeout");
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

describe("v3.7 W5 内置发现两条路径共用取材", () => {
  it("直接路径：实际请求含获准原句 + H1 编号；伪造摘录走原证据门、缺当前逐字依据走确定性核验，逐字有据正控保留", async () => {
    const { app, cookie, model, inspectionId, services } = await seedSameProjectVault();
    // 前置探针：补料服务在计划期同输入可解析出补料（装配正确性）。
    const probe = services.evidenceHistorySupplement.resolve({
      documentId: inspectionId,
      chunkText: "排练厅打印两张票，想再查关闭重发后的结果。",
      chunkStartLine: 4,
    });
    expect(probe).not.toBeNull();
    // 当前笔记原文（唯一可提取正文；任务正文是提问，历史给不出当前陈述）。
    const CURRENT = "排练厅打印两张票，想再查关闭重发后的结果。";
    const legalCurrentEvidence = [{ locator: "L4", excerpt: "排练厅打印两张票" }];
    // 伪造合法 JSON：摘录合法（逐字取自当前行）但其余字段只存在于历史段——
    // 负责人复测四类（历史摘要/历史要点/伪造原因名/当前笔记没有的属性）必须全部落不进候选。
    model.setDiscoveryContent(
      JSON.stringify({
        concepts: [
          {
            // 甲：伪造摘录（历史原句不是当前文档 L4 的逐字子串）→ 既有 VAL-08 证据门整条过滤。
            name: "排练厅打印两张票",
            key_points: ["排练厅打印两张票"],
            properties: {},
            evidence: [{ locator: "L4", excerpt: RETEST_QUOTE }],
            summary: "排练厅打印两张票",
          },
          {
            // 乙1：摘录合法，摘要只存在于历史段 → 出站确定性核验丢弃。
            name: "排练厅打印两张票",
            key_points: ["排练厅打印两张票"],
            properties: {},
            evidence: legalCurrentEvidence,
            summary: "关闭重发后试了十次，每次一张",
          },
          {
            // 乙2：摘录合法，要点只存在于历史段 → 丢弃。
            name: "排练厅打印两张票",
            key_points: ["关闭重发后试了十次，每次一张"],
            properties: {},
            evidence: legalCurrentEvidence,
            summary: "排练厅打印两张票",
          },
          {
            // 乙3：摘录合法，名称是历史里才出现的伪造原因 → 丢弃。
            name: "关闭重发失败",
            key_points: ["排练厅打印两张票"],
            properties: {},
            evidence: legalCurrentEvidence,
            summary: "排练厅打印两张票",
          },
          {
            // 乙4：摘录合法，属性是当前笔记没有的 → 丢弃。
            name: "排练厅打印两张票",
            key_points: ["排练厅打印两张票"],
            properties: { 失败次数: 10 },
            evidence: legalCurrentEvidence,
            summary: "排练厅打印两张票",
          },
          {
            // 乙5（返修三）：摘要用当前分散文字颠倒+标点拼接——每段仍是原文逐字
            // 子串，但整段非连续同序 → 连续同序核验丢弃（旧切段查重口径可骗过）。
            name: "排练厅打印两张票",
            key_points: ["排练厅打印两张票"],
            properties: {},
            evidence: legalCurrentEvidence,
            summary: "关闭重发后的结果，排练厅打印两张票",
          },
          {
            // 丙：正控——全部字段逐字得到当前笔记原文支持 → 必须保留入待确认。
            name: "排练厅打印两张票",
            key_points: ["排练厅打印两张票"],
            properties: {},
            evidence: legalCurrentEvidence,
            summary: "排练厅打印两张票",
          },
        ],
        relations: [],
        clusters: [],
      }),
    );
    const res = await app.request("/api/ai/discovery/run", {
      method: "POST",
      headers: { "content-type": "application/json", cookie },
      body: JSON.stringify({ scope: "document", document_id: inspectionId, force: true }),
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as { pending_concepts_added: number };
    // 恰保留逐字有据的正控候选；四类伪造与伪造摘录全部零入库。
    expect(body.pending_concepts_added).toBe(1);
    expect(services.store.listPendingConcepts().map((c) => c.name)).toEqual(["排练厅打印两张票"]);
    // 实际请求含获准原句与 H1 短编号；历史段是仅供对照参考的独立资料段（无行号前缀）。
    const request = model.discoveryRequests.at(-1) ?? "";
    expect(request).toContain(RETEST_QUOTE);
    expect(request).toContain("H1 排练厅打印两张票的问题");
    expect(request).toContain("仅供对照参照");
    expect(request).toContain(CURRENT);
  });

  it("后台路径：批量作业同一补料装配与确定性核验；撤权后新作业请求补料为空", async () => {
    const { app, services, cookie, model, inspectionId } = await seedSameProjectVault();
    // 后台作业同批：伪造合法 JSON（摘录合法但摘要只存在于历史段）必须被同一确定性核验拦截。
    model.setDiscoveryContent(
      JSON.stringify({
        concepts: [
          {
            name: "排练厅打印两张票",
            key_points: ["排练厅打印两张票"],
            properties: {},
            evidence: [{ locator: "L4", excerpt: "排练厅打印两张票" }],
            summary: "关闭重发后试了十次，每次一张",
          },
          {
            // 返修三：颠倒+标点拼接变体（每段逐字）同样被连续同序核验拦截（两入口同一核验）。
            name: "排练厅打印两张票",
            key_points: ["排练厅打印两张票"],
            properties: {},
            evidence: [{ locator: "L4", excerpt: "排练厅打印两张票" }],
            summary: "关闭重发后的结果，排练厅打印两张票",
          },
        ],
        relations: [],
        clusters: [],
      }),
    );
    const startRes = await app.request("/api/ai/discovery/jobs", {
      method: "POST",
      headers: { "content-type": "application/json", cookie },
      body: JSON.stringify({ scope: "document", document_id: inspectionId, force: true }),
    });
    expect([200, 202]).toContain(startRes.status);
    const started = (await startRes.json()) as { job: { job_id: string } };
    await until(() => {
      const job = services.discoveryJobRunner.getJob(started.job.job_id);
      return job != null && job.status !== "running";
    });
    const withSupplement = model.discoveryRequests.at(-1) ?? "";
    expect(withSupplement).toContain(RETEST_QUOTE);
    expect(withSupplement).toContain("H1 排练厅打印两张票的问题");
    // 历史段摘要零入库（两入口同一确定性核验）。
    expect(services.store.listPendingConcepts()).toHaveLength(0);

    // 撤销持续许可：新作业（同输入重跑）请求不含任何历史补料。
    const disableRes = await app.request("/api/settings/evidence-organize/disable", {
      method: "POST",
      headers: { "content-type": "application/json", cookie },
      body: "{}",
    });
    expect(disableRes.status).toBe(200);
    const rerunRes = await app.request("/api/ai/discovery/jobs", {
      method: "POST",
      headers: { "content-type": "application/json", cookie },
      body: JSON.stringify({ scope: "document", document_id: inspectionId, force: true }),
    });
    expect([200, 202]).toContain(rerunRes.status);
    const rerun = (await rerunRes.json()) as { job: { job_id: string } };
    await until(() => {
      const job = services.discoveryJobRunner.getJob(rerun.job.job_id);
      return job != null && job.status !== "running";
    });
    const afterRevoke = model.discoveryRequests.at(-1) ?? "";
    expect(afterRevoke).not.toContain(RETEST_QUOTE);
    expect(afterRevoke).not.toContain("仅供对照参照");
    // 撤权后无补料：同正文按既有语义可正常产出候选（既有无历史块兼容性保持）。
    expect(services.store.listPendingConcepts()).toHaveLength(1);
  });

  it("带补料的块旁路派生缓存读写；无补料块命中缓存零调用", async () => {
    const seeded = await seedSameProjectVault();
    const { services, inspectionId } = seeded;
    const piiGuard = services.ai.piiGuard;
    const docRuntime = services.store.getDocumentById(inspectionId);
    expect(docRuntime?.content_markdown).toBeDefined();
    if (!docRuntime?.content_markdown) return;
    const supplementRef = {
      evidenceId: "ev-1",
      shortId: "H1",
      startLine: 1,
      endLine: 1,
      referenceBlock: "H1 历史原句样例",
    };
    const withHistory = planDocumentChunks(docRuntime, "http://127.0.0.1:9/v1", piiGuard, {
      resolveForChunk: () => "",
      resolveHistory: () => supplementRef,
    });
    const withoutHistory = planDocumentChunks(docRuntime, "http://127.0.0.1:9/v1", piiGuard, {
      resolveForChunk: () => "",
    });
    expect(withHistory.skipped).toBe(false);
    expect(withoutHistory.skipped).toBe(false);
    if (withHistory.skipped || withoutHistory.skipped) return;
    expect(withHistory.plan?.units[0]?.historySupplement).toBeDefined();
    expect(withoutHistory.plan?.units[0]?.historySupplement).toBeUndefined();

    let calls = 0;
    const llm = {
      callLlm: async () => {
        calls += 1;
        return {
          content: '{"concepts":[],"relations":[],"clusters":[]}',
          finish_reason: "stop",
          provider: "test",
          request_model: "sim-m",
          response_model: "sim-m",
          input_tokens: 0,
          output_tokens: 0,
          duration_ms: 0,
        } as never;
      },
      auditor: {
        appendLlmAudit: () => undefined,
        appendLlmAuditWithResult: () => undefined,
        appendPiiAudit: () => undefined,
        appendConsentAudit: () => undefined,
        setRetentionResolver: () => undefined,
      } as never,
    };
    // 逐次重核器：每次返回最新的出站块（组合根真实装配同形）；可切换失效。
    let supplementValid = true;
    const baseCtx = {
      store: services.store,
      slot: {
        base_url: "http://127.0.0.1:9/v1",
        model: "sim-m",
        task: "discovery" as const,
        api_key_var: "",
        api_key_configured: true,
        enabled: true,
      },
      apiKey: "",
      ontology: services.store.getOntology(),
      decisions: services.store.getDecisions(),
      certified: [],
      relationTypeLines: [],
      preferencePrefix: "",
      runId: "run-cache-test",
      llm,
      persistDeps: { store: services.store, piiGuard, runId: "run-cache-test" },
      chunkCache: { modelId: "mfp-cache-test", promptVer: "pvcachetest1" },
      historyRecheck: async () => (supplementValid ? supplementRef : null),
    };
    // 无补料块：两次执行 → 第二次命中缓存零调用。
    await executeDocumentPlan(withoutHistory.plan!, baseCtx);
    const second = await executeDocumentPlan(withoutHistory.plan!, baseCtx);
    expect(second.cachedChunks).toBe(1);
    expect(calls).toBe(1);
    // 带补料块：两次执行都旁路缓存 → 每次都调模型（重试及缩短输入时重核）。
    await executeDocumentPlan(withHistory.plan!, baseCtx);
    await executeDocumentPlan(withHistory.plan!, baseCtx);
    expect(calls).toBe(3);
    // 补料复核失效（撤权/策略变化）后：携带补料的块不再调用模型、零写入零缓存。
    supplementValid = false;
    const blocked = await executeDocumentPlan(withHistory.plan!, baseCtx);
    expect(blocked.failedBatches).toBe(withHistory.plan!.units.length);
    expect(calls).toBe(3);
  });
  it("授权从无到有：非 force 入口对已水位处理的文档重核（返修第 12 项 P1）", async () => {
    const { app, cookie, model, inspectionId } = await seedSameProjectVault();
    // 先撤许可跑一次发现（旧任务无补料资格，文档水位照常推进）。
    const disableRes = await app.request("/api/settings/evidence-organize/disable", {
      method: "POST",
      headers: { "content-type": "application/json", cookie },
      body: "{}",
    });
    expect(disableRes.status).toBe(200);
    const first = await app.request("/api/ai/discovery/run", {
      method: "POST",
      headers: { "content-type": "application/json", cookie },
      body: JSON.stringify({ scope: "document", document_id: inspectionId }),
    });
    expect(first.status).toBe(200);
    const firstRequests = model.discoveryRequests.length;
    expect(firstRequests).toBeGreaterThanOrEqual(1);
    expect(model.discoveryRequests.at(-1) ?? "").not.toContain("仅供对照参照");
    // 重新允许：同正文、非 force 的新任务须重核（补料资格从无到有）。
    const enableRes = await app.request("/api/settings/evidence-organize/enable", {
      method: "POST",
      headers: { "content-type": "application/json", cookie },
      body: JSON.stringify({ destination: "local_loopback", local_dir_prefixes: ["东馆/"] }),
    });
    expect(enableRes.status).toBe(200);
    const second = await app.request("/api/ai/discovery/run", {
      method: "POST",
      headers: { "content-type": "application/json", cookie },
      body: JSON.stringify({ scope: "document", document_id: inspectionId }),
    });
    expect(second.status).toBe(200);
    const last = model.discoveryRequests.at(-1) ?? "";
    expect(model.discoveryRequests.length).toBeGreaterThan(firstRequests);
    expect(last).toContain("仅供对照参照");
  });

  it("历史资格指纹：授权状态不变时非 force 新任务复用缓存零重跑（绝不每轮全库重跑）", async () => {
    const { app, cookie, model, inspectionId } = await seedSameProjectVault();
    // 撤许可跑一次（plain 水位）→ 重新允许跑一次（回流一次，携带 H1 并记录资格指纹水位）。
    await app.request("/api/settings/evidence-organize/disable", {
      method: "POST",
      headers: { "content-type": "application/json", cookie },
      body: "{}",
    });
    await app.request("/api/ai/discovery/run", {
      method: "POST",
      headers: { "content-type": "application/json", cookie },
      body: JSON.stringify({ scope: "document", document_id: inspectionId }),
    });
    await app.request("/api/settings/evidence-organize/enable", {
      method: "POST",
      headers: { "content-type": "application/json", cookie },
      body: JSON.stringify({ destination: "local_loopback", local_dir_prefixes: ["东馆/"] }),
    });
    const withHistory = await app.request("/api/ai/discovery/run", {
      method: "POST",
      headers: { "content-type": "application/json", cookie },
      body: JSON.stringify({ scope: "document", document_id: inspectionId }),
    });
    expect(withHistory.status).toBe(200);
    expect(model.discoveryRequests.at(-1) ?? "").toContain("仅供对照参照");
    const afterRerun = model.discoveryRequests.length;
    expect(afterRerun).toBeGreaterThanOrEqual(1);
    // 同一授权状态再跑：水位携带同一指纹 → 照常复用缓存，零模型调用。
    const third = await app.request("/api/ai/discovery/run", {
      method: "POST",
      headers: { "content-type": "application/json", cookie },
      body: JSON.stringify({ scope: "document", document_id: inspectionId }),
    });
    expect(third.status).toBe(200);
    expect(model.discoveryRequests.length).toBe(afterRerun);
  });

  it("整轮（跨文档跨块）仅一个 H1 映射：两篇同项目任务文档只有首个命中携带补料", async () => {
    const vault = createTempVault("dsup2-vault-");
    tmpDirs.push(vault.dir);
    fs.mkdirSync(path.join(vault.realDir, "东馆"), { recursive: true });
    fs.writeFileSync(
      path.join(vault.realDir, "东馆", "巡检甲.md"),
      "---\nproject: 东馆\n---\n排练厅打印两张票，想再查关闭重发后的结果。\n",
    );
    fs.writeFileSync(
      path.join(vault.realDir, "东馆", "巡检乙.md"),
      "---\nproject: 东馆\n---\n排练厅打印两张票，想复查关闭重发之后的效果。\n",
    );
    fs.writeFileSync(
      path.join(vault.realDir, "东馆", "复验.md"),
      "---\nproject: 东馆\n---\n排练厅打印两张票的问题，关闭重发后试了十次，每次一张。\n",
    );
    const model = await startFakeModel();
    const { app, services, cookie } = await bootstrapApp(vault.realDir);
    await configureLoopbackModel(app, cookie, model.port);
    await app.request("/api/library/scan", {
      method: "POST",
      headers: { "content-type": "application/json", cookie },
      body: "{}",
    });
    await app.request("/api/settings/evidence-organize/enable", {
      method: "POST",
      headers: { "content-type": "application/json", cookie },
      body: JSON.stringify({ destination: "local_loopback", local_dir_prefixes: ["东馆/"] }),
    });
    await app.request("/api/settings/evidence-organize/run-once", {
      method: "POST",
      headers: { "content-type": "application/json", cookie },
      body: JSON.stringify({ destination: "local_loopback", local_dir_prefixes: ["东馆/"] }),
    });
    await until(() => services.evidenceOrganizeRunner.pendingCount() === 0);
    await until(() => services.store.getLatestAiRun()?.status !== "running");
    // 整轮非 force 库内增量：两篇任务文档各自可解析补料，但整轮只允许一个短编号映射。
    const runRes = await app.request("/api/ai/discovery/run", {
      method: "POST",
      headers: { "content-type": "application/json", cookie },
      body: JSON.stringify({ scope: "incremental_authorized", force: true }),
    });
    expect(runRes.status).toBe(200);
    const taskRequests = model.discoveryRequests.filter(
      (request) => !request.startsWith("<<<") || request.includes("排练厅"),
    );
    expect(taskRequests.length).toBeGreaterThanOrEqual(2);
    const withNumber = taskRequests.filter((request) => request.includes("仅供对照参照"));
    expect(withNumber.length).toBe(1);
  });
});
