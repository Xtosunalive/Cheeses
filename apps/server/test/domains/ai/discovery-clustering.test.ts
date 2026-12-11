import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { Concept, OntologyFile, PendingConcept } from "@cheeses/shared";
import { afterEach, describe, expect, it } from "vitest";
import { closeSqliteHandlesInDir } from "../../../../../vitest.setup.js";
import { createApp } from "../../../src/app.js";
import { DiscoveryRunAuditLog } from "../../../src/domains/ai/discovery-audit.js";
import {
  type CrossDocClusteringDeps,
  runCrossDocSynonymClustering,
} from "../../../src/domains/ai/discovery-clustering.js";
import type { DiscoveryLlmCaller } from "../../../src/domains/ai/discovery-llm-call.js";

/**
 * 阶段 2（跨篇同义归并）镜像单测（契约 01 R9 阶段 2 / ADR-052）：
 * 块级发现只见单篇上下文，跨篇同义词对（A 篇 JWT / B 篇 JSON Web Token）由本阶段
 * 独立调用识别并复用 gateAndStoreClusters（merge_pending / attach_certified 去重签名）；
 * 阶段失败仅记审计返回 0，绝不致整跑失败、绝不写真身。
 */

const tmpDirs: string[] = [];

afterEach(() => {
  for (const dir of tmpDirs.splice(0)) {
    closeSqliteHandlesInDir(dir);
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

function createTempVault(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cheeses-m10-clustering-"));
  tmpDirs.push(dir);
  return dir;
}

function pendingFixture(name: string, runId: string): PendingConcept {
  return {
    pending_key: `pk-${name.toLowerCase().replace(/\s+/g, "-")}`,
    origin: "llm_discovery",
    run_id: runId,
    name,
    certification: "pending",
    draft_summary: `${name} 的候选简介`,
    draft_properties: {},
    evidence: [
      {
        document_id: "doc-0001",
        relative_path: "notes/a.md",
        content_hash: "hash-a",
        locator: "L1",
        excerpt: "原文一行",
      },
    ],
  };
}

function certifiedFixture(
  id: string,
  name: string,
  evidenceDocId = "doc-0001",
  evidencePath = "notes/a.md",
): Concept {
  return {
    id,
    domain_ids: ["d0000001-0000-4000-8000-000000000001"],
    name,
    aliases: [],
    summary: "",
    key_points: [],
    properties: {},
    tags: [],
    evidence: [
      {
        document_id: evidenceDocId,
        relative_path: evidencePath,
        content_hash: `hash-${evidenceDocId}`,
        locator: "L1",
        excerpt: "原文一行",
      },
    ],
    certification: "certified",
    format_status: "valid",
    note_path: `concepts/${name}.md`,
    lifecycle: "active",
    ontology_version: 1,
  };
}

function makeCaller(contents: readonly string[]): {
  caller: DiscoveryLlmCaller;
  callCount: () => number;
  lastMessages: () => ReadonlyArray<{ readonly role: string; readonly content: string }>;
} {
  let count = 0;
  let lastMessages: ReadonlyArray<{ readonly role: string; readonly content: string }> = [];
  const caller: DiscoveryLlmCaller = async (options) => {
    count += 1;
    lastMessages = options.messages;
    const content = contents[Math.min(count - 1, contents.length - 1)] ?? "{}";
    return {
      content,
      provider: "api.example.com",
      request_model: "mock-model",
      response_model: "mock-model",
      input_tokens: 10,
      output_tokens: 10,
      finish_reason: "stop",
      latency_ms: 1,
    };
  };
  return { caller, callCount: () => count, lastMessages: () => lastMessages };
}

async function buildDeps(input: {
  readonly ontology?: OntologyFile;
  readonly certified?: readonly Concept[];
  readonly unauthorizedCertified?: readonly Concept[];
  readonly callLlm: DiscoveryLlmCaller;
  readonly documentCount?: number;
  readonly runId?: string;
  readonly pendings?: readonly PendingConcept[];
  readonly piiMode?: "redact_and_restore" | "skip_document";
  readonly piiCustomName?: string;
  readonly slotEnabled?: boolean;
}): Promise<CrossDocClusteringDeps> {
  const vault = createTempVault();
  const { services } = createApp({ libraryRealDir: vault, watcherEnabled: false });
  const runId = input.runId ?? "run-test-1";
  const now = new Date().toISOString();
  // 种入已授权来源文档 doc-0001 与范围外来源文档 doc-private（v1.3 core/policy 口径：
  // 授权面唯一来自 access_policy.ai_processing.allowed_doc_ids，语义域不再承担安全职责）
  const ontology = services.store.getOntology();
  const prefs = ontology.ai_preferences;
  const effectiveOntology: OntologyFile = input.ontology ?? {
    ...ontology,
    access_policy: {
      ai_processing: { allowed_dir_prefixes: [], allowed_doc_ids: ["doc-0001"] },
      mcp_exposure: { allowed_domain_ids: [] },
    },
    ai_preferences: {
      enable_synonym_clustering: true,
      enable_relation_candidates: prefs?.enable_relation_candidates ?? true,
      discovery_prompt_prefix: prefs?.discovery_prompt_prefix ?? "",
      wiki_prompt_prefix: prefs?.wiki_prompt_prefix ?? "",
    },
  };
  services.store.setOntology(effectiveOntology);
  services.store.setRuntimeDocument({
    document: {
      id: "doc-0001",
      relative_path: "notes/a.md",
      title: "a",
      content_hash: "hash-a",
      acknowledged_hash: "hash-a",
      status: "synced",
      source_root: "default",
      mount_status: "mounted",
      excluded_by_blacklist: false,
      ingested_at: now,
      acknowledged_at: now,
    },
    content_markdown: "授权正文",
    wikilinks: [],
  });
  services.store.setRuntimeDocument({
    document: {
      id: "doc-private",
      relative_path: "notes/private.md",
      title: "private",
      content_hash: "hash-priv",
      acknowledged_hash: "hash-priv",
      status: "synced",
      source_root: "default",
      mount_status: "mounted",
      excluded_by_blacklist: false,
      ingested_at: now,
      acknowledged_at: now,
    },
    content_markdown: "私有正文",
    wikilinks: [],
  });
  for (const cert of input.certified ?? []) {
    services.store.setRuntimeConcept({
      concept: cert,
      file_sha256: "sha256:cert",
      free_body_markdown: "",
      has_key_points_heading: true,
    });
  }
  for (const priv of input.unauthorizedCertified ?? []) {
    services.store.setRuntimeConcept({
      concept: priv,
      file_sha256: "sha256:priv",
      free_body_markdown: "",
      has_key_points_heading: true,
    });
  }
  if (input.piiMode || input.piiCustomName) {
    services.localSecurity.updatePiiSettings({
      enabled_for_cloud: true,
      mode: input.piiMode ?? "redact_and_restore",
    });
    if (input.piiCustomName) {
      services.localSecurity.createPiiItem({
        name: "真实姓名",
        match_type: "exact",
        pattern: input.piiCustomName,
        placeholder: "[REDACTED_NAME]",
      });
    }
  }
  for (const pending of input.pendings ?? [
    pendingFixture("JWT", runId),
    pendingFixture("JSON Web Token", runId),
  ]) {
    services.store.upsertPendingConcept(pending);
  }
  const allCertified = [...(input.certified ?? []), ...(input.unauthorizedCertified ?? [])];
  return {
    slot: {
      task: "clustering",
      base_url: "https://api.example.com/v1",
      model: "mock-model",
      api_key_var: "CHEESES_TEST_FAKE_KEY",
      api_key_configured: true,
      enabled: input.slotEnabled ?? true,
    },
    apiKey: "k",
    ontology: effectiveOntology,
    certified: allCertified,
    runId,
    documentCount: input.documentCount ?? 2,
    callLlm: input.callLlm,
    auditor: new DiscoveryRunAuditLog(services.store),
    persistDeps: { store: services.store, piiGuard: services.ai.piiGuard, runId },
  };
}

describe("runCrossDocSynonymClustering（阶段 2 跨篇同义归并）", () => {
  it("跨篇同义词对产出 merge_pending 归并组并落审计（A 篇 JWT / B 篇 JSON Web Token）", async () => {
    const { caller } = makeCaller([
      JSON.stringify({
        clusters: [
          {
            primary_name: "JWT",
            member_names: ["JSON Web Token"],
            rationale: "JWT 是 JSON Web Token 的缩写，确指同一事物。",
          },
        ],
      }),
    ]);
    const deps = await buildDeps({ callLlm: caller });
    const added = await runCrossDocSynonymClustering(deps);
    expect(added).toBe(1);
    const clusters = deps.persistDeps.store.listSynonymClusters();
    expect(clusters).toHaveLength(1);
    expect(clusters[0]?.target_mode).toBe("merge_pending");
    expect(clusters[0]?.primary_key).toBe("pk-jwt");
    const audits = deps.persistDeps.store.listRecentAuditLogs(5);
    expect(audits.some((row) => row.operation === "clustering" && row.status === "ok")).toBe(true);
  });

  it("命中已确认概念时判定 attach_certified（仅追加别名与出处，不建重复页）", async () => {
    const certified = certifiedFixture("c-jwt-0001", "JWT");
    const { caller } = makeCaller([
      JSON.stringify({
        clusters: [
          {
            primary_name: "JWT",
            member_names: ["JSON Web Token"],
            rationale: "候选为已确认概念 JWT 的全称。",
          },
        ],
      }),
    ]);
    const deps = await buildDeps({
      certified: [certified],
      pendings: [pendingFixture("JSON Web Token", "run-test-1")],
      callLlm: caller,
    });
    const added = await runCrossDocSynonymClustering(deps);
    expect(added).toBe(1);
    const clusters = deps.persistDeps.store.listSynonymClusters();
    expect(clusters[0]?.target_mode).toBe("attach_certified");
    expect(clusters[0]?.primary_key).toBe("c-jwt-0001");
  });

  it("开关关闭（enable_synonym_clustering=false）→ 0 次模型调用、0 归并组", async () => {
    const ontology = {
      spec_version: "1.0",
      ontology_version: 1,
      domains: [],
      ignore_paths: [],
      relation_types: [],
      ai_preferences: { enable_synonym_clustering: false },
    } as unknown as OntologyFile;
    const { caller, callCount } = makeCaller([JSON.stringify({ clusters: [] })]);
    const deps = await buildDeps({ ontology, callLlm: caller });
    const added = await runCrossDocSynonymClustering(deps);
    expect(added).toBe(0);
    expect(callCount()).toBe(0);
    expect(deps.persistDeps.store.listSynonymClusters()).toHaveLength(0);
  });

  it("单篇文档（documentCount=1）不满足跨篇语义 → 不调用模型", async () => {
    const { caller, callCount } = makeCaller([JSON.stringify({ clusters: [] })]);
    const deps = await buildDeps({ callLlm: caller, documentCount: 1 });
    const added = await runCrossDocSynonymClustering(deps);
    expect(added).toBe(0);
    expect(callCount()).toBe(0);
  });

  it("结构化输出连续 2 次非法 → 整批作废返回 0，审计两条 error，绝不抛错", async () => {
    const { caller, callCount } = makeCaller([
      "这不是 JSON",
      '{"clusters":[{"primary_name":"幻觉"}]}',
    ]);
    const deps = await buildDeps({ callLlm: caller });
    const added = await runCrossDocSynonymClustering(deps);
    expect(added).toBe(0);
    expect(callCount()).toBe(2);
    const audits = deps.persistDeps.store
      .listRecentAuditLogs(10)
      .filter((r) => r.operation === "clustering");
    expect(audits.filter((r) => r.status === "error")).toHaveLength(2);
  });

  it("候选清单用户消息带标记头，且已确认概念单独分段（防混入候选）", async () => {
    const certified = certifiedFixture("c-jwt-0001", "JWT");
    const { caller, lastMessages } = makeCaller([JSON.stringify({ clusters: [] })]);
    const deps = await buildDeps({ certified: [certified], callLlm: caller });
    await runCrossDocSynonymClustering(deps);
    const userMessage = lastMessages().find((m) => m.role === "user")?.content ?? "";
    expect(userMessage).toContain("【跨篇同义归并候选清单】");
    expect(userMessage).toContain("- JWT");
    expect(userMessage).toContain("[已确认]");
  });

  it("P0-1 回归：未授权私有域已确认概念与未授权来源文档的 pending 候选严禁发往云端", async () => {
    const privateCert = certifiedFixture(
      "c-priv-0001",
      "私密薪资账本",
      "doc-private",
      "notes/private.md",
    );
    const privatePending: PendingConcept = {
      ...pendingFixture("内部密级代号", "run-test-1"),
      draft_summary: "绝不能发往云端的私有摘要",
      evidence: [
        {
          document_id: "doc-private",
          relative_path: "notes/private.md",
          content_hash: "hash-priv",
          locator: "L1",
          excerpt: "私有正文",
        },
      ],
    };
    const { caller, lastMessages } = makeCaller([JSON.stringify({ clusters: [] })]);
    const deps = await buildDeps({
      unauthorizedCertified: [privateCert],
      pendings: [
        pendingFixture("JWT", "run-test-1"),
        pendingFixture("JSON Web Token", "run-test-1"),
        privatePending,
      ],
      callLlm: caller,
    });
    await runCrossDocSynonymClustering(deps);
    const userMessage = lastMessages().find((m) => m.role === "user")?.content ?? "";
    expect(userMessage).toContain("JWT");
    expect(userMessage).not.toContain("私密薪资账本");
    expect(userMessage).not.toContain("内部密级代号");
    expect(userMessage).not.toContain("绝不能发往云端的私有摘要");
  });

  it("P0-1 回归：PiiGuard redact_and_restore 出域脱敏占位符，回包内存还原且 0 占位符落库", async () => {
    const { caller, lastMessages } = makeCaller([
      JSON.stringify({
        clusters: [
          {
            primary_name: "[REDACTED_NAME]架构笔记",
            member_names: ["[REDACTED_NAME]系统设计"],
            rationale: "均为 [REDACTED_NAME] 的同一主题。",
          },
        ],
      }),
    ]);
    const deps = await buildDeps({
      pendings: [
        pendingFixture("张三架构笔记", "run-test-1"),
        pendingFixture("张三系统设计", "run-test-1"),
      ],
      piiMode: "redact_and_restore",
      piiCustomName: "张三",
      callLlm: caller,
    });
    const added = await runCrossDocSynonymClustering(deps);
    expect(added).toBe(1);
    const outbound = lastMessages().find((m) => m.role === "user")?.content ?? "";
    expect(outbound).not.toContain("张三");
    expect(outbound).toContain("[REDACTED_NAME]");
    const clusters = deps.persistDeps.store.listSynonymClusters();
    expect(clusters).toHaveLength(1);
    expect(clusters[0]?.rationale).toContain("张三");
    expect(clusters[0]?.rationale).not.toContain("[REDACTED_NAME]");
    const piiAudits = deps.persistDeps.store
      .listRecentAuditLogs(10)
      .filter((row) => row.category === "pii_event");
    expect(piiAudits.some((row) => row.status === "ok")).toBe(true);
  });

  it("P0-1 回归：PiiGuard skip_document 命中敏感项时 0 次模型调用并记 skipped 审计", async () => {
    const { caller, callCount } = makeCaller([JSON.stringify({ clusters: [] })]);
    const deps = await buildDeps({
      pendings: [
        pendingFixture("张三架构笔记", "run-test-1"),
        pendingFixture("张三系统设计", "run-test-1"),
      ],
      piiMode: "skip_document",
      piiCustomName: "张三",
      callLlm: caller,
    });
    const added = await runCrossDocSynonymClustering(deps);
    expect(added).toBe(0);
    expect(callCount()).toBe(0);
    const piiAudits = deps.persistDeps.store
      .listRecentAuditLogs(10)
      .filter((row) => row.category === "pii_event");
    expect(piiAudits.some((row) => row.status === "skipped")).toBe(true);
  });

  it("P0-1 回归：独立 clustering 槽位未启用（slot.enabled=false）→ 0 次调用", async () => {
    const { caller, callCount } = makeCaller([JSON.stringify({ clusters: [] })]);
    const deps = await buildDeps({ callLlm: caller, slotEnabled: false });
    const added = await runCrossDocSynonymClustering(deps);
    expect(added).toBe(0);
    expect(callCount()).toBe(0);
  });
});
