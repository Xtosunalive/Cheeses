import fs from "node:fs";
import path from "node:path";
import {
  type AuthContext,
  CheesesError,
  ContextLayerSummarySchema,
  LOCAL_OWNER_AUTH_CONTEXT,
} from "@cheeses/shared";
import Database from "better-sqlite3";
import { afterEach, describe, expect, it, vi } from "vitest";
import { closeSqliteHandlesInDir, createTempVault } from "../../../../../vitest.setup.js";
import { createLibraryRuntime } from "../../../src/boot/library-runtime.js";
import { rmSyncWithRetry } from "../../../src/core/fs-retry.js";
import { VectorsSummaryOps } from "../../../src/core/vectors-summary-ops.js";
import { SummaryOnDemandService } from "../../../src/domains/summary/index.js";
import { summaryPolicyHash } from "../../../src/domains/summary/summary-ondemand-pure.js";
import { SUMMARY_PROMPT_VERSION } from "../../../src/domains/summary/summary-pure.js";

const cleanups: Array<{ dir: string; close: () => void }> = [];

afterEach(() => {
  for (const item of cleanups.splice(0)) {
    try {
      item.close();
    } catch {
      // ignore
    }
    closeSqliteHandlesInDir(item.dir);
    rmSyncWithRetry(item.dir, { recursive: true, force: true });
  }
});

async function setupOnDemandFixture(options?: { readonly configureChat?: boolean }) {
  const vault = createTempVault("cheeses-ondemand-");
  const docPath = path.join(vault.realDir, "notes/design.md");
  const privatePath = path.join(vault.realDir, "private/secret.md");
  fs.mkdirSync(path.dirname(docPath), { recursive: true });
  fs.mkdirSync(path.dirname(privatePath), { recursive: true });
  fs.writeFileSync(
    docPath,
    [
      "# 架构设计",
      "",
      "第一段说明按需摘要与哈希缓存策略，联系邮箱 alice@example.com。",
      "",
      "第二段说明并发单飞去重与脱敏守卫。",
    ].join("\n"),
    "utf8",
  );
  fs.writeFileSync(
    privatePath,
    "---\nauthor: owner-u1\n---\n\n# 私有备忘\n\n仅 Owner 可见的私有正文。\n",
    "utf8",
  );

  const runtime = createLibraryRuntime(vault.realDir, {
    authMode: "disabled_local_only",
    watcherEnabled: false,
    libraryId: "lib-ondemand-test",
  });
  cleanups.push({
    dir: vault.realDir,
    close: () => {
      runtime.services.embeddingQueue.dispose();
      (runtime.services.store as unknown as { close?: () => void }).close?.();
      runtime.services.collab.close();
    },
  });

  await runtime.services.system.initializeOnBoot();
  await runtime.services.documents.runSyncedScan("manual_calibrate");

  if (options?.configureChat !== false) {
    runtime.services.ai.updateAiModels({
      overrides: {
        chat: {
          base_url: "https://api.example.com/v1",
          model: "gpt-4o-mini",
          api_key: "sk-test-secret-123456",
        },
      },
    });
  }

  const publicDoc = [...runtime.services.store.documentsById.values()].find(
    (d) => d.document.relative_path === "notes/design.md",
  )!;
  const privateDoc = [...runtime.services.store.documentsById.values()].find(
    (d) => d.document.relative_path === "private/secret.md",
  )!;
  const passages = [...(runtime.services.store.passages?.iterateAll() ?? [])];
  const publicPassage = passages.find((p) => p.document_id === publicDoc.document.id)!;
  const privatePassage = passages.find((p) => p.document_id === privateDoc.document.id)!;
  const summaryOps = new VectorsSummaryOps(runtime.services.vectors);

  return {
    runtime,
    summaryOps,
    publicDoc,
    privateDoc,
    publicPassage,
    privatePassage,
  };
}

function mockSummaryReply(l0: string) {
  return {
    content: JSON.stringify({ l0, l1_facts: ["事实"] }),
    provider: "api.example.com",
    request_model: "gpt-4o-mini",
    response_model: "gpt-4o-mini",
    input_tokens: 10,
    output_tokens: 5,
    finish_reason: "stop",
    latency_ms: 5,
  };
}

function makeMemberAuth(userId = "member-u2"): AuthContext {
  return {
    kind: "user",
    account_id: "acc-2",
    user_id: userId,
    system_role: "contributor",
    steward_domain_ids: [],
  };
}

describe("SummaryOnDemandService", () => {
  it("returns unauthorized with zero outbound calls when chat model is not configured", async () => {
    const { runtime, summaryOps, publicPassage } = await setupOnDemandFixture({
      configureChat: false,
    });
    const chatMock = vi.fn();
    const service = new SummaryOnDemandService({
      summaryOps,
      store: runtime.services.store,
      localSecurity: runtime.services.localSecurity,
      piiGuard: runtime.services.ai.piiGuard,
      libraryRealDir: runtime.libraryRealDir,
      libraryId: "lib-ondemand-test",
      chatCompletion: chatMock,
    });

    const res = ContextLayerSummarySchema.parse(
      await service.generatePassageSummary(publicPassage.passage_id, LOCAL_OWNER_AUTH_CONTEXT),
    );
    expect(res.status).toBe("unauthorized");
    expect(res.l0).toBeNull();
    expect(res.l1_facts).toEqual([]);
    expect(res.retryable).toBe(false);
    expect(chatMock).not.toHaveBeenCalled();
  });

  it("caches generated summary, supports force recompute, prunes orphan rows, and writes zero collab entries", async () => {
    const { runtime, summaryOps, publicDoc, publicPassage } = await setupOnDemandFixture();

    // Seed an orphan row for the same document_id (Checklist #6)
    summaryOps.upsertSummary({
      passageId: "orphan_passage_stale",
      documentId: publicDoc.document.id,
      contentHash: "old-hash",
      passageHash: "old-p-hash",
      startLine: 1,
      endLine: 2,
      modelId: "gpt-4o-mini",
      promptVer: SUMMARY_PROMPT_VERSION,
      piiPolicyHash: summaryPolicyHash(
        runtime.services.localSecurity.getPiiConfig(),
        "https://api.example.com/v1",
      ),
      l0Text: "过期孤儿摘要",
      l1Facts: ["旧事实"],
      status: "ready",
    });

    let callSeq = 0;
    const chatMock = vi.fn(async (opts) => {
      callSeq += 1;
      expect(opts.responseFormat).toEqual({ type: "json_object" });
      expect(opts.quietErrors).toBe(true);
      // PII (email) should be redacted before leaving to cloud LLM, and wrapped in untrusted block
      const userMsg = opts.messages[1]?.content ?? "";
      expect(userMsg).toContain("<untrusted_document_block>");
      expect(userMsg).not.toContain("alice@example.com");
      expect(userMsg).toContain("[REDACTED_EMAIL]");
      return {
        content: JSON.stringify({
          l0: `生成摘要 #${callSeq}`,
          l1_facts: ["事实 A", "事实 B"],
        }),
        provider: "api.example.com",
        request_model: "gpt-4o-mini",
        response_model: "gpt-4o-mini",
        input_tokens: 40,
        output_tokens: 20,
        finish_reason: "stop",
        latency_ms: 15,
      };
    });

    const service = new SummaryOnDemandService({
      summaryOps,
      store: runtime.services.store,
      localSecurity: runtime.services.localSecurity,
      piiGuard: runtime.services.ai.piiGuard,
      libraryRealDir: runtime.libraryRealDir,
      libraryId: "lib-ondemand-test",
      chatCompletion: chatMock,
    });

    // 1. Cache miss -> generates & persists
    const first = await service.generatePassageSummary(
      publicPassage.passage_id,
      LOCAL_OWNER_AUTH_CONTEXT,
      { detailLevel: "l2" },
    );
    expect(first.status).toBe("ready");
    expect(first.l0).toBe("生成摘要 #1");
    expect(first.l1_facts).toEqual(["事实 A", "事实 B"]);
    expect(first.l2_excerpt).toContain("按需摘要与哈希缓存策略");
    expect(chatMock).toHaveBeenCalledTimes(1);

    // Orphan row pruned (Checklist #6)
    expect(
      summaryOps.getSummary("orphan_passage_stale", "gpt-4o-mini", SUMMARY_PROMPT_VERSION),
    ).toBeNull();

    // 2. Cache hit -> 0 LLM calls
    const second = await service.generatePassageSummary(
      publicPassage.passage_id,
      LOCAL_OWNER_AUTH_CONTEXT,
    );
    expect(second.status).toBe("ready");
    expect(second.l0).toBe("生成摘要 #1");
    expect(chatMock).toHaveBeenCalledTimes(1);

    // 3. Force recompute -> triggers LLM call #2
    const forced = await service.generatePassageSummary(
      publicPassage.passage_id,
      LOCAL_OWNER_AUTH_CONTEXT,
      { force: true },
    );
    expect(forced.status).toBe("ready");
    expect(forced.l0).toBe("生成摘要 #2");
    expect(chatMock).toHaveBeenCalledTimes(2);

    // 4. ai_runs & ai_audit_logs recorded with valid schema
    const runs = runtime.services.store.listRecentAiRuns(10);
    expect(runs.length).toBe(2);
    expect(runs[0]?.task_type).toBe("chat");
    expect(runs[0]?.status).toBe("completed");
    expect(runs[0]?.pii_redacted_count).toBe(1);

    const audits = runtime.services.store.listRecentAuditLogs(10);
    expect(audits.some((a) => a.operation === "summary_ondemand" && a.status === "ok")).toBe(true);

    // 5. Zero writes to collab.sqlite / hash_audit_entries
    expect(runtime.services.auditChain.verifyChain().total_entries).toBe(0);
  });

  it("deduplicates concurrent in-flight requests and projects each caller detail_level", async () => {
    const { runtime, summaryOps, publicPassage } = await setupOnDemandFixture();

    let resolveLlm!: (val: unknown) => void;
    const chatMock = vi.fn(
      () =>
        new Promise((resolve) => {
          resolveLlm = resolve;
        }) as ReturnType<
          NonNullable<SummaryOnDemandService["generatePassageSummary"]>
        > extends never
          ? never
          : never,
    );

    const service = new SummaryOnDemandService({
      summaryOps,
      store: runtime.services.store,
      localSecurity: runtime.services.localSecurity,
      piiGuard: runtime.services.ai.piiGuard,
      libraryRealDir: runtime.libraryRealDir,
      libraryId: "lib-ondemand-test",
      chatCompletion: chatMock as never,
    });

    const p1 = service.generatePassageSummary(publicPassage.passage_id, LOCAL_OWNER_AUTH_CONTEXT, {
      detailLevel: "l0",
    });
    const p2 = service.generatePassageSummary(publicPassage.passage_id, LOCAL_OWNER_AUTH_CONTEXT, {
      detailLevel: "l2",
    });

    await vi.waitFor(() => expect(chatMock).toHaveBeenCalledTimes(1));
    resolveLlm({
      content: JSON.stringify({ l0: "并发单飞 L0", l1_facts: ["事实 1"] }),
      provider: "api.example.com",
      request_model: "gpt-4o-mini",
      response_model: "gpt-4o-mini",
      input_tokens: 10,
      output_tokens: 10,
      finish_reason: "stop",
      latency_ms: 5,
    });

    const [r1, r2] = await Promise.all([p1, p2]);
    expect(r1.status).toBe("ready");
    expect(r1.l0).toBe("并发单飞 L0");
    expect(r1.l1_facts).toEqual([]);
    expect(r1.l2_excerpt).toBeUndefined();

    expect(r2.status).toBe("ready");
    expect(r2.l0).toBe("并发单飞 L0");
    expect(r2.l1_facts).toEqual(["事实 1"]);
    expect(r2.l2_excerpt).toContain("按需摘要与哈希缓存策略");
  });

  it("blocks outbound call on PII skip_document, fails closed on piiGuard error, and classifies LLM errors", async () => {
    const { runtime, summaryOps, publicPassage } = await setupOnDemandFixture();

    // 1. skip_document -> zero outbound call
    runtime.services.localSecurity.updatePiiSettings({
      enabled_for_cloud: true,
      mode: "skip_document",
    });
    const chatMock = vi.fn();
    const service = new SummaryOnDemandService({
      summaryOps,
      store: runtime.services.store,
      localSecurity: runtime.services.localSecurity,
      piiGuard: runtime.services.ai.piiGuard,
      libraryRealDir: runtime.libraryRealDir,
      libraryId: "lib-ondemand-test",
      chatCompletion: chatMock,
    });

    const blocked = await service.generatePassageSummary(
      publicPassage.passage_id,
      LOCAL_OWNER_AUTH_CONTEXT,
    );
    expect(blocked.status).toBe("failed");
    expect(blocked.error_message).toBe("pii_blocked");
    expect(blocked.retryable).toBe(false);
    expect(chatMock).not.toHaveBeenCalled();

    const skipRuns = runtime.services.store.listRecentAiRuns(5);
    expect(skipRuns[0]?.status).toBe("skipped_pii");
    expect(skipRuns[0]?.pii_skipped_count).toBe(1);

    // 2. PiiGuard throws -> fail-closed pii_guard_failed
    const throwingGuard = {
      guard: () => {
        throw new Error("regex crash");
      },
    } as unknown as typeof runtime.services.ai.piiGuard;
    const failClosedService = new SummaryOnDemandService({
      summaryOps,
      store: runtime.services.store,
      localSecurity: runtime.services.localSecurity,
      piiGuard: throwingGuard,
      libraryRealDir: runtime.libraryRealDir,
      libraryId: "lib-ondemand-test",
      chatCompletion: chatMock,
    });
    const guardFail = await failClosedService.generatePassageSummary(
      publicPassage.passage_id,
      LOCAL_OWNER_AUTH_CONTEXT,
    );
    expect(guardFail.status).toBe("failed");
    expect(guardFail.error_message).toBe("pii_guard_failed");
    expect(guardFail.retryable).toBe(false);
    expect(chatMock).not.toHaveBeenCalled();

    // 3. Invalid JSON & Timeout errors
    runtime.services.localSecurity.updatePiiSettings({
      enabled_for_cloud: false,
      mode: "redact_and_restore",
    });
    chatMock.mockResolvedValueOnce({
      content: "not-json",
      provider: "api.example.com",
      request_model: "gpt-4o-mini",
      response_model: "gpt-4o-mini",
      input_tokens: 5,
      output_tokens: 5,
      finish_reason: "stop",
      latency_ms: 3,
    });
    const invalidRes = await service.generatePassageSummary(
      publicPassage.passage_id,
      LOCAL_OWNER_AUTH_CONTEXT,
      { force: true },
    );
    expect(invalidRes.status).toBe("failed");
    expect(invalidRes.error_message).toBe("invalid_summary_output");
    expect(invalidRes.retryable).toBe(true);

    chatMock.mockRejectedValueOnce(new CheesesError(504, "AI_ENDPOINT_TIMEOUT", "timeout"));
    const timeoutRes = await service.generatePassageSummary(
      publicPassage.passage_id,
      LOCAL_OWNER_AUTH_CONTEXT,
      { force: true },
    );
    expect(timeoutRes.status).toBe("failed");
    expect(timeoutRes.error_message).toBe("AI_ENDPOINT_TIMEOUT");
    expect(timeoutRes.retryable).toBe(true);
  });

  it("enforces author isolation with zero side-channel leak and refuses writes after dispose()", async () => {
    const { runtime, summaryOps, publicPassage, privateDoc, privatePassage } =
      await setupOnDemandFixture();

    let resolveLlm!: (val: unknown) => void;
    const chatMock = vi.fn(
      () =>
        new Promise((resolve) => {
          resolveLlm = resolve;
        }),
    );
    const service = new SummaryOnDemandService({
      summaryOps,
      store: runtime.services.store,
      localSecurity: runtime.services.localSecurity,
      piiGuard: runtime.services.ai.piiGuard,
      libraryRealDir: runtime.libraryRealDir,
      libraryId: "lib-ondemand-test",
      chatCompletion: chatMock as never,
    });

    const memberAuth = makeMemberAuth();
    const unauthPassage = await service.generatePassageSummary(
      privatePassage.passage_id,
      memberAuth,
    );
    expect(unauthPassage.status).toBe("no_match");
    expect(chatMock).not.toHaveBeenCalled();

    const unauthAtLine = await service.generateDocumentSummaryAtLine(
      privateDoc.document.id,
      7,
      memberAuth,
    );
    const missingAtLine = await service.generateDocumentSummaryAtLine(
      "00000000-0000-4000-8000-000000000000",
      7,
      memberAuth,
    );
    expect(unauthAtLine).toEqual(missingAtLine);

    // Trigger in-flight, then dispose & close vectors before LLM returns -> zero writes to closed DB
    const pending = service.generatePassageSummary(
      publicPassage.passage_id,
      LOCAL_OWNER_AUTH_CONTEXT,
    );
    await vi.waitFor(() => expect(chatMock).toHaveBeenCalledTimes(1));
    service.dispose();
    runtime.services.vectors.close();

    resolveLlm({
      content: JSON.stringify({ l0: "晚到结果", l1_facts: ["不应写入"] }),
      provider: "api.example.com",
      request_model: "gpt-4o-mini",
      response_model: "gpt-4o-mini",
      input_tokens: 1,
      output_tokens: 1,
      finish_reason: "stop",
      latency_ms: 1,
    });
    const afterDispose = await pending;
    expect(afterDispose.status).toBe("no_match");
  });

  it("prevents stale cache writeback and returns no_match without excerpt when path is excluded mid-flight", async () => {
    const { runtime, summaryOps, publicPassage } = await setupOnDemandFixture();

    let resolveLlm!: (val: unknown) => void;
    const chatMock = vi.fn(
      () =>
        new Promise((resolve) => {
          resolveLlm = resolve;
        }),
    );
    const service = new SummaryOnDemandService({
      summaryOps,
      store: runtime.services.store,
      localSecurity: runtime.services.localSecurity,
      piiGuard: runtime.services.ai.piiGuard,
      libraryRealDir: runtime.libraryRealDir,
      libraryId: "lib-ondemand-test",
      chatCompletion: chatMock as never,
    });

    const pending = service.generatePassageSummary(
      publicPassage.passage_id,
      LOCAL_OWNER_AUTH_CONTEXT,
      { detailLevel: "l2" },
    );
    await vi.waitFor(() => expect(chatMock).toHaveBeenCalledTimes(1));

    await runtime.services.ontology.addIgnorePath({ source_root: "default", path_prefix: "notes" });

    resolveLlm({
      content: JSON.stringify({ l0: "已排除目录旧摘要", l1_facts: ["不应落盘"] }),
      provider: "api.example.com",
      request_model: "gpt-4o-mini",
      response_model: "gpt-4o-mini",
      input_tokens: 10,
      output_tokens: 5,
      finish_reason: "stop",
      latency_ms: 5,
    });

    const res = ContextLayerSummarySchema.parse(await pending);
    expect(res.status).toBe("no_match");
    expect(res.l0).toBeNull();
    expect(res.l1_facts).toEqual([]);
    expect(res.l2_excerpt).toBeNull();
    expect(summaryOps.getLatestSummaryForPassage(publicPassage.passage_id)).toBeNull();
  });

  it("prevents stale cache writeback and returns no_match without excerpt when source file is rewritten mid-flight", async () => {
    const { runtime, summaryOps, publicPassage } = await setupOnDemandFixture();

    let resolveLlm!: (val: unknown) => void;
    let rejectLlm!: (err: unknown) => void;
    const chatMock = vi
      .fn()
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            resolveLlm = resolve;
          }),
      )
      .mockImplementationOnce(
        () =>
          new Promise((_resolve, reject) => {
            rejectLlm = reject;
          }),
      );
    const service = new SummaryOnDemandService({
      summaryOps,
      store: runtime.services.store,
      localSecurity: runtime.services.localSecurity,
      piiGuard: runtime.services.ai.piiGuard,
      libraryRealDir: runtime.libraryRealDir,
      libraryId: "lib-ondemand-test",
      chatCompletion: chatMock as never,
    });

    const pending = service.generatePassageSummary(
      publicPassage.passage_id,
      LOCAL_OWNER_AUTH_CONTEXT,
      { detailLevel: "l2" },
    );
    await vi.waitFor(() => expect(chatMock).toHaveBeenCalledTimes(1));

    fs.writeFileSync(
      path.join(runtime.libraryRealDir, "notes/design.md"),
      "# 架构设计\n\n原文已被改写，旧摘录与旧摘要不得返回。\n",
      "utf8",
    );

    resolveLlm({
      content: JSON.stringify({ l0: "旧原文摘要", l1_facts: ["旧事实"] }),
      provider: "api.example.com",
      request_model: "gpt-4o-mini",
      response_model: "gpt-4o-mini",
      input_tokens: 10,
      output_tokens: 5,
      finish_reason: "stop",
      latency_ms: 5,
    });

    const res = ContextLayerSummarySchema.parse(await pending);
    expect(res.status).toBe("no_match");
    expect(res.l0).toBeNull();
    expect(res.l1_facts).toEqual([]);
    expect(res.l2_excerpt).toBeNull();
    expect(summaryOps.getLatestSummaryForPassage(publicPassage.passage_id)).toBeNull();

    // Verify failure branch also skips cache writeback when source changed mid-flight
    fs.writeFileSync(
      path.join(runtime.libraryRealDir, "notes/design.md"),
      [
        "# 架构设计",
        "",
        "第一段说明按需摘要与哈希缓存策略，联系邮箱 alice@example.com。",
        "",
        "第二段说明并发单飞去重与脱敏守卫。",
      ].join("\n"),
      "utf8",
    );
    const pendingErr = service.generatePassageSummary(
      publicPassage.passage_id,
      LOCAL_OWNER_AUTH_CONTEXT,
      { detailLevel: "l2" },
    );
    await vi.waitFor(() => expect(chatMock).toHaveBeenCalledTimes(2));
    fs.writeFileSync(
      path.join(runtime.libraryRealDir, "notes/design.md"),
      "# 架构设计\n\n再次改写后失败应答不得写入 failed 缓存。\n",
      "utf8",
    );
    rejectLlm(new CheesesError(504, "AI_ENDPOINT_TIMEOUT", "timeout"));
    const errRes = ContextLayerSummarySchema.parse(await pendingErr);
    expect(errRes.status).toBe("no_match");
    expect(errRes.l2_excerpt).toBeNull();
    expect(summaryOps.getLatestSummaryForPassage(publicPassage.passage_id)).toBeNull();

    await runtime.services.documents.runSyncedScan("manual_calibrate");
    const nextPassage = [...runtime.services.store.passages!.iterateAll()].find(
      (row) => row.document_id === publicPassage.document_id,
    )!;
    chatMock.mockResolvedValueOnce(mockSummaryReply("重扫后的新摘要"));
    for (let attempt = 0; attempt < 2; attempt++) {
      const fresh = await service.generatePassageSummary(
        nextPassage.passage_id,
        LOCAL_OWNER_AUTH_CONTEXT,
      );
      expect(fresh.l0).toBe("重扫后的新摘要");
    }
    expect(chatMock).toHaveBeenCalledTimes(3);
  });

  it.each([
    ["http://127.0.0.1:11434/v1", "https://api.example.com/v1"],
    ["https://api.example.com/v1", "http://127.0.0.1:11434/v1"],
  ])(
    "isolates delayed responses and cached summaries across endpoints %s → %s",
    async (oldUrl, newUrl) => {
      const { runtime, summaryOps, publicPassage } = await setupOnDemandFixture();
      const { store, ai, localSecurity, summaryProjection } = runtime.services;
      const configure = (base_url: string) =>
        ai.updateAiModels({
          overrides: { chat: { base_url, model: "gpt-4o-mini", api_key: "mock-key" } },
        });
      const id = publicPassage.passage_id;
      let release!: (value: ReturnType<typeof mockSummaryReply>) => void;
      const delayed = new Promise<ReturnType<typeof mockSummaryReply>>((resolve) => {
        release = resolve;
      });
      const chatMock = vi
        .fn()
        .mockReturnValueOnce(delayed)
        .mockResolvedValueOnce(mockSummaryReply("新端点结果"))
        .mockResolvedValueOnce(mockSummaryReply("切回后新结果"));
      const service = new SummaryOnDemandService({
        summaryOps,
        store,
        localSecurity,
        piiGuard: ai.piiGuard,
        libraryRealDir: runtime.libraryRealDir,
        libraryId: "test",
        chatCompletion: chatMock,
      });
      const generate = () => service.generatePassageSummary(id, LOCAL_OWNER_AUTH_CONTEXT);
      configure(oldUrl);
      const old = generate();
      configure(newUrl);
      const current = generate();
      expect(chatMock).toHaveBeenCalledTimes(2);
      expect((await current).l0).toBe("新端点结果");
      release(mockSummaryReply("过期结果"));
      expect((await old).l0).not.toBe("过期结果");
      expect((await generate()).l0).toBe("新端点结果");
      expect(chatMock).toHaveBeenCalledTimes(2);
      expect(store.getLatestAiRun()?.idempotency_key).not.toContain(newUrl);
      configure(oldUrl);
      expect(summaryProjection.getPassageSummary(id, LOCAL_OWNER_AUTH_CONTEXT).status).toBe(
        "not_generated",
      );
      expect(summaryOps.getLatestSummaryForPassage(id)?.l0_text).toBe("新端点结果");
      expect((await generate()).l0).toBe("切回后新结果");
      expect(chatMock).toHaveBeenCalledTimes(3);
    },
  );

  it.each(["readonly", "rejected"])(
    "reports cache failure (%s) without losing model audit or privacy denial",
    async (mode) => {
      const { runtime, summaryOps, publicPassage } = await setupOnDemandFixture();
      const { store, ai, localSecurity, vectors } = runtime.services;
      const chatMock = vi.fn().mockResolvedValue(mockSummaryReply("摘要"));
      const service = new SummaryOnDemandService({
        summaryOps,
        store,
        localSecurity,
        piiGuard: ai.piiGuard,
        libraryRealDir: runtime.libraryRealDir,
        libraryId: "test",
        chatCompletion: chatMock,
      });
      const generate = () =>
        service.generatePassageSummary(publicPassage.passage_id, LOCAL_OWNER_AUTH_CONTEXT);
      const write = vi.spyOn(summaryOps, "upsertSummary");
      if (mode === "readonly") vectors.db.pragma("query_only = ON");
      else write.mockReturnValue(false);
      try {
        expect(await generate()).toMatchObject({
          status: "failed",
          retryable: true,
          error_message: "summary_cache_failed",
        });
        expect(store.getLatestAiRun()).toMatchObject({
          status: "failed",
          error_message: "summary_cache_failed",
        });
        expect(store.listRecentAuditLogs(10)).toContainEqual(
          expect.objectContaining({ operation: "summary_ondemand", status: "ok" }),
        );
        localSecurity.updatePiiSettings({ enabled_for_cloud: true, mode: "skip_document" });
        expect(await generate()).toMatchObject({
          status: "failed",
          retryable: false,
          error_message: "pii_blocked",
        });
        expect(store.getLatestAiRun()?.status).toBe("skipped_pii");
        expect(summaryOps.getLatestSummaryForPassage(publicPassage.passage_id)).toBeNull();
        expect(chatMock).toHaveBeenCalledTimes(1);
      } finally {
        write.mockRestore();
        vectors.db.pragma("query_only = OFF");
      }
      localSecurity.updatePiiSettings({ enabled_for_cloud: false, mode: "skip_document" });
      expect((await generate()).status).toBe("ready");
      expect((await generate()).status).toBe("ready");
      expect(chatMock).toHaveBeenCalledTimes(2);
    },
  );

  it("rolls back the run on audit failure, keeps the cache empty and allows retry", async () => {
    const { runtime, summaryOps, publicPassage } = await setupOnDemandFixture();
    const { store, ai, localSecurity } = runtime.services;
    const chatMock = vi.fn().mockResolvedValue(mockSummaryReply("摘要"));
    const service = new SummaryOnDemandService({
      summaryOps,
      store,
      localSecurity,
      piiGuard: ai.piiGuard,
      libraryRealDir: runtime.libraryRealDir,
      libraryId: "test",
      chatCompletion: chatMock,
    });
    const generate = () =>
      service.generatePassageSummary(publicPassage.passage_id, LOCAL_OWNER_AUTH_CONTEXT);
    const before = store.getLatestAiRun();
    const db = new Database(path.join(runtime.libraryRealDir, ".cheeses/index.sqlite"));
    try {
      db.exec(
        "CREATE TRIGGER fail_audit BEFORE INSERT ON ai_audit_logs BEGIN SELECT RAISE(ABORT, 'audit error'); END",
      );
      expect(await generate()).toMatchObject({
        status: "failed",
        retryable: true,
        error_message: "summary_audit_failed",
      });
      expect(store.getLatestAiRun()).toEqual(before);
      expect(summaryOps.getLatestSummaryForPassage(publicPassage.passage_id)).toBeNull();
      localSecurity.updatePiiSettings({ enabled_for_cloud: true, mode: "skip_document" });
      expect(await generate()).toMatchObject({
        status: "failed",
        retryable: false,
        error_message: "pii_blocked",
      });
      expect(store.getLatestAiRun()).toEqual(before);
      localSecurity.updatePiiSettings({ enabled_for_cloud: false, mode: "skip_document" });
      db.exec("DROP TRIGGER fail_audit");
      expect((await generate()).status).toBe("ready");
      expect(chatMock).toHaveBeenCalledTimes(2);
    } finally {
      db.close();
    }
  });

  it("prevents out-of-order stale PII-policy completion from overwriting newer policy cache or returning stale summary", async () => {
    const { runtime, summaryOps, publicPassage } = await setupOnDemandFixture();

    runtime.services.localSecurity.updatePiiSettings({
      enabled_for_cloud: true,
      mode: "redact_and_restore",
    });
    const oldPiiHash = summaryPolicyHash(
      runtime.services.localSecurity.getPiiConfig(),
      "https://api.example.com/v1",
    );

    let resolveOld!: (val: unknown) => void;
    const chatMock = vi
      .fn()
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            resolveOld = resolve;
          }),
      )
      .mockResolvedValueOnce({
        content: JSON.stringify({ l0: "新策略摘要", l1_facts: ["新策略事实"] }),
        provider: "api.example.com",
        request_model: "gpt-4o-mini",
        response_model: "gpt-4o-mini",
        input_tokens: 12,
        output_tokens: 8,
        finish_reason: "stop",
        latency_ms: 4,
      });

    const service = new SummaryOnDemandService({
      summaryOps,
      store: runtime.services.store,
      localSecurity: runtime.services.localSecurity,
      piiGuard: runtime.services.ai.piiGuard,
      libraryRealDir: runtime.libraryRealDir,
      libraryId: "lib-ondemand-test",
      chatCompletion: chatMock as never,
    });

    const pendingA = service.generatePassageSummary(
      publicPassage.passage_id,
      LOCAL_OWNER_AUTH_CONTEXT,
    );
    await vi.waitFor(() => expect(chatMock).toHaveBeenCalledTimes(1));

    // Switch PII policy and complete request B first
    runtime.services.localSecurity.updatePiiSettings({
      enabled_for_cloud: false,
      mode: "redact_and_restore",
    });
    const newPiiHash = summaryPolicyHash(
      runtime.services.localSecurity.getPiiConfig(),
      "https://api.example.com/v1",
    );
    expect(newPiiHash).not.toBe(oldPiiHash);

    const resB = await service.generatePassageSummary(
      publicPassage.passage_id,
      LOCAL_OWNER_AUTH_CONTEXT,
    );
    expect(resB.status).toBe("ready");
    expect(resB.l0).toBe("新策略摘要");

    // Now release old request A
    resolveOld({
      content: JSON.stringify({ l0: "旧策略摘要", l1_facts: ["旧策略事实"] }),
      provider: "api.example.com",
      request_model: "gpt-4o-mini",
      response_model: "gpt-4o-mini",
      input_tokens: 10,
      output_tokens: 6,
      finish_reason: "stop",
      latency_ms: 9,
    });

    const resA = await pendingA;
    expect(resA.l0).not.toBe("旧策略摘要");
    expect(resA.l1_facts).not.toContain("旧策略事实");

    const cached = summaryOps.getSummary(
      publicPassage.passage_id,
      "gpt-4o-mini",
      SUMMARY_PROMPT_VERSION,
    );
    expect(cached).not.toBeNull();
    expect(cached?.pii_policy_hash).toBe(newPiiHash);
    expect(cached?.l0_text).toBe("新策略摘要");
  });

  it("re-verifies each concurrent in-flight caller independently when read permission is revoked mid-flight", async () => {
    const { runtime, summaryOps, publicDoc, publicPassage } = await setupOnDemandFixture();

    runtime.services.store.setRuntimeDocument({
      ...publicDoc,
      document: { ...publicDoc.document, author_user_id: "member-u2" },
    });

    let resolveLlm!: (val: unknown) => void;
    const chatMock = vi.fn(
      () =>
        new Promise((resolve) => {
          resolveLlm = resolve;
        }),
    );
    const service = new SummaryOnDemandService({
      summaryOps,
      store: runtime.services.store,
      localSecurity: runtime.services.localSecurity,
      piiGuard: runtime.services.ai.piiGuard,
      libraryRealDir: runtime.libraryRealDir,
      libraryId: "lib-ondemand-test",
      chatCompletion: chatMock as never,
    });

    const memberPromise = service.generatePassageSummary(
      publicPassage.passage_id,
      makeMemberAuth("member-u2"),
      { detailLevel: "l2" },
    );
    const ownerPromise = service.generatePassageSummary(
      publicPassage.passage_id,
      LOCAL_OWNER_AUTH_CONTEXT,
      { detailLevel: "l2" },
    );

    await vi.waitFor(() => expect(chatMock).toHaveBeenCalledTimes(1));

    // Reassign author mid-flight so member-u2 loses read access while owner retains it
    runtime.services.store.setRuntimeDocument({
      ...publicDoc,
      document: { ...publicDoc.document, author_user_id: "owner-u1" },
    });

    resolveLlm({
      content: JSON.stringify({ l0: "共享单飞摘要", l1_facts: ["权限复核事实"] }),
      provider: "api.example.com",
      request_model: "gpt-4o-mini",
      response_model: "gpt-4o-mini",
      input_tokens: 15,
      output_tokens: 10,
      finish_reason: "stop",
      latency_ms: 6,
    });

    const [memberRes, ownerRes] = await Promise.all([memberPromise, ownerPromise]);
    expect(memberRes.status).toBe("no_match");
    expect(memberRes.l0).toBeNull();
    expect(memberRes.l1_facts).toEqual([]);
    expect(memberRes.l2_excerpt).toBeNull();

    expect(ownerRes.status).toBe("ready");
    expect(ownerRes.l0).toBe("共享单飞摘要");
    expect(ownerRes.l1_facts).toEqual(["权限复核事实"]);
    expect(ownerRes.l2_excerpt).toContain("按需摘要与哈希缓存策略");
    expect(
      summaryOps.getSummary(publicPassage.passage_id, "gpt-4o-mini", SUMMARY_PROMPT_VERSION)
        ?.status,
    ).toBe("ready");
  });

  it("prunes orphan summaries after deleting an entire document and running a full scan", async () => {
    const { runtime, summaryOps, publicDoc, privateDoc, publicPassage, privatePassage } =
      await setupOnDemandFixture();

    const chatMock = vi.fn(async () => ({
      content: JSON.stringify({ l0: "保留或待删摘要", l1_facts: ["事实 1"] }),
      provider: "api.example.com",
      request_model: "gpt-4o-mini",
      response_model: "gpt-4o-mini",
      input_tokens: 10,
      output_tokens: 8,
      finish_reason: "stop",
      latency_ms: 4,
    }));

    const service = new SummaryOnDemandService({
      summaryOps,
      store: runtime.services.store,
      localSecurity: runtime.services.localSecurity,
      piiGuard: runtime.services.ai.piiGuard,
      libraryRealDir: runtime.libraryRealDir,
      libraryId: "lib-ondemand-test",
      chatCompletion: chatMock,
    });

    const resA = await service.generatePassageSummary(
      publicPassage.passage_id,
      LOCAL_OWNER_AUTH_CONTEXT,
    );
    const resB = await service.generatePassageSummary(
      privatePassage.passage_id,
      LOCAL_OWNER_AUTH_CONTEXT,
    );
    expect(resA.status).toBe("ready");
    expect(resB.status).toBe("ready");

    // Delete document A on disk and execute full library scan (triggers summary-orphans callback)
    fs.unlinkSync(path.join(runtime.libraryRealDir, "notes/design.md"));
    await runtime.services.documents.runSyncedScan("manual_calibrate");

    expect(summaryOps.getLatestSummaryForPassage(publicPassage.passage_id)).toBeNull();
    const docARows = runtime.services.vectors.db
      .prepare("SELECT COUNT(*) AS cnt FROM passage_summaries WHERE document_id = ?")
      .get(publicDoc.document.id) as { cnt: number };
    expect(docARows.cnt).toBe(0);

    const docBCached = summaryOps.getSummary(
      privatePassage.passage_id,
      "gpt-4o-mini",
      SUMMARY_PROMPT_VERSION,
    );
    expect(docBCached).not.toBeNull();
    expect(docBCached?.document_id).toBe(privateDoc.document.id);
    expect(docBCached?.status).toBe("ready");
    expect(docBCached?.l0_text).toBe("保留或待删摘要");
  });
});
