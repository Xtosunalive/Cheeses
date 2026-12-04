import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { Concept, OntologyFile, PendingConcept } from "@cheeses/shared";
import { afterEach, describe, expect, it } from "vitest";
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
    suggested_domain_id: "",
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

function certifiedFixture(id: string, name: string): Concept {
  return {
    id,
    domain_ids: ["d0000001-0000-4000-8000-000000000001"],
    name,
    aliases: [],
    summary: "",
    key_points: [],
    properties: {},
    tags: [],
    evidence: [],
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
  readonly callLlm: DiscoveryLlmCaller;
  readonly documentCount?: number;
  readonly runId?: string;
  readonly pendings?: readonly PendingConcept[];
}): Promise<CrossDocClusteringDeps> {
  const vault = createTempVault();
  const { services } = createApp({ libraryRealDir: vault, watcherEnabled: false });
  const runId = input.runId ?? "run-test-1";
  for (const pending of input.pendings ?? [
    pendingFixture("JWT", runId),
    pendingFixture("JSON Web Token", runId),
  ]) {
    services.store.upsertPendingConcept(pending);
  }
  const ontology = services.store.getOntology();
  const prefs = ontology.ai_preferences;
  const effectiveOntology: OntologyFile = input.ontology ?? {
    ...ontology,
    ai_preferences: {
      enable_synonym_clustering: true,
      enable_relation_candidates: prefs?.enable_relation_candidates ?? true,
      discovery_prompt_prefix: prefs?.discovery_prompt_prefix ?? "",
      wiki_prompt_prefix: prefs?.wiki_prompt_prefix ?? "",
    },
  };
  return {
    slot: {
      task: "clustering",
      base_url: "https://api.example.com/v1",
      model: "mock-model",
      api_key_var: "CHEESES_TEST_FAKE_KEY",
      api_key_configured: true,
      enabled: true,
    },
    apiKey: "k",
    ontology: effectiveOntology,
    certified: input.certified ?? [],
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
});
