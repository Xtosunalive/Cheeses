import fs from "node:fs";
import path from "node:path";
import {
  type AuthContext,
  CheesesError,
  ContextLayerSummarySchema,
  LOCAL_OWNER_AUTH_CONTEXT,
} from "@cheeses/shared";
import { afterEach, describe, expect, it, vi } from "vitest";
import { closeSqliteHandlesInDir, createTempVault } from "../../../../../vitest.setup.js";
import { createLibraryRuntime } from "../../../src/boot/library-runtime.js";
import { rmSyncWithRetry } from "../../../src/core/fs-retry.js";
import { VectorsSummaryOps } from "../../../src/core/vectors-summary-ops.js";
import { computePiiPolicyHash } from "../../../src/domains/ai/index.js";
import { SummaryOnDemandService } from "../../../src/domains/summary/index.js";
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
      piiPolicyHash: computePiiPolicyHash(runtime.services.localSecurity.getPiiConfig()),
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
});
