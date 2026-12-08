import fs from "node:fs";
import path from "node:path";
import { CheesesError, DISCOVERY_PROMPT_VER_LENGTH } from "@cheeses/shared";
import { afterEach, describe, expect, it } from "vitest";
import { createTempVault } from "../../../../../vitest.setup.js";
import { createApp } from "../../../src/app.js";
import { SqliteFtsReadModelStore } from "../../../src/core/sqlite-store.js";
import type { DiscoveryLlmCaller } from "../../../src/domains/ai/discovery-llm-call.js";
import { DiscoveryJobRunner, computeDiscoveryPromptVer } from "../../../src/domains/ai/index.js";

const openClosers: Array<() => void> = [];

afterEach(() => {
  while (openClosers.length > 0) openClosers.pop()?.();
});

function writeDoc(vaultDir: string, relPath: string, content: string): void {
  const abs = path.join(vaultDir, relPath);
  fs.mkdirSync(path.dirname(abs), { recursive: true });
  fs.writeFileSync(abs, content, "utf8");
}

function makeOkLlmResponse(conceptName: string, excerpt: string, locator = "L3") {
  return {
    content: JSON.stringify({
      concepts: [
        {
          name: conceptName,
          key_points: [`${conceptName}要点`],
          properties: {},
          evidence: [{ locator, excerpt }],
          summary: `${conceptName}测试简介。`,
        },
      ],
      clusters: [],
      relations: [],
    }),
    provider: "local",
    request_model: "qwen2.5:14b",
    response_model: "qwen2.5:14b",
    input_tokens: 100,
    output_tokens: 60,
    finish_reason: "stop",
    latency_ms: 12,
  };
}

async function setupVaultWithLocalModel(docs: Record<string, string>) {
  const vault = createTempVault("cheeses-m22-jobs-");
  for (const [rel, body] of Object.entries(docs)) {
    writeDoc(vault.realDir, rel, body);
  }
  const { app, services } = createApp({ libraryRealDir: vault.realDir, watcherEnabled: false });
  await services.system.initializeOnBoot();
  // 配置本机回环发现模型（免云端白名单，全部非排除文档入批量范围）
  services.ai.updateAiModels({
    default_model: {
      base_url: "http://127.0.0.1:11434/v1",
      model: "qwen2.5:14b",
      api_key: "local-test-key",
    },
  });
  openClosers.push(() => {
    if (services.store instanceof SqliteFtsReadModelStore) {
      services.store.close();
    }
    vault.cleanup();
  });
  return { vault, app, services };
}

describe("v3.0 M22 异步批量发现作业与块级派生缓存（VAL-16 / AC-R9-11~13 / EC-21~22）", () => {
  it("enforces single-flight 409+job_id, concurrency <= 2, committed-only progress, and terminal ai_runs write-back", async () => {
    const { services } = await setupVaultWithLocalModel({
      "notes/a.md": "# 文档 A\n\n命令队列保障单写串行。\n",
      "notes/b.md": "# 文档 B\n\n块级缓存跳过未改动正文。\n",
      "notes/c.md": "# 文档 C\n\n三路召回融合排序结果。\n",
    });

    let activeCalls = 0;
    let maxConcurrentCalls = 0;
    let releaseFirst!: () => void;
    const firstGate = new Promise<void>((resolve) => {
      releaseFirst = resolve;
    });
    let callIdx = 0;

    const fakeLlm: DiscoveryLlmCaller = async (args) => {
      callIdx += 1;
      activeCalls += 1;
      maxConcurrentCalls = Math.max(maxConcurrentCalls, activeCalls);
      try {
        if (callIdx === 1) {
          await firstGate;
        }
        const userMsg = args.messages.find((m) => m.role === "user")?.content ?? "";
        if (userMsg.includes("命令队列")) {
          return makeOkLlmResponse("命令队列", "命令队列保障单写串行。");
        }
        if (userMsg.includes("块级缓存")) {
          return makeOkLlmResponse("块级缓存", "块级缓存跳过未改动正文。");
        }
        return makeOkLlmResponse("三路召回", "三路召回融合排序结果。");
      } finally {
        activeCalls -= 1;
      }
    };

    const runner = new DiscoveryJobRunner({
      store: services.store,
      piiGuard: services.ai.piiGuard,
      security: services.localSecurity,
      callLlm: fakeLlm,
      retryDelayMs: 0,
    });

    const started = runner.startJob({ scope: "incremental_authorized" });
    expect(started.status).toBe("running");
    expect(started.total_docs).toBe(3);
    expect(started.committed_docs).toBe(0);

    // 单飞硬锁：运行中重入必返 409 DISCOVERY_JOB_ACTIVE 并附当前 job_id（EC-21）
    let conflictErr: unknown = null;
    try {
      runner.startJob({ scope: "incremental_authorized" });
    } catch (err) {
      conflictErr = err;
    }
    expect(conflictErr).toBeInstanceOf(CheesesError);
    const ce = conflictErr as CheesesError;
    expect(ce.status).toBe(409);
    expect(ce.code).toBe("DISCOVERY_JOB_ACTIVE");
    expect(ce.details?.[0]?.job_id).toBe(started.job_id);

    releaseFirst();
    const done = await runner.waitForJob(started.job_id);
    expect(done?.status).toBe("completed");
    expect(done?.committed_docs).toBe(3);
    expect(done?.failed_docs).toBe(0);
    expect(done?.run_id).toBeTruthy();
    expect(maxConcurrentCalls).toBeLessThanOrEqual(2);

    // 终态回写 ai_runs 历史审计并关联 job_id
    const latestRun = services.store.getLatestAiRun();
    expect(latestRun?.run_id).toBe(done?.run_id);
    expect(latestRun?.job_id).toBe(started.job_id);
    expect(latestRun?.status).toBe("completed");
  });

  it("reuses discovery_chunk_cache on re-run (0 LLM calls) and auto-invalidates on 12-char prompt_ver change", async () => {
    const { services } = await setupVaultWithLocalModel({
      "notes/cache.md": "# 缓存测试\n\n块级派生缓存避免重复调用。\n",
    });

    let llmCalls = 0;
    const fakeLlm: DiscoveryLlmCaller = async () => {
      llmCalls += 1;
      return makeOkLlmResponse("块级派生缓存", "块级派生缓存避免重复调用。");
    };

    const runner = new DiscoveryJobRunner({
      store: services.store,
      piiGuard: services.ai.piiGuard,
      security: services.localSecurity,
      callLlm: fakeLlm,
      retryDelayMs: 0,
    });

    const doc = services.store.getDocumentByRelPath("notes/cache.md")!;
    const job1 = runner.startJob({ scope: "document", document_id: doc.document.id });
    const done1 = await runner.waitForJob(job1.job_id);
    expect(done1?.status).toBe("completed");
    expect(llmCalls).toBe(1);

    // 二次重跑同一未改动文档（非 force）：命中块级缓存，LLM 调用数严格为 0（AC-R9-12）
    const job2 = runner.startJob({ scope: "document", document_id: doc.document.id });
    const done2 = await runner.waitForJob(job2.job_id);
    expect(done2?.status).toBe("completed");
    expect(done2?.cached_chunks).toBe(1);
    expect(llmCalls).toBe(1);

    // 验证 prompt_ver 为 12 位 SHA-256 且指令变更后自动失效
    const pv1 = computeDiscoveryPromptVer({ preferencePrefix: "", relationTypeLines: ["BROADER"] });
    const pv2 = computeDiscoveryPromptVer({
      preferencePrefix: "只提取核心术语",
      relationTypeLines: ["BROADER"],
    });
    expect(pv1).toHaveLength(DISCOVERY_PROMPT_VER_LENGTH);
    expect(pv2).toHaveLength(DISCOVERY_PROMPT_VER_LENGTH);
    expect(pv1).not.toBe(pv2);

    // 改写 discovery_prompt_prefix 后再跑：旧缓存自动失效，重新调用 LLM
    const ont = services.store.getOntology();
    services.store.setOntology({
      ...ont,
      ai_preferences: {
        enable_synonym_clustering: true,
        enable_relation_candidates: true,
        discovery_prompt_prefix: "只提取核心术语",
        wiki_prompt_prefix: "",
      },
    });
    const job3 = runner.startJob({ scope: "document", document_id: doc.document.id });
    const done3 = await runner.waitForJob(job3.job_id);
    expect(done3?.status).toBe("completed");
    expect(done3?.cached_chunks).toBe(0);
    expect(llmCalls).toBe(2);
  });

  it("auto-retries transient doc failures (<=2), projects unresolved doc error to tree/detail, and clears error after single-doc retry", async () => {
    const { services } = await setupVaultWithLocalModel({
      "notes/flaky.md": "# 偶发超时\n\n退避重试自动恢复。\n",
      "notes/broken.md": "# 持续失败\n\n超时文档挂红点提示。\n",
    });

    let flakyAttempts = 0;
    let brokenShouldFail = true;
    const fakeLlm: DiscoveryLlmCaller = async (args) => {
      const userMsg = args.messages.find((m) => m.role === "user")?.content ?? "";
      if (userMsg.includes("退避重试")) {
        flakyAttempts += 1;
        if (flakyAttempts <= 2) {
          throw new CheesesError(504, "AI_ENDPOINT_TIMEOUT", "模型请求超时");
        }
        return makeOkLlmResponse("退避重试", "退避重试自动恢复。");
      }
      if (brokenShouldFail) {
        throw new CheesesError(504, "AI_ENDPOINT_TIMEOUT", "模型请求超时");
      }
      return makeOkLlmResponse("超时文档", "超时文档挂红点提示。");
    };

    const runner = new DiscoveryJobRunner({
      store: services.store,
      piiGuard: services.ai.piiGuard,
      security: services.localSecurity,
      callLlm: fakeLlm,
      retryDelayMs: 0,
    });

    const job = runner.startJob({ scope: "incremental_authorized" });
    const done = await runner.waitForJob(job.job_id);
    // flaky 自动重试 2 次后成功；broken 重试耗尽记入 doc_errors
    expect(flakyAttempts).toBe(3);
    expect(done?.status).toBe("failed");
    expect(done?.committed_docs).toBe(1);
    expect(done?.failed_docs).toBe(1);
    expect(done?.doc_errors[0]?.relative_path).toBe("notes/broken.md");

    // 失败投影到数据源文档树与文档详情（方案 1B）
    const tree = services.documents.documentsTree();
    const brokenItem = tree.items.find((d) => d.relative_path === "notes/broken.md");
    expect(brokenItem?.discovery_error).toBe("模型请求超时");
    const brokenDetail = services.documents.getDocumentDetail(brokenItem!.id);
    expect(brokenDetail.discovery_error).toBe("模型请求超时");

    // 单篇原地重试成功后，文件红点与详情页告警自动清退
    brokenShouldFail = false;
    const retryJob = runner.startJob({ scope: "document", document_id: brokenItem!.id });
    const retryDone = await runner.waitForJob(retryJob.job_id);
    expect(retryDone?.status).toBe("completed");

    const treeAfter = services.documents.documentsTree();
    expect(
      treeAfter.items.find((d) => d.relative_path === "notes/broken.md")?.discovery_error,
    ).toBeUndefined();
    expect(services.documents.getDocumentDetail(brokenItem!.id).discovery_error).toBeUndefined();
  });

  it("marks legacy running job interrupted on boot without auto-resuming (AC-R9-13 / EC-22)", async () => {
    const { vault, services } = await setupVaultWithLocalModel({
      "notes/restart.md": "# 重启测试\n\n遗留任务不偷跑。\n",
    });
    const now = new Date().toISOString();
    services.store.discoveryJobs?.insertJob({
      job_id: "job_legacy_running",
      run_id: null,
      scope: "incremental_authorized",
      document_id: null,
      status: "running",
      phase: "extracting",
      total_docs: 3,
      committed_docs: 1,
      failed_docs: 0,
      cached_chunks: 1,
      total_chunks: 3,
      pending_concepts_added: 0,
      clusters_added: 0,
      pending_relations_added: 0,
      pii_redacted_count: 0,
      pii_skipped_count: 0,
      filtered_hallucination_count: 0,
      incomplete_batches: 0,
      doc_errors: [],
      error_message: null,
      started_at: now,
      updated_at: now,
      finished_at: null,
    });
    if (services.store instanceof SqliteFtsReadModelStore) {
      services.store.close();
    }

    // 模拟重启：重新 createApp + initializeOnBoot
    const rebooted = createApp({ libraryRealDir: vault.realDir, watcherEnabled: false });
    openClosers.push(() => {
      if (rebooted.services.store instanceof SqliteFtsReadModelStore) {
        rebooted.services.store.close();
      }
    });
    await rebooted.services.system.initializeOnBoot();

    const afterBoot = rebooted.services.discoveryJobRunner.getJob("job_legacy_running");
    expect(afterBoot?.status).toBe("interrupted");
    expect(rebooted.services.store.discoveryJobs?.getActiveJob()).toBeNull();
  });

  it("已有双链空草稿待确认概念经 AI 发现后自动回填简介与要点且重扫不丢失", async () => {
    const { services } = await setupVaultWithLocalModel({
      "notes/未命名.md": "# 未命名\n\n介绍 [[流式计算]] 与 [[背压控制]] 的协作机制。\n",
    });

    // 扫盘已先产出 wikilink 空草稿（无简介、无要点）
    const before = services.store.getPendingConcept("流式计算");
    expect(before?.origin).toBe("wikilink");
    expect(before?.draft_summary ?? "").toBe("");

    const callLlm: DiscoveryLlmCaller = async () => ({
      content: JSON.stringify({
        concepts: [
          {
            name: "流式计算",
            key_points: ["低延迟逐条处理无界事件流"],
            properties: { 延迟级别: "毫秒级" },
            evidence: [
              { locator: "L3", excerpt: "介绍 [[流式计算]] 与 [[背压控制]] 的协作机制。" },
            ],
            summary: "对持续到达的数据流进行实时增量计算的范式。",
          },
          {
            name: "背压控制",
            key_points: ["下游消费变慢时向上游反馈降速"],
            properties: {},
            evidence: [
              { locator: "L3", excerpt: "介绍 [[流式计算]] 与 [[背压控制]] 的协作机制。" },
            ],
            summary: "防止生产者速率超过消费者能力导致内存溢出的流控机制。",
          },
        ],
        clusters: [],
        relations: [],
      }),
      provider: "local",
      request_model: "qwen2.5:14b",
      response_model: "qwen2.5:14b",
      input_tokens: 100,
      output_tokens: 80,
      finish_reason: "stop",
      latency_ms: 15,
    });
    const runner = new DiscoveryJobRunner({
      store: services.store,
      piiGuard: services.ai.piiGuard,
      security: services.localSecurity,
      callLlm,
      retryDelayMs: 0,
    });

    const started = runner.startJob({ scope: "incremental_authorized" });
    const done = await runner.waitForJob(started.job_id);
    expect(done?.status).toBe("completed");

    const enriched = services.ontology.getPendingConceptDetail("流式计算");
    expect(enriched.draft_summary).toBe("对持续到达的数据流进行实时增量计算的范式。");
    expect(enriched.draft_key_points).toEqual(["低延迟逐条处理无界事件流"]);
    expect(enriched.draft_properties).toEqual({ 延迟级别: "毫秒级" });
    expect(enriched.ready_to_confirm).toBe(true);

    // 再次扫盘不得清空已回填的 AI 草稿
    await services.documents.scanLibrary();
    const afterRescan = services.ontology.getPendingConceptDetail("流式计算");
    expect(afterRescan.draft_summary).toBe("对持续到达的数据流进行实时增量计算的范式。");
    expect(afterRescan.draft_key_points).toEqual(["低延迟逐条处理无界事件流"]);
  });
});
