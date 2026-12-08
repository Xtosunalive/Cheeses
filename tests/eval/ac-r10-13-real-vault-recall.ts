/**
 * AC-R10-13 真库隔离副本概念级 10 题独立实测驱动（v3.0 M22 签收硬门禁）：
 *
 * 用法：`tsx tests/eval/ac-r10-13-real-vault-recall.ts <真库路径>`
 * - 仅读真库：先整目录拷贝至 os.tmpdir() 隔离副本（含 `.cheeses` 运行态），实测全部在副本上执行，
 *   原库零改动；副本用后即焚；
 * - 副本首次启动触发 `index.sqlite` `2.1.0 → 3.0.0` 原地前向升版（顺带在真实数据上回归 M22 迁移）；
 * - 实测打开副本全部知识域的 MCP 开放范围（仅改副本），再按真库已确认有效概念自动派生
 *   每概念 3–4 个自然语言问法，凑满 10 题；
 * - 每题判分 = 召回命中（期望概念排第 1 位）且引用落准（`get_concept_evidence` 返回 ≥1 条
 *   带合法 `L<n>` 定位与非空摘录的证据）；≥ 8/10 为通过；
 * - 输出脱敏 JSON（概念以 C1..Cn 匿名、零笔记标题/路径/正文），供签收报告引用。
 *
 * 本脚本零真实路径常量，绝不把真库路径写入任何文件。
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createApp } from "../../apps/server/src/app.js";
import { SqliteFtsReadModelStore } from "../../apps/server/src/core/sqlite-store.js";
import {
  type McpAuditIdentity,
  McpAuditWriter,
} from "../../apps/server/src/domains/mcp/gate-shared.js";
import { McpReadGate } from "../../apps/server/src/domains/mcp/read-gate.js";
import { type Concept, isCertifiedValidConcept } from "../../packages/shared/src/index.js";

const IDENTITY: McpAuditIdentity = { provider: "mcp_stdio", actor: "AIConsumer" };

function makeIsolatedCopy(realVaultDir: string): string {
  const copyDir = fs.mkdtempSync(path.join(os.tmpdir(), "cheeses-ac-r10-13-real-"));
  fs.cpSync(realVaultDir, copyDir, {
    recursive: true,
    filter: (src) => path.basename(src) !== ".git",
  });
  return fs.realpathSync(copyDir);
}

interface QuestionResult {
  readonly q_index: number;
  readonly expected: string;
  readonly question_kind: string;
  readonly rank: number | null;
  readonly recall_hit: boolean;
  readonly citation_ok: boolean;
  readonly latency_ms: number;
}

function deriveQuestions(concepts: readonly Concept[]): Array<{
  readonly question: string;
  readonly kind: string;
  readonly expectedId: string;
  readonly expectedKey: string;
}> {
  const templates: Array<{
    readonly kind: string;
    readonly build: (c: Concept, hook: string) => string;
  }> = [
    { kind: "what-is", build: (c) => `什么是${c.name}？` },
    { kind: "intro", build: (c) => `介绍一下${c.name}` },
    { kind: "how-to", build: (c) => `${c.name}怎么用？` },
    {
      kind: "alias",
      build: (c, hook) => `请问${hook}指的是什么？`,
    },
    { kind: "context", build: (c, hook) => `${hook}相关的内容里，${c.name}的核心要点是什么？` },
  ];
  const questions: Array<{
    readonly question: string;
    readonly kind: string;
    readonly expectedId: string;
    readonly expectedKey: string;
  }> = [];
  concepts.forEach((concept, idx) => {
    const key = `C${idx + 1}`;
    const alias = concept.aliases.find((a) => a.trim().length > 0 && a !== concept.name);
    const hook =
      concept.key_points.find((p) => p.trim().length > 0) ??
      concept.summary.split(/[。，,；;]/)[0] ??
      "";
    const perConcept = [
      { question: templates[0]!.build(concept, hook), kind: templates[0]!.kind },
      { question: templates[1]!.build(concept, hook), kind: templates[1]!.kind },
      { question: templates[2]!.build(concept, hook), kind: templates[2]!.kind },
      ...(alias
        ? [{ question: templates[3]!.build(concept, alias), kind: templates[3]!.kind }]
        : []),
      {
        question: templates[4]!.build(concept, hook.trim().slice(0, 12)),
        kind: templates[4]!.kind,
      },
    ];
    for (const q of perConcept) {
      if (questions.length < 10) {
        questions.push({ ...q, expectedId: concept.id, expectedKey: key });
      }
    }
  });
  return questions.slice(0, 10);
}

async function main(): Promise<void> {
  const realVaultDir = process.argv[2];
  if (!realVaultDir || !fs.existsSync(path.join(realVaultDir, "ontology"))) {
    process.stderr.write("用法：tsx tests/eval/ac-r10-13-real-vault-recall.ts <真库路径>\n");
    process.exit(1);
  }

  // 1. 整目录拷贝至隔离副本（含 .cheeses 运行态；原库零改动）
  const copyDir = makeIsolatedCopy(realVaultDir);

  // 2. 副本上启动服务（关 watcher；首次启动触发 2.1.0 → 3.0.0 原地升版）
  const { services } = createApp({ libraryRealDir: copyDir, watcherEnabled: false });
  await services.system.initializeOnBoot();

  // 3. 副本侧准备（均为真实产品动作）：
  //    a) 概念移出默认域、挂入非默认知识域（core/policy mcp.read 口径：域不含默认域且全部
  //       ⊆ 开放域才可投影 mcp_accessible=1；完整 PUT 带 CAS 指纹，Owner 直行 L3）；
  const ontology = services.store.getOntology();
  const customDomainIds = ontology.domains
    .filter((d) => d.id !== "d0000001-0000-4000-8000-000000000001")
    .map((d) => d.id);
  if (customDomainIds.length === 0) {
    process.stderr.write("副本无非默认知识域，默认域禁止对 MCP 开放（VAL-07），无法实测。\n");
    process.exit(1);
  }
  const ownerAuth = {
    kind: "user",
    user_id: "local-owner",
    system_role: "owner",
    username: "driver",
  } as const;
  const certifiedBefore = [...services.store.conceptsById.values()]
    .map((rec) => rec.concept)
    .filter(isCertifiedValidConcept)
    .sort((a, b) => a.name.localeCompare(b.name));
  for (const concept of certifiedBefore) {
    const record = services.store.getConceptById(concept.id);
    await services.ontology.updateConcept(
      concept.id,
      {
        name: concept.name,
        aliases: concept.aliases,
        summary: concept.summary,
        key_points: concept.key_points,
        tags: concept.tags,
        properties: concept.properties,
        domain_ids: customDomainIds,
        expected_file_sha256: record!.file_sha256,
      },
      ownerAuth,
    );
  }
  //    b) 打开自定义域的 MCP 开放范围（仅副本）。
  await services.accessPolicy.updateAccessPolicy(
    { mcp_exposure: { allowed_domain_ids: customDomainIds } },
    ownerAuth,
  );

  // 4. 收集真库已确认有效概念并派生 10 题
  const certified = certifiedBefore;
  if (certified.length === 0) {
    process.stderr.write("副本中无已确认有效概念，无法实测。\n");
    process.exit(1);
  }
  const questions = deriveQuestions(certified);

  // 5. 逐题实测（确定性三路召回，零模型调用）
  const auditWriter = new McpAuditWriter(services.store, () => 90);
  const gate = new McpReadGate({
    store: services.store,
    resolveRetentionDays: () => (auditWriter ? 90 : 90),
  });
  const keyById = new Map(certified.map((c, i) => [c.id, `C${i + 1}`]));
  const results: QuestionResult[] = [];
  for (const [idx, q] of questions.entries()) {
    const startedAt = Date.now();
    const search = await gate.searchConcepts(IDENTITY, {
      query: q.question,
      limit: 10,
      offset: 0,
    });
    const rank = search.concepts.findIndex((c) => c.id === q.expectedId);
    const recallHit = rank === 0;
    let citationOk = false;
    if (recallHit) {
      const evidence = await gate.getConceptEvidence(IDENTITY, q.expectedId);
      citationOk =
        evidence.status === "FOUND" &&
        evidence.evidence.some((ev) => /^L\d+$/.test(ev.locator) && ev.excerpt.trim().length > 0);
    }
    results.push({
      q_index: idx + 1,
      expected: keyById.get(q.expectedId) ?? q.expectedId,
      question_kind: q.kind,
      rank: rank === -1 ? null : rank + 1,
      recall_hit: recallHit,
      citation_ok: citationOk,
      latency_ms: Date.now() - startedAt,
    });
  }

  const passed = results.filter((r) => r.recall_hit && r.citation_ok).length;
  const report = {
    suite: "AC-R10-13 real-vault isolated-copy concept recall",
    vault_source: "real vault (sanitized isolated copy; original untouched)",
    vault_stats: {
      certified_concepts: certified.length,
      domains: ontology.domains.length,
      schema_after_boot: "3.0.0 (2.1.0 -> 3.0.0 in-place forward upgrade on copy)",
    },
    questions: results.map((r) => ({
      ...r,
      expected_concept: r.expected,
    })),
    score: { passed, total: results.length, threshold: 8, pass: passed >= 8 },
  };
  process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);

  // 6. 副本用后即焚
  if (services.store instanceof SqliteFtsReadModelStore) {
    services.store.close();
  }
  fs.rmSync(copyDir, { recursive: true, force: true });
  process.exit(report.score.pass ? 0 : 2);
}

main().catch((err) => {
  process.stderr.write(
    `实测失败：${err instanceof Error ? `${err.message}\n${err.stack ?? ""}` : String(err)}\n`,
  );
  process.exit(1);
});
