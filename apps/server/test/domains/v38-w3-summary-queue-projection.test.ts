import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { CheesesError, LOCAL_OWNER_AUTH_CONTEXT, type UserAuthContext } from "@cheeses/shared";
import { afterEach, describe, expect, it } from "vitest";
import { closeSqliteHandlesInDir, createTempVault } from "../../../../vitest.setup.js";
import { createApp } from "../../src/app.js";
import { rmSyncWithRetry } from "../../src/core/fs-retry.js";
import type { SqliteFtsReadModelStore } from "../../src/core/sqlite-store.js";
import { VectorsSummaryOps } from "../../src/core/vectors-summary-ops.js";
import {
  type SummaryChatCompletionFn,
  SummaryProjectionService,
  SummaryQueueService,
} from "../../src/domains/summary/index.js";

const cleanups: Array<{ dir: string; close: () => void }> = [];

const CONTRIBUTOR_BOB: UserAuthContext = {
  kind: "user",
  account_id: "acc-bob",
  user_id: "user-bob",
  system_role: "contributor",
  steward_domain_ids: [],
};

type MockLlmResult = Awaited<ReturnType<SummaryChatCompletionFn>>;

function mockLlmResult(content: string): MockLlmResult {
  return {
    content,
    provider: "127.0.0.1",
    request_model: "mock-model",
    response_model: "mock-model",
    input_tokens: 10,
    output_tokens: 10,
    finish_reason: "stop",
    latency_ms: 1,
  };
}

function createDeferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function createSummaryHarness(chatCompletion?: SummaryChatCompletionFn) {
  const vault = createTempVault("cheeses-w3-summary-");
  fs.mkdirSync(path.join(vault.realDir, "notes"), { recursive: true });

  const { services } = createApp({
    libraryRealDir: vault.realDir,
    watcherEnabled: false,
  });

  // Dispose the default boot queue so scan callbacks do not race with the mock-injected queue
  services.summaryQueue.dispose();

  const summaryOps = new VectorsSummaryOps(services.vectors);
  const queueService = new SummaryQueueService({
    summaryOps,
    store: services.store,
    localSecurity: services.localSecurity,
    consentService: services.summaryConsent,
    piiGuard: services.ai.piiGuard,
    libraryRealDir: vault.realDir,
    chatCompletion,
  });
  const projectionService = new SummaryProjectionService({
    summaryOps,
    store: services.store,
    localSecurity: services.localSecurity,
    consentService: services.summaryConsent,
    queueService,
    evidencePack: services.evidencePack,
    libraryRealDir: vault.realDir,
  });

  cleanups.push({
    dir: vault.realDir,
    close: () => {
      queueService.dispose();
      services.summaryQueue.dispose();
      services.embeddingQueue.dispose();
      services.vectors.close();
      (services.store as SqliteFtsReadModelStore).close();
      services.collab.close();
    },
  });

  return {
    vaultDir: vault.realDir,
    services,
    summaryOps,
    consentService: services.summaryConsent,
    queueService,
    projectionService,
  };
}

function configureLocalSummaryModel(
  services: ReturnType<typeof createApp>["services"],
  consentService: ReturnType<typeof createApp>["services"]["summaryConsent"],
) {
  services.ai.updateAiModels({
    overrides: {
      summary: {
        base_url: "http://127.0.0.1:11434/v1",
        model: "qwen2.5:7b",
        api_key: "",
      },
    },
  });
  consentService.enable(LOCAL_OWNER_AUTH_CONTEXT, {});
}

afterEach(() => {
  for (const item of cleanups.splice(0).reverse()) {
    try {
      item.close();
    } catch {
      // ignore
    }
    closeSqliteHandlesInDir(item.dir);
    rmSyncWithRetry(item.dir, { recursive: true, force: true });
  }
});

describe("v3.8 W3 summary boot, queue, and projection", () => {
  it("wires summary services on boot, projects not_generated/no_match, and invalidates consent on cloud scope change", async () => {
    const vault = createTempVault("cheeses-w3-summary-");
    const notePath = path.join(vault.realDir, "notes/alpha.md");
    fs.mkdirSync(path.dirname(notePath), { recursive: true });
    fs.writeFileSync(notePath, "# alpha\n\nbody content for summary.\n", "utf8");

    const { services } = createApp({
      libraryRealDir: vault.realDir,
      watcherEnabled: false,
    });
    cleanups.push({
      dir: vault.realDir,
      close: () => {
        services.summaryQueue.dispose();
        services.embeddingQueue.dispose();
        services.vectors.close();
        (services.store as SqliteFtsReadModelStore).close();
        services.collab.close();
      },
    });

    await services.system.initializeOnBoot();
    await services.documents.runSyncedScan("manual_calibrate");

    const passages = [...(services.store.passages?.iterateAll() ?? [])];
    expect(passages.length).toBeGreaterThan(0);
    const passageId = passages[0]!.passage_id;

    const missing = services.summaryProjection.getPassageSummary(
      "non-existent-passage",
      LOCAL_OWNER_AUTH_CONTEXT,
    );
    expect(missing.status).toBe("no_match");

    const ungenerated = services.summaryProjection.getPassageSummary(
      passageId,
      LOCAL_OWNER_AUTH_CONTEXT,
      "l2",
    );
    expect(ungenerated.status).toBe("unauthorized");
    expect(ungenerated.l2_excerpt).toContain("body content for summary.");

    services.ai.updateAiModels({
      default_model: {
        base_url: "https://api.example.com/v1",
        model: "summary-test-model",
        api_key: "sk-test",
      },
    });
    await services.accessPolicy.updateAccessPolicy(
      { ai_processing: { allowed_dir_prefixes: ["notes"] } },
      LOCAL_OWNER_AUTH_CONTEXT,
    );

    const enabled = services.summaryConsent.enable(LOCAL_OWNER_AUTH_CONTEXT, {});
    expect(enabled.enabled).toBe(true);
    expect(enabled.destination).toBe("cloud_api");

    await services.accessPolicy.updateAccessPolicy(
      { ai_processing: { allowed_dir_prefixes: ["notes", "extra"] } },
      LOCAL_OWNER_AUTH_CONTEXT,
    );
    expect(services.summaryConsent.getView().enabled).toBe(false);
  });

  it("enforces five-state honesty (no_match, unauthorized, not_generated, generating, ready, failed)", async () => {
    const deferred = createDeferred<MockLlmResult>();
    let mode: "deferred" | "malformed" | "error" = "deferred";
    const mockChat: SummaryChatCompletionFn = async () => {
      if (mode === "malformed") {
        return mockLlmResult("not valid json");
      }
      if (mode === "error") {
        throw new CheesesError(502, "AI_ENDPOINT_ERROR", "upstream failed");
      }
      return deferred.promise;
    };

    const { vaultDir, services, consentService, queueService, projectionService } =
      createSummaryHarness(mockChat);
    fs.writeFileSync(
      path.join(vaultDir, "notes/arch.md"),
      "# 架构设计\n\n熔断器在下游超时率超过阈值时自动打开并防止级联雪崩。\n",
      "utf8",
    );

    await services.system.initializeOnBoot();
    await services.documents.runSyncedScan("manual_calibrate");
    configureLocalSummaryModel(services, consentService);

    const passages = [...services.store.passages!.iterateAll()];
    expect(passages.length).toBeGreaterThanOrEqual(1);
    const target = passages[0]!;

    // 1. Missing passage -> no_match
    const missing = projectionService.getPassageSummary(
      "non-existent-passage-id",
      LOCAL_OWNER_AUTH_CONTEXT,
      "l2",
    );
    expect(missing.status).toBe("no_match");
    expect(missing.document_id).toBeNull();
    expect(missing.l0).toBeNull();
    expect(missing.l1_facts).toEqual([]);
    expect(missing.l2_excerpt).toBeNull();
    expect(missing.citations).toEqual([]);

    // 2. Unauthorized reader (contributor reading another author's doc) -> no_match (Option 1), zero leak
    const unauthorized = projectionService.getPassageSummary(
      target.passage_id,
      CONTRIBUTOR_BOB,
      "l2",
    );
    expect(unauthorized.status).toBe("no_match");
    expect(unauthorized.document_id).toBeNull();
    expect(unauthorized.relative_path).toBeNull();
    expect(unauthorized.l0).toBeNull();
    expect(unauthorized.l1_facts).toEqual([]);
    expect(unauthorized.l2_excerpt).toBeNull();
    expect(unauthorized.citations).toEqual([]);

    // 3. Valid passage before generation -> not_generated
    const beforeGen = projectionService.getPassageSummary(
      target.passage_id,
      LOCAL_OWNER_AUTH_CONTEXT,
    );
    expect(beforeGen.status).toBe("not_generated");
    expect(beforeGen.l0).toBeNull();
    expect(beforeGen.l1_facts).toEqual([]);
    expect(beforeGen.citations).toHaveLength(1);
    expect(beforeGen.citations[0]!.start_line).toBe(target.start_line);
    expect(beforeGen.citations[0]!.end_line).toBe(target.end_line);
    expect(beforeGen.citations[0]!.passage_hash).toBe(target.passage_hash);

    // 4. In-flight generation -> generating
    const runRes = queueService.triggerRun({ documentIds: [target.document_id] });
    expect(runRes.accepted).toBe(true);
    expect(runRes.state).toBe("running");

    const duringGen = projectionService.getPassageSummary(
      target.passage_id,
      LOCAL_OWNER_AUTH_CONTEXT,
    );
    expect(duringGen.status).toBe("generating");
    expect(duringGen.l0).toBeNull();

    // 5. Valid JSON -> ready with l0, l1_facts, verified citations, and l2_excerpt
    deferred.resolve(
      mockLlmResult(
        JSON.stringify({
          l0: "熔断器在下游超时超阈值时自动打开以防级联雪崩。",
          l1_facts: ["下游超时率超过阈值时触发熔断", "熔断机制用于防止级联雪崩"],
        }),
      ),
    );
    await queueService.waitForIdle();

    const ready = projectionService.getPassageSummary(
      target.passage_id,
      LOCAL_OWNER_AUTH_CONTEXT,
      "l2",
    );
    expect(ready.status).toBe("ready");
    expect(ready.l0).toBe("熔断器在下游超时超阈值时自动打开以防级联雪崩。");
    expect(ready.l1_facts).toEqual(["下游超时率超过阈值时触发熔断", "熔断机制用于防止级联雪崩"]);
    expect(ready.l2_excerpt).toContain("熔断器在下游超时率超过阈值时自动打开");
    expect(ready.citations).toEqual([
      {
        document_id: target.document_id,
        relative_path: "notes/arch.md",
        start_line: target.start_line,
        end_line: target.end_line,
        passage_hash: target.passage_hash,
      },
    ]);
    expect(ready.retryable).toBe(false);
    expect(ready.error_message).toBeNull();

    // 6a. Malformed LLM output -> failed with explicit error_message & retryable: true
    mode = "malformed";
    fs.writeFileSync(
      path.join(vaultDir, "notes/bad-json.md"),
      "# 异常输出\n\n这段落用于测试非法响应。\n",
      "utf8",
    );
    await services.documents.runSyncedScan("manual_calibrate");
    const badPassage = [...services.store.passages!.iterateAll()].find((p) =>
      services.store.getDocumentById(p.document_id)?.document.relative_path.endsWith("bad-json.md"),
    )!;
    queueService.triggerRun({ documentIds: [badPassage.document_id] });
    await queueService.waitForIdle();

    const failedMalformed = projectionService.getPassageSummary(
      badPassage.passage_id,
      LOCAL_OWNER_AUTH_CONTEXT,
    );
    expect(failedMalformed.status).toBe("failed");
    expect(failedMalformed.error_message).toContain("invalid_summary_output");
    expect(failedMalformed.retryable).toBe(true);
    expect(failedMalformed.l0).toBeNull();

    // 6b. LLM error -> failed with explicit error_message & retryable: true
    mode = "error";
    fs.writeFileSync(
      path.join(vaultDir, "notes/err.md"),
      "# 上游报错\n\n这段落用于测试上游模型报错。\n",
      "utf8",
    );
    await services.documents.runSyncedScan("manual_calibrate");
    const errPassage = [...services.store.passages!.iterateAll()].find((p) =>
      services.store.getDocumentById(p.document_id)?.document.relative_path.endsWith("err.md"),
    )!;
    queueService.triggerRun({ documentIds: [errPassage.document_id] });
    await queueService.waitForIdle();

    const failedErr = projectionService.getPassageSummary(
      errPassage.passage_id,
      LOCAL_OWNER_AUTH_CONTEXT,
    );
    expect(failedErr.status).toBe("failed");
    expect(failedErr.error_message).toBe("AI_ENDPOINT_ERROR (502)");
    expect(failedErr.retryable).toBe(true);
  });

  it("instantly invalidates summaries on edit, delete, ignore_paths exclude, and consent revoke", async () => {
    const mockChat: SummaryChatCompletionFn = async () =>
      mockLlmResult(JSON.stringify({ l0: "测试摘要", l1_facts: ["事实条目"] }));

    const { vaultDir, services, summaryOps, consentService, queueService, projectionService } =
      createSummaryHarness(mockChat);
    fs.mkdirSync(path.join(vaultDir, "notes/secret"), { recursive: true });
    const editPath = path.join(vaultDir, "notes/edit-me.md");
    const delPath = path.join(vaultDir, "notes/delete-me.md");
    const secretPath = path.join(vaultDir, "notes/secret/hidden.md");

    fs.writeFileSync(editPath, "# 编辑测试\n\n原始内容第一版。\n", "utf8");
    fs.writeFileSync(delPath, "# 删除测试\n\n即将被删除的段落。\n", "utf8");
    fs.writeFileSync(secretPath, "# 机密测试\n\n即将被目录黑名单排除的段落。\n", "utf8");

    await services.system.initializeOnBoot();
    await services.documents.runSyncedScan("manual_calibrate");
    configureLocalSummaryModel(services, consentService);

    queueService.triggerRun();
    await queueService.waitForIdle();

    const findPassage = (suffix: string) =>
      [...services.store.passages!.iterateAll()].find((p) =>
        services.store.getDocumentById(p.document_id)?.document.relative_path.endsWith(suffix),
      )!;

    const editPassage = findPassage("edit-me.md");
    const delPassage = findPassage("delete-me.md");
    const secretPassage = findPassage("secret/hidden.md");

    expect(
      projectionService.getPassageSummary(editPassage.passage_id, LOCAL_OWNER_AUTH_CONTEXT).status,
    ).toBe("ready");
    expect(
      projectionService.getPassageSummary(delPassage.passage_id, LOCAL_OWNER_AUTH_CONTEXT).status,
    ).toBe("ready");
    expect(
      projectionService.getPassageSummary(secretPassage.passage_id, LOCAL_OWNER_AUTH_CONTEXT)
        .status,
    ).toBe("ready");

    // 1. Edit file on disk -> immediate invalidation (never serves stale summary)
    fs.writeFileSync(editPath, "# 编辑测试\n\n已修改为全新内容第二版。\n", "utf8");
    const afterEditBeforeScan = projectionService.getPassageSummary(
      editPassage.passage_id,
      LOCAL_OWNER_AUTH_CONTEXT,
    );
    expect(afterEditBeforeScan.status).toBe("no_match");
    expect(afterEditBeforeScan.l0).toBeNull();
    expect(summaryOps.getLatestSummaryForPassage(editPassage.passage_id)).toBeNull();

    await services.documents.runSyncedScan("manual_calibrate");
    const rescannedEditPassage = findPassage("edit-me.md");
    expect(
      projectionService.getPassageSummary(rescannedEditPassage.passage_id, LOCAL_OWNER_AUTH_CONTEXT)
        .status,
    ).toBe("not_generated");

    // 2. Delete file on disk -> immediate no_match & stale cache deleted
    fs.unlinkSync(delPath);
    const afterDelete = projectionService.getPassageSummary(
      delPassage.passage_id,
      LOCAL_OWNER_AUTH_CONTEXT,
    );
    expect(afterDelete.status).toBe("no_match");
    expect(afterDelete.l0).toBeNull();
    expect(summaryOps.getLatestSummaryForPassage(delPassage.passage_id)).toBeNull();

    // 3. Exclude directory via ignore_paths -> immediate no_match (Option 1) & cache deleted
    await services.ontology.addIgnorePath({
      source_root: "default",
      path_prefix: "notes/secret/",
    });
    const afterExclude = projectionService.getPassageSummary(
      secretPassage.passage_id,
      LOCAL_OWNER_AUTH_CONTEXT,
    );
    expect(afterExclude.status).toBe("no_match");
    expect(afterExclude.l0).toBeNull();
    expect(summaryOps.getLatestSummaryForPassage(secretPassage.passage_id)).toBeNull();

    // 4. Revoke consent -> cached summary cleared and status becomes unauthorized (Option 1)
    fs.writeFileSync(path.join(vaultDir, "notes/revoke.md"), "# 撤回测试\n\n正常段落。\n", "utf8");
    await services.documents.runSyncedScan("manual_calibrate");
    const revokePassage = findPassage("revoke.md");
    queueService.triggerRun({ documentIds: [revokePassage.document_id] });
    await queueService.waitForIdle();
    expect(
      projectionService.getPassageSummary(revokePassage.passage_id, LOCAL_OWNER_AUTH_CONTEXT)
        .status,
    ).toBe("ready");

    consentService.disable();
    const afterRevoke = projectionService.getPassageSummary(
      revokePassage.passage_id,
      LOCAL_OWNER_AUTH_CONTEXT,
    );
    expect(afterRevoke.status).toBe("unauthorized");
    expect(afterRevoke.l0).toBeNull();
    expect(summaryOps.getLatestSummaryForPassage(revokePassage.passage_id)).toBeNull();
  });

  it("enforces single-flight concurrency guard when a job is already running", async () => {
    const deferred = createDeferred<MockLlmResult>();
    const { vaultDir, services, consentService, queueService } = createSummaryHarness(
      () => deferred.promise,
    );
    fs.writeFileSync(
      path.join(vaultDir, "notes/single-flight.md"),
      "# 并发测试\n\n验证单飞锁。\n",
      "utf8",
    );

    await services.system.initializeOnBoot();
    await services.documents.runSyncedScan("manual_calibrate");
    configureLocalSummaryModel(services, consentService);

    const first = queueService.triggerRun();
    expect(first.accepted).toBe(true);
    expect(first.state).toBe("running");

    const second = queueService.triggerRun();
    expect(second).toEqual({
      accepted: false,
      job_id: first.job_id,
      state: "running",
      reason: "already_running",
    });

    deferred.resolve(mockLlmResult(JSON.stringify({ l0: "完成", l1_facts: ["单飞"] })));
    await queueService.waitForIdle();
  });

  it("marks running jobs as interrupted on boot (ADR-128) and supports manual retry recovery", async () => {
    let shouldFail = true;
    const mockChat: SummaryChatCompletionFn = async () => {
      if (shouldFail) throw new CheesesError(503, "AI_ENDPOINT_UNREACHABLE", "busy");
      return mockLlmResult(JSON.stringify({ l0: "重试成功摘要", l1_facts: ["已恢复"] }));
    };

    const { vaultDir, services, summaryOps, consentService, queueService, projectionService } =
      createSummaryHarness(mockChat);
    fs.writeFileSync(
      path.join(vaultDir, "notes/retry.md"),
      "# 恢复测试\n\n用于验证重启中断与失败手动重试。\n",
      "utf8",
    );

    await services.system.initializeOnBoot();
    await services.documents.runSyncedScan("manual_calibrate");
    configureLocalSummaryModel(services, consentService);

    // Simulate a leftover running job from a crashed process
    summaryOps.createJob({
      jobId: "stale-running-job",
      triggerKind: "manual",
      modelId: "qwen2.5:7b",
      promptVer: "v3.8-summary-1",
      totalCount: 1,
    });

    const reconciled = queueService.reconcileOnBoot();
    expect(reconciled).toBe(1);

    const statusAfterBoot = queueService.getStatus();
    expect(statusAfterBoot.state).toBe("interrupted");
    expect(statusAfterBoot.interrupted_count).toBeGreaterThanOrEqual(1);
    expect(statusAfterBoot.can_resume).toBe(true);
    expect(statusAfterBoot.active_job_id).toBeNull();

    // Run once with failure -> passage is failed, can_retry is true
    queueService.triggerRun({ triggerKind: "resume" });
    await queueService.waitForIdle();

    const passage = [...services.store.passages!.iterateAll()][0]!;
    expect(
      projectionService.getPassageSummary(passage.passage_id, LOCAL_OWNER_AUTH_CONTEXT).status,
    ).toBe("failed");
    expect(queueService.getStatus().can_retry).toBe(true);

    // Now model recovers; manual retry with forceRetryFailed recovers the failed passage
    shouldFail = false;
    const retryRun = queueService.triggerRun({ triggerKind: "retry", forceRetryFailed: true });
    expect(retryRun.accepted).toBe(true);
    await queueService.waitForIdle();

    const recovered = projectionService.getPassageSummary(
      passage.passage_id,
      LOCAL_OWNER_AUTH_CONTEXT,
    );
    expect(recovered.status).toBe("ready");
    expect(recovered.l0).toBe("重试成功摘要");
    expect(queueService.getStatus().can_retry).toBe(false);
  });

  it("rejects late writes when queue.dispose() is called while an LLM request is pending", async () => {
    const deferred = createDeferred<MockLlmResult>();
    const { vaultDir, services, summaryOps, consentService, queueService } = createSummaryHarness(
      () => deferred.promise,
    );
    fs.writeFileSync(
      path.join(vaultDir, "notes/dispose.md"),
      "# 切库测试\n\n切库后挂起请求返回不得落盘。\n",
      "utf8",
    );

    await services.system.initializeOnBoot();
    await services.documents.runSyncedScan("manual_calibrate");
    configureLocalSummaryModel(services, consentService);

    const passage = [...services.store.passages!.iterateAll()][0]!;
    const runRes = queueService.triggerRun();
    expect(runRes.accepted).toBe(true);

    // Simulate library switch disposing the old queue while LLM call is still pending
    queueService.dispose();
    expect(queueService.isDisposed()).toBe(true);

    deferred.resolve(mockLlmResult(JSON.stringify({ l0: "晚到写入", l1_facts: ["不应落盘"] })));
    await queueService.waitForIdle();

    expect(summaryOps.getLatestSummaryForPassage(passage.passage_id)).toBeNull();
  });

  it("redacts PII before cloud LLM call and blocks cloud calls in skip_document mode", async () => {
    const capturedPrompts: string[] = [];
    const mockChat: SummaryChatCompletionFn = async (req) => {
      capturedPrompts.push(req.messages.map((m) => m.content).join("\n"));
      return mockLlmResult(JSON.stringify({ l0: "脱敏后摘要", l1_facts: ["包含联系人信息"] }));
    };

    const { vaultDir, services, consentService, queueService, projectionService } =
      createSummaryHarness(mockChat);
    const rawPhone = "13800138000";
    const rawEmail = "alice@example.com";
    const rawApiKey = "sk-1234567890abcdef1234567890abcdef";
    fs.writeFileSync(
      path.join(vaultDir, "notes/pii.md"),
      `# 联系人\n\n手机 ${rawPhone} 邮箱 ${rawEmail} 密钥 ${rawApiKey}。\n`,
      "utf8",
    );

    await services.system.initializeOnBoot();
    await services.documents.runSyncedScan("manual_calibrate");

    await services.accessPolicy.updateAccessPolicy(
      { ai_processing: { allowed_dir_prefixes: ["notes"] } },
      LOCAL_OWNER_AUTH_CONTEXT,
    );
    services.ai.updateAiModels({
      overrides: {
        summary: {
          base_url: "https://cloud.example.com/v1",
          model: "gpt-4o-mini",
          api_key: "sk-cloud-test",
        },
      },
    });

    // 1. redact_and_restore: mock LLM receives placeholders, never raw PII
    services.security.updatePiiSettings({
      enabled_for_cloud: true,
      mode: "redact_and_restore",
    });
    consentService.enable(LOCAL_OWNER_AUTH_CONTEXT, {});

    queueService.triggerRun();
    await queueService.waitForIdle();

    expect(capturedPrompts).toHaveLength(1);
    const promptSent = capturedPrompts[0]!;
    expect(promptSent).not.toContain(rawPhone);
    expect(promptSent).not.toContain(rawEmail);
    expect(promptSent).not.toContain(rawApiKey);
    expect(promptSent).toContain("[REDACTED_PHONE]");
    expect(promptSent).toContain("[REDACTED_EMAIL]");
    expect(promptSent).toContain("[REDACTED_API_KEY]");

    const passage = [...services.store.passages!.iterateAll()][0]!;
    expect(
      projectionService.getPassageSummary(passage.passage_id, LOCAL_OWNER_AUTH_CONTEXT).status,
    ).toBe("ready");

    // 2. skip_document: changing PII settings invalidates old pii_policy_hash, and skips LLM call
    capturedPrompts.length = 0;
    services.security.updatePiiSettings({
      enabled_for_cloud: true,
      mode: "skip_document",
    });

    queueService.triggerRun();
    await queueService.waitForIdle();
    expect(capturedPrompts).toHaveLength(0);
    const blockedProjection = projectionService.getPassageSummary(
      passage.passage_id,
      LOCAL_OWNER_AUTH_CONTEXT,
    );
    expect(blockedProjection.status).toBe("failed");
    expect(blockedProjection.error_message).toBe("pii_blocked");
    expect(blockedProjection.retryable).toBe(false);
    expect(queueService.getStatus().failed_count).toBe(0);
    expect(queueService.getStatus().can_retry).toBe(false);
  });

  it("8. 复核回归：模型 A→B→A 持久作废、陈旧 failed 改写即时失效与切库 A→B→A 代次失效（保留缓存可核验复用）", async () => {
    let returnValidJson = false;
    let modelCalls = 0;
    const mockChat: SummaryChatCompletionFn = async () => {
      modelCalls += 1;
      return returnValidJson
        ? mockLlmResult(JSON.stringify({ l0: "切库复用摘要", l1_facts: ["保留缓存"] }))
        : mockLlmResult("not-valid-json");
    };
    const { vaultDir, services, summaryOps, consentService, queueService, projectionService } =
      createSummaryHarness(mockChat);
    const notePath = path.join(vaultDir, "notes/fail-drift.md");
    fs.writeFileSync(notePath, "# 失效回归\n\n初始正文用于触发失败缓存。\n", "utf8");

    await services.system.initializeOnBoot();
    await services.documents.runSyncedScan("manual_calibrate");

    // 1. 模型 A 开启许可后触发 failed 缓存
    services.ai.updateAiModels({
      overrides: { summary: { base_url: "http://127.0.0.1:11434/v1", model: "model-a" } },
    });
    consentService.enable(LOCAL_OWNER_AUTH_CONTEXT, { local_dir_prefixes: ["notes"] });
    queueService.triggerRun();
    await queueService.waitForIdle();

    const p1 = [...services.store.passages!.iterateAll()][0]!;
    expect(
      projectionService.getPassageSummary(p1.passage_id, LOCAL_OWNER_AUTH_CONTEXT).status,
    ).toBe("failed");
    expect(queueService.getStatus().failed_count).toBe(1);
    expect(queueService.getStatus().can_retry).toBe(true);

    // 原文改写前 64 字并重扫后，陈旧 failed 缓存必须即时失效为 not_generated，且队列统计与孤儿行同步清零
    fs.writeFileSync(
      notePath,
      "# 失效回归\n\n改写后的全新正文前六十四字，旧失败记录应即时失效且不卡死 failed_count。\n",
      "utf8",
    );
    await services.documents.runSyncedScan("manual_calibrate");
    const p2 = [...services.store.passages!.iterateAll()][0]!;
    expect(
      projectionService.getPassageSummary(p2.passage_id, LOCAL_OWNER_AUTH_CONTEXT).status,
    ).toBe("not_generated");
    expect(queueService.getStatus().failed_count).toBe(0);
    expect(queueService.getStatus().can_retry).toBe(false);
    queueService.pruneToActiveDocuments();
    expect(summaryOps.getLatestSummaryForPassage(p1.passage_id)).toBeNull();

    // 2. 模型 A → B → A（期间不读 getView）：切至 B 时已持久作废，切回 A 绝不复活
    services.ai.updateAiModels({
      overrides: { summary: { base_url: "http://127.0.0.1:11434/v1", model: "model-b" } },
    });
    services.ai.updateAiModels({
      overrides: { summary: { base_url: "http://127.0.0.1:11434/v1", model: "model-a" } },
    });
    expect(consentService.getView().enabled).toBe(false);
    expect(services.summaryConsentStore.getConsent()?.enabled).toBe(false);

    // 3. 真实切库 A → B → A：summary_consent_epoch 前移，回到 A 后旧许可失效但保留缓存，重开后 0 次调用复用
    returnValidJson = true;
    consentService.enable(LOCAL_OWNER_AUTH_CONTEXT, { local_dir_prefixes: ["notes"] });
    queueService.triggerRun();
    await queueService.waitForIdle();
    const callsBeforeSwitch = modelCalls;
    expect(callsBeforeSwitch).toBeGreaterThanOrEqual(1);
    expect(
      projectionService.getPassageSummary(p2.passage_id, LOCAL_OWNER_AUTH_CONTEXT).status,
    ).toBe("ready");

    const vaultB = createTempVault("cheeses-w3-switch-b-");
    const regDir = createTempVault("cheeses-w3-reg-");
    const appA = createApp({
      libraryRealDir: vaultDir,
      registryPath: path.join(regDir.realDir, "libraries.json"),
      watcherEnabled: false,
    });
    await appA.services.system.initializeOnBoot();
    appA.services.summaryConsent.enable(LOCAL_OWNER_AUTH_CONTEXT, {
      local_dir_prefixes: ["notes"],
    });
    expect(appA.services.summaryConsent.getView().enabled).toBe(true);
    const epochBefore = appA.services.summaryConsentStore.getEpoch();

    const regRes = await appA.app.request("/api/libraries", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ root_path: vaultB.realDir, display_name: "Vault B" }),
    });
    expect(regRes.status).toBe(201);
    const regJson = (await regRes.json()) as { library: { id: string } };
    const listBefore = (await (await appA.app.request("/api/libraries")).json()) as {
      active_library_id: string;
    };
    const idA = listBefore.active_library_id;
    const idB = regJson.library.id;

    const swB = await appA.app.request(`/api/libraries/${encodeURIComponent(idB)}/switch`, {
      method: "POST",
    });
    expect(swB.status, await swB.text()).toBe(200);
    const swA = await appA.app.request(`/api/libraries/${encodeURIComponent(idA)}/switch`, {
      method: "POST",
    });
    expect(swA.status, await swA.text()).toBe(200);
    expect(appA.services.summaryConsentStore.getEpoch()).toBeGreaterThan(epochBefore);
    const viewAfterSwitch = appA.services.summaryConsent.getView();
    expect(viewAfterSwitch.enabled).toBe(false);
    expect(viewAfterSwitch.invalidation_reason).not.toBeNull();
    expect(
      appA.services.summaryProjection.getPassageSummary(p2.passage_id, LOCAL_OWNER_AUTH_CONTEXT)
        .status,
    ).toBe("unauthorized");

    // 重新开启许可后经内容哈希核验直接返回 ready，且 0 次新增模型调用
    appA.services.summaryConsent.enable(LOCAL_OWNER_AUTH_CONTEXT, {
      local_dir_prefixes: ["notes"],
    });
    const reused = appA.services.summaryProjection.getPassageSummary(
      p2.passage_id,
      LOCAL_OWNER_AUTH_CONTEXT,
    );
    expect(reused.status).toBe("ready");
    expect(reused.l0).toBe("切库复用摘要");
    expect(modelCalls).toBe(callsBeforeSwitch);

    // 手动停用仍清空缓存
    appA.services.summaryConsent.disable();
    const rowCount = (
      appA.services.vectors.db.prepare("SELECT COUNT(*) AS cnt FROM passage_summaries").get() as {
        cnt: number;
      }
    ).cnt;
    expect(rowCount).toBe(0);
    appA.services.summaryQueue.dispose();
    appA.services.embeddingQueue.dispose();
  });

  it("blocks scan while latest job is interrupted, then allows scan again once manual run completes", async () => {
    const mockChat: SummaryChatCompletionFn = async () =>
      mockLlmResult(JSON.stringify({ l0: "恢复后摘要", l1_facts: ["正常入队"] }));

    const { vaultDir, services, summaryOps, consentService, queueService } =
      createSummaryHarness(mockChat);
    const notePath = path.join(vaultDir, "notes/scan-resume.md");
    fs.writeFileSync(notePath, "# 状态机测试\n\n第一版内容触发人工恢复。\n", "utf8");

    await services.system.initializeOnBoot();
    await services.documents.runSyncedScan("manual_calibrate");
    configureLocalSummaryModel(services, consentService);

    // 存在历史 interrupted 作业且其为最新作业 -> scan 被拒绝
    summaryOps.createJob({
      jobId: "hist-interrupted-job",
      triggerKind: "scan",
      modelId: "qwen2.5:7b",
      promptVer: "v3.8-summary-1",
      totalCount: 1,
    });
    expect(queueService.reconcileOnBoot()).toBe(1);
    expect(summaryOps.getLatestJob()?.status).toBe("interrupted");

    const blockedScan = queueService.triggerRun({ triggerKind: "scan" });
    expect(blockedScan).toEqual({
      accepted: false,
      job_id: null,
      state: "interrupted",
      reason: "interrupted_requires_manual_resume",
    });

    // 手动触发一次并完成 -> 最新作业变为 completed（即使历史上仍留有 interrupted 记录）
    const manualRun = queueService.triggerRun({ triggerKind: "manual" });
    expect(manualRun.accepted).toBe(true);
    await queueService.waitForIdle();
    expect(summaryOps.getLatestJob()?.status).toBe("completed");
    expect(summaryOps.countInterruptedJobs()).toBe(1);

    // 修改文档并重新扫描后，再调 scan 可正常入队成功
    fs.writeFileSync(notePath, "# 状态机测试\n\n第二版内容应允许自动 scan 入队。\n", "utf8");
    await services.documents.runSyncedScan("manual_calibrate");

    const scanRun = queueService.triggerRun({ triggerKind: "scan" });
    expect(scanRun.accepted).toBe(true);
    expect(scanRun.state).toBe("running");
    await queueService.waitForIdle();
    expect(summaryOps.getLatestJob()?.status).toBe("completed");
  });

  it("pauses a running job via pauseRun, exposes current_relative_path, preserves completed summaries, and resumes remaining", async () => {
    let callIdx = 0;
    const gate = { started: () => {}, resume: () => {} };
    const secondStarted = new Promise<void>((resolve) => {
      gate.started = resolve;
    });

    const mockChat: SummaryChatCompletionFn = async () => {
      callIdx += 1;
      if (callIdx === 1) {
        return mockLlmResult(JSON.stringify({ l0: "第一段已完成摘要", l1_facts: ["事实1"] }));
      }
      if (callIdx === 2) {
        gate.started();
        await new Promise<void>((resolve) => {
          gate.resume = resolve;
        });
        return mockLlmResult(JSON.stringify({ l0: "第二段摘要", l1_facts: ["事实2"] }));
      }
      return mockLlmResult(JSON.stringify({ l0: "后续摘要", l1_facts: ["事实3"] }));
    };

    const { vaultDir, services, consentService, queueService, projectionService } =
      createSummaryHarness(mockChat);
    fs.writeFileSync(
      path.join(vaultDir, "notes/pause-demo.md"),
      "# 暂停测试\n\n第一段足够长的内容用于生成第一条原段摘要。\n\n## 第二节\n\n第二段足够长的内容用于在运行中触发暂停。\n",
      "utf8",
    );
    await services.system.initializeOnBoot();
    await services.documents.runSyncedScan("manual_calibrate");
    configureLocalSummaryModel(services, consentService);

    const passages = [...(services.store.passages?.iterateAll() ?? [])];
    expect(passages.length).toBeGreaterThanOrEqual(2);

    const runRes = queueService.triggerRun({ triggerKind: "manual" });
    expect(runRes.accepted).toBe(true);
    await secondStarted;

    const runningStatus = queueService.getStatus();
    expect(runningStatus.state).toBe("running");
    expect(runningStatus.current_relative_path).toBe("notes/pause-demo.md");

    const pauseRes = queueService.pauseRun();
    expect(pauseRes.accepted).toBe(true);
    gate.resume();
    await queueService.waitForIdle();

    const pausedStatus = queueService.getStatus();
    expect(pausedStatus.state).toBe("interrupted");
    expect(pausedStatus.last_error).toBe("user_paused");
    expect(pausedStatus.can_resume).toBe(true);
    expect(pausedStatus.current_relative_path).toBeNull();

    // 第一段已生成的摘要必须保留
    const firstSummary = projectionService.getPassageSummary(
      passages[0]!.passage_id,
      LOCAL_OWNER_AUTH_CONTEXT,
    );
    expect(firstSummary.status).toBe("ready");
    expect(firstSummary.l0).toBe("第一段已完成摘要");
  });
});
