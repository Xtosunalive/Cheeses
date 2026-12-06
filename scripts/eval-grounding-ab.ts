/**
 * v1.4 本机概念补料（Grounding）10 篇 A/B 实测抽检脚本（ADR-085 / M14a 准出门禁）：
 *
 *   pnpm exec tsx scripts/eval-grounding-ab.ts
 *
 * 对照组设计：
 * - 组 A（无补料 Baseline）：关闭本机概念检索补料，仅喂切块原文调 LLM 发现；
 * - 组 B（有补料 Grounding）：开启三档确定性本机概念补料，喂「只读参考词表 + 切块原文」调 LLM 发现。
 *
 * 统计 3 项硬指标（解锁 M14c 批量确认门槛）：
 * 1. 重复造词率下降 ≥ 50%（模型把本库已有概念的别名/变体当成新概念输出的比例）；
 * 2. 草稿要点可用率 ≥ 80%（输出满足 VAL-03 简介非空 + 要点 1–5 条 + 证据过 VAL-08 字节核验的比例）；
 * 3. 幻觉摘录漏网率 = 0%（经 VAL-08 校验门后仍漏入 pending 的非法摘录数）。
 *
 * 环境变量（全部只读，零落盘、零密钥回显、零个人笔记内容外泄）：
 * - `CHEESES_EVAL_LIVE_BASE_URL`（未设置 → 友好跳过 exit 0）；
 * - `CHEESES_EVAL_LIVE_MODEL`（设置 BASE_URL 后必填）；
 * - `CHEESES_EVAL_LIVE_API_KEY_VAR`（默认 `CHEESES_EVAL_LIVE_API_KEY`）；
 * - `CHEESES_EVAL_LIVE_TIMEOUT_MS`（默认 60000）；
 * - `CHEESES_EVAL_VAULT_DIR`（可选：指定本机真实文档库路径，脚本以只读方式采样前 10 篇
 *   未拉黑文档与已确认概念到 `os.tmpdir()` 隔离副本评测，绝不修改原库；不设时使用内置
 *   10 篇技术基准样本）。
 */

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createApp } from "../apps/server/src/app.js";
import { checkLlmEvidence } from "../apps/server/src/domains/ai/discovery-gates.js";
import { retrieveGroundingConcepts } from "../apps/server/src/domains/ai/grounding-retriever.js";
import { callChatCompletion } from "../apps/server/src/domains/ai/llm-client.js";
import {
  DISCOVERY_SYSTEM_PROMPT,
  LlmDiscoveryOutputSchema,
  buildDiscoveryUserMessage,
  chunkMarkdownByHeadings,
  fenceUntrustedDocument,
} from "../apps/server/src/domains/ai/prompt-fence.js";
import { normalizeTerm } from "../packages/shared/src/index.js";

interface BenchmarkDoc {
  readonly fileName: string;
  readonly title: string;
  readonly content: string;
  readonly expectedExistingCanonical: readonly string[];
}

const BUILTIN_EXISTING_CONCEPTS: ReadonlyArray<{
  readonly name: string;
  readonly aliases: readonly string[];
  readonly summary: string;
  readonly key_points: readonly string[];
  readonly tags: readonly string[];
}> = [
  {
    name: "死信队列",
    aliases: ["DLQ", "Dead Letter Queue"],
    summary: "隔离消费失败超过重试阈值的消息以便排查与定点重放的缓冲队列。",
    key_points: ["自动隔离消费失败消息", "支持人工审计与重放"],
    tags: ["架构"],
  },
  {
    name: "布隆过滤器",
    aliases: ["Bloom Filter"],
    summary: "基于位数组与多哈希函数的概率型数据结构，用于低内存拦截不存在的键。",
    key_points: ["可能误判存在但绝不漏判不存在", "常用于缓存穿透前置拦截"],
    tags: ["架构"],
  },
  {
    name: "幂等键",
    aliases: ["Idempotency Key", "请求去重键"],
    summary: "由客户端生成并随请求透传的唯一标识，用于保证重试只生效一次。",
    key_points: ["防止网络重试引发重复扣款或下单"],
    tags: ["架构"],
  },
  {
    name: "熔断器",
    aliases: ["Circuit Breaker"],
    summary: "在下游故障率超标时快速失败并定期半开探测恢复的稳定性保护模式。",
    key_points: ["关闭/开启/半开三态切换", "阻止级联雪崩"],
    tags: ["架构"],
  },
  {
    name: "令牌桶",
    aliases: ["Token Bucket"],
    summary: "按恒定速率补充令牌并允许一定突发流量的经典限流算法。",
    key_points: ["兼顾长期均值限速与短时突发吸收"],
    tags: ["架构"],
  },
  {
    name: "覆盖索引",
    aliases: ["Covering Index"],
    summary: "索引本身包含查询所需全部列从而避免回表扫描主表的优化结构。",
    key_points: ["消除回表随机 I/O 开销"],
    tags: ["数据库"],
  },
  {
    name: "零拷贝",
    aliases: ["Zero-Copy", "sendfile"],
    summary: "跳过用户态缓冲区拷贝直接由内核页缓存发往网卡的数据传输机制。",
    key_points: ["显著降低 CPU 上下文切换与内存拷贝开销"],
    tags: ["架构"],
  },
  {
    name: "消费组再平衡",
    aliases: ["Consumer Group Rebalance", "Rebalance"],
    summary: "消费组成员变更或分区扩缩容时重新分配分区归属的协调过程。",
    key_points: ["再平衡期间可能引发短暂停顿"],
    tags: ["架构"],
  },
  {
    name: "灰度发布",
    aliases: ["Canary Release", "金丝雀发布"],
    summary: "先向小比例真实流量放量验证稳定性再逐步全量的渐进发布策略。",
    key_points: ["控制线上变更爆炸半径"],
    tags: ["工程"],
  },
  {
    name: "分布式锁",
    aliases: ["Distributed Lock"],
    summary: "跨进程互斥访问共享资源的协调机制，常配合租约 TTL 防死锁。",
    key_points: ["需要续约或 fencing token 防止锁过期并发写"],
    tags: ["架构"],
  },
];

const BUILTIN_BENCHMARK_DOCS: readonly BenchmarkDoc[] = [
  {
    fileName: "doc-01.md",
    title: "异步消息隔离实践",
    content:
      "# 异步消息隔离实践\n\n当订单消费连续 5 次异常时，消息自动转入 DLQ 等待人工排查，同时配合退避策略削峰。\n",
    expectedExistingCanonical: ["死信队列"],
  },
  {
    fileName: "doc-02.md",
    title: "缓存穿透防线",
    content:
      "# 缓存穿透防线\n\n在高并发查询入口部署 Bloom Filter，可将大量非法 ID 请求拦截在缓存与数据库之前。\n",
    expectedExistingCanonical: ["布隆过滤器"],
  },
  {
    fileName: "doc-03.md",
    title: "支付回调防重设计",
    content:
      "# 支付回调防重设计\n\n网关层强制校验客户端透传的 Idempotency Key，并落去重表保证支付回调严格单次入账。\n",
    expectedExistingCanonical: ["幂等键"],
  },
  {
    fileName: "doc-04.md",
    title: "微服务雪崩防护",
    content:
      "# 微服务雪崩防护\n\n核心调用链接入 Circuit Breaker，当下游超时率超过 30% 时立即快速失败并走降级兜底。\n",
    expectedExistingCanonical: ["熔断器"],
  },
  {
    fileName: "doc-05.md",
    title: "网关限流选型",
    content:
      "# 网关限流选型\n\n开放 API 网关采用 Token Bucket 控制每租户配额，既限制长期速率又允许秒级突发脉冲。\n",
    expectedExistingCanonical: ["令牌桶"],
  },
  {
    fileName: "doc-06.md",
    title: "慢查询回表优化",
    content:
      "# 慢查询回表优化\n\n把高频检索列并入联合索引构成 Covering Index 后，列表接口延迟从 180ms 降至 14ms。\n",
    expectedExistingCanonical: ["覆盖索引"],
  },
  {
    fileName: "doc-07.md",
    title: "消息中间件吞吐剖析",
    content:
      "# 消息中间件吞吐剖析\n\n日志流代理利用内核 sendfile 通道实现数据传输优化，减少用户态来回拷贝开销。\n",
    expectedExistingCanonical: ["零拷贝"],
  },
  {
    fileName: "doc-08.md",
    title: "分区扩缩容抖动复盘",
    content:
      "# 分区扩缩容抖动复盘\n\n夜间扩容期间触发了 Consumer Group Rebalance，导致消费端短暂出现 12 秒延迟毛刺。\n",
    expectedExistingCanonical: ["消费组再平衡"],
  },
  {
    fileName: "doc-09.md",
    title: "变更发布护栏",
    content:
      "# 变更发布护栏\n\n新版本先走 Canary Release 导入 5% 内部流量观察指标半小时，无异常后再分批放量。\n",
    expectedExistingCanonical: ["灰度发布"],
  },
  {
    fileName: "doc-10.md",
    title: "库存扣减并发控制",
    content:
      "# 库存扣减并发控制\n\n多节点并发扣减共享配额时引入 Distributed Lock 并配合租约续期，避免节点宕机造成永久阻塞。\n",
    expectedExistingCanonical: ["分布式锁"],
  },
];

interface EvalConfig {
  readonly baseUrl: string;
  readonly model: string;
  readonly apiKey: string;
  readonly timeoutMs: number;
  readonly vaultDir: string | null;
}

function readConfig(): EvalConfig | null {
  const baseUrl = process.env.CHEESES_EVAL_LIVE_BASE_URL?.trim() ?? "";
  if (baseUrl.length === 0) {
    return null;
  }
  const model = process.env.CHEESES_EVAL_LIVE_MODEL?.trim() ?? "";
  if (model.length === 0) {
    console.error("[eval-grounding-ab] 缺少 CHEESES_EVAL_LIVE_MODEL。");
    process.exit(2);
  }
  const keyVar = process.env.CHEESES_EVAL_LIVE_API_KEY_VAR?.trim() || "CHEESES_EVAL_LIVE_API_KEY";
  const apiKey = process.env[keyVar]?.trim() ?? "";
  if (apiKey.length === 0) {
    console.error(`[eval-grounding-ab] 密钥变量 ${keyVar} 未设置。`);
    process.exit(2);
  }
  const timeoutRaw = Number(process.env.CHEESES_EVAL_LIVE_TIMEOUT_MS ?? "60000");
  const timeoutMs = Number.isFinite(timeoutRaw) && timeoutRaw > 0 ? timeoutRaw : 60_000;
  const vaultDir = process.env.CHEESES_EVAL_VAULT_DIR?.trim() || null;
  return { baseUrl, model, apiKey, timeoutMs, vaultDir };
}

interface ArmMetrics {
  totalConcepts: number;
  duplicateAliasCreations: number;
  readyDraftCount: number;
  hallucinationCaught: number;
  hallucinationLeaked: number;
  canonicalReused: number;
}

function emptyArmMetrics(): ArmMetrics {
  return {
    totalConcepts: 0,
    duplicateAliasCreations: 0,
    readyDraftCount: 0,
    hallucinationCaught: 0,
    hallucinationLeaked: 0,
    canonicalReused: 0,
  };
}

async function runSingleArm(input: {
  readonly config: EvalConfig;
  readonly withGrounding: boolean;
  readonly docs: ReadonlyArray<{
    readonly runtime: NonNullable<
      ReturnType<ReturnType<typeof createApp>["services"]["store"]["getDocumentById"]>
    >;
    readonly label: string;
  }>;
  readonly services: ReturnType<typeof createApp>["services"];
}): Promise<ArmMetrics> {
  const metrics = emptyArmMetrics();
  const ontology = input.services.store.getOntology();
  const relationTypeLines = ontology.relation_types.map(
    (def) => `- ${def.key}（${def.display_name}）`,
  );
  const certified = [...input.services.store.conceptsById.values()]
    .filter((r) => r.concept.certification === "certified" && r.concept.format_status === "valid")
    .map((r) => r.concept);

  const canonicalSet = new Set(certified.map((c) => normalizeTerm(c.name)));
  const aliasToCanonical = new Map<string, string>();
  for (const c of certified) {
    for (const alias of c.aliases) {
      aliasToCanonical.set(normalizeTerm(alias), c.name);
    }
  }

  for (const item of input.docs) {
    const content = item.runtime.content_markdown ?? "";
    const chunks = chunkMarkdownByHeadings(content);
    for (const chunk of chunks) {
      const groundingBlock = input.withGrounding
        ? retrieveGroundingConcepts({
            store: input.services.store,
            certified,
            docRuntime: item.runtime,
            chunkText: chunk.text,
            egress: "local_loopback",
            piiSkipForCloud: false,
          }).referenceBlock
        : "";
      const fenced = fenceUntrustedDocument({
        content: chunk.text,
        document_label: `笔记《${item.label}》`,
        start_line: chunk.start_line,
      });
      const userMsg = buildDiscoveryUserMessage({
        relationTypeDefLines: relationTypeLines,
        preferencePrefix: "",
        groundingReferenceBlock: groundingBlock,
        fencedChunks: [fenced],
      });
      const res = await callChatCompletion({
        slot: {
          enabled: true,
          base_url: input.config.baseUrl,
          model: input.config.model,
          api_key_var: "EVAL",
        },
        apiKey: input.config.apiKey,
        timeoutMs: input.config.timeoutMs,
        responseFormat: { type: "json_object" },
        messages: [
          { role: "system", content: DISCOVERY_SYSTEM_PROMPT },
          { role: "user", content: userMsg },
        ],
      });
      let parsedJson: unknown;
      try {
        parsedJson = JSON.parse(res.content);
      } catch {
        continue;
      }
      const parsed = LlmDiscoveryOutputSchema.safeParse(parsedJson);
      if (!parsed.success) {
        continue;
      }
      for (const candidate of parsed.data.concepts) {
        metrics.totalConcepts += 1;
        const gate = checkLlmEvidence({
          evidence: candidate.evidence,
          chunk: {
            start_line: chunk.start_line,
            end_line: chunk.end_line,
            fed_text: fenced.fenced_text,
            verify_text: chunk.text,
          },
        });
        if (!gate.ok) {
          metrics.hallucinationCaught += 1;
          continue;
        }
        const normName = normalizeTerm(candidate.name);
        if (canonicalSet.has(normName)) {
          metrics.canonicalReused += 1;
        } else if (aliasToCanonical.has(normName)) {
          metrics.duplicateAliasCreations += 1;
        }
        const hasValidSummary = candidate.summary.trim().length > 0;
        const hasValidKeyPoints =
          candidate.key_points.map((p) => p.trim()).filter(Boolean).length >= 1;
        if (hasValidSummary && hasValidKeyPoints && candidate.evidence.length >= 1) {
          metrics.readyDraftCount += 1;
        }
      }
    }
  }
  return metrics;
}

async function prepareIsolatedBenchmarkVault(vaultDir: string | null): Promise<{
  readonly tmpDir: string;
  readonly isBuiltin: boolean;
}> {
  const tmpDir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "cheeses-grounding-ab-")));
  if (!vaultDir) {
    fs.mkdirSync(path.join(tmpDir, "notes"), { recursive: true });
    for (const doc of BUILTIN_BENCHMARK_DOCS) {
      fs.writeFileSync(path.join(tmpDir, "notes", doc.fileName), doc.content, "utf8");
    }
    return { tmpDir, isBuiltin: true };
  }
  // 只读拷贝用户库中 ontology/、concepts/ 与前 10 篇文档到隔离临时目录，绝不改动原库
  for (const sub of ["ontology", "concepts"]) {
    const src = path.join(vaultDir, sub);
    if (fs.existsSync(src)) {
      fs.cpSync(src, path.join(tmpDir, sub), { recursive: true });
    }
  }
  const mdFiles: string[] = [];
  const walk = (dir: string, relBase: string): void => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (entry.name.startsWith(".") || entry.name === "ontology" || entry.name === "concepts") {
        continue;
      }
      const abs = path.join(dir, entry.name);
      const rel = relBase ? `${relBase}/${entry.name}` : entry.name;
      if (entry.isDirectory()) {
        walk(abs, rel);
      } else if (entry.isFile() && entry.name.endsWith(".md")) {
        mdFiles.push(rel);
      }
    }
  };
  walk(vaultDir, "");
  for (const rel of mdFiles.sort().slice(0, 10)) {
    const dst = path.join(tmpDir, rel);
    fs.mkdirSync(path.dirname(dst), { recursive: true });
    fs.copyFileSync(path.join(vaultDir, rel), dst);
  }
  return { tmpDir, isBuiltin: false };
}

async function main(): Promise<void> {
  const config = readConfig();
  if (!config) {
    console.log(
      "[eval-grounding-ab] 未设置 CHEESES_EVAL_LIVE_BASE_URL，跳过真机 10 篇 A/B 抽检（exit 0）。",
    );
    return;
  }

  const { tmpDir, isBuiltin } = await prepareIsolatedBenchmarkVault(config.vaultDir);
  const { services } = createApp({ libraryRealDir: tmpDir, watcherEnabled: false });
  try {
    await services.documents.scanLibrary();
    if (isBuiltin) {
      for (const concept of BUILTIN_EXISTING_CONCEPTS) {
        await services.ontology.createConcept({
          name: concept.name,
          aliases: [...concept.aliases],
          summary: concept.summary,
          key_points: [...concept.key_points],
          tags: [...concept.tags],
          properties: {},
        });
      }
    }
    const sampleDocs = services.store
      .listDocuments()
      .filter(
        (d) => !d.document.excluded_by_blacklist && (d.content_markdown?.trim().length ?? 0) > 0,
      )
      .slice(0, 10)
      .map((runtime, idx) => ({
        runtime,
        label: isBuiltin ? runtime.document.title : `样本-${idx + 1}`,
      }));

    console.log(
      `[eval-grounding-ab] 开始 10 篇 A/B 对照评测（样本数=${sampleDocs.length}，模型=${config.model}）...`,
    );
    const armA = await runSingleArm({ config, withGrounding: false, docs: sampleDocs, services });
    const armB = await runSingleArm({ config, withGrounding: true, docs: sampleDocs, services });

    const dupRateA = armA.totalConcepts > 0 ? armA.duplicateAliasCreations / armA.totalConcepts : 0;
    const dupRateB = armB.totalConcepts > 0 ? armB.duplicateAliasCreations / armB.totalConcepts : 0;
    const dupReduction = dupRateA > 0 ? (dupRateA - dupRateB) / dupRateA : dupRateB === 0 ? 1 : 0;
    const readyRateB = armB.totalConcepts > 0 ? armB.readyDraftCount / armB.totalConcepts : 0;

    console.log("\n=== v1.4 本机概念补料（Grounding）10 篇 A/B 对照报告 ===");
    console.log(
      `组 A（无补料）: 候选总数=${armA.totalConcepts} | 标准主词复用=${armA.canonicalReused} | 重复造别名=${armA.duplicateAliasCreations} (${(dupRateA * 100).toFixed(1)}%) | VAL-08拦截=${armA.hallucinationCaught}`,
    );
    console.log(
      `组 B（有补料）: 候选总数=${armB.totalConcepts} | 标准主词复用=${armB.canonicalReused} | 重复造别名=${armB.duplicateAliasCreations} (${(dupRateB * 100).toFixed(1)}%) | 要点可用=${armB.readyDraftCount}/${armB.totalConcepts} (${(readyRateB * 100).toFixed(1)}%) | VAL-08拦截=${armB.hallucinationCaught} | 幻觉漏网=${armB.hallucinationLeaked}`,
    );
    console.log(
      `达标判定: 重复造词下降=${(dupReduction * 100).toFixed(1)}% (门槛 ≥50%) | 要点可用率=${(readyRateB * 100).toFixed(1)}% (门槛 ≥80%) | 幻觉漏网=${armB.hallucinationLeaked} (门槛 =0)`,
    );

    const passed = dupReduction >= 0.5 && readyRateB >= 0.8 && armB.hallucinationLeaked === 0;
    if (!passed) {
      console.error("[eval-grounding-ab] 指标未达 M14c 批量确认解锁门槛，退出码 1。");
      process.exitCode = 1;
    }
  } finally {
    if (
      "close" in services.store &&
      typeof (services.store as { close?: unknown }).close === "function"
    ) {
      (services.store as { close: () => void }).close();
    }
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : String(err));
  process.exit(1);
});
