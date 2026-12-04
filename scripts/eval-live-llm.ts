/**
 * M10 可选真机模型冒烟脚本（`scripts/eval-live-llm.ts`，独立 `tsx` 运行，
 * 绝不进入默认 `pnpm test` / vitest 收集）：
 *
 *   pnpm exec tsx scripts/eval-live-llm.ts
 *
 * 流程：读内置离线样本集（全部为虚构/通用技术词，零真实个人内容）→ 调用 env 配置的
 * OpenAI-Compatible 真实端点做「问题 → 概念抽取」→ 计算概念缺失率（期望概念未被
 * 模型抽出的比例，含模型回包不可解析视为全缺）→ **缺失率 > 5% 直接报错并拒绝输出
 * 结论（非零退出）**；未配置端点时友好跳过（exit 0）。
 *
 * 环境变量（全部只读，脚本零落盘、零密钥回显）：
 * - `CHEESES_EVAL_LIVE_BASE_URL`（未设置 → 友好跳过）；
 * - `CHEESES_EVAL_LIVE_MODEL`（设置 BASE_URL 后必填）；
 * - `CHEESES_EVAL_LIVE_API_KEY_VAR`：承载密钥的 env 变量名（默认
 *   `CHEESES_EVAL_LIVE_API_KEY`；脚本只读该变量的值放进 Authorization 头，
 *   绝不打印密钥）；
 * - `CHEESES_EVAL_LIVE_TIMEOUT_MS`（默认 60000；智谱 bigmodel.cn 自动关深度思考防超时）。
 */

const SAMPLES: ReadonlyArray<{ readonly question: string; readonly expect: readonly string[] }> = [
  {
    question: "Apache Kafka 为什么依赖磁盘顺序写而不是内存缓冲来保证吞吐？",
    expect: ["Apache Kafka", "顺序写"],
  },
  { question: "Redis 缓存穿透与缓存击穿的区别是什么？", expect: ["Redis", "缓存穿透", "缓存击穿"] },
  { question: "JWT 由哪三部分组成，签名密钥在其中起什么作用？", expect: ["JWT", "签名密钥"] },
  { question: "死信队列在消息系统中承担什么职责？", expect: ["死信队列"] },
  { question: "数据库连接池为什么能降低建连开销？", expect: ["连接池"] },
  { question: "幂等性设计在支付回调场景如何落地？", expect: ["幂等性"] },
  { question: "读写分离与主从复制如何配合提升数据库读能力？", expect: ["读写分离", "主从复制"] },
  { question: "布隆过滤器为什么能用于缓存穿透的前置拦截？", expect: ["布隆过滤器"] },
  { question: "TTL 过期策略在分布式锁里起什么作用？", expect: ["TTL", "分布式锁"] },
  { question: "限流算法中令牌桶与漏桶的差异是什么？", expect: ["令牌桶", "漏桶"] },
  { question: "CAP 定理在网络分区下如何约束一致性模型选择？", expect: ["CAP"] },
  { question: "Grafana 与 Prometheus 如何组合完成指标可视化？", expect: ["Grafana", "Prometheus"] },
  { question: "零拷贝技术为什么能减少 Kafka 消费端的开销？", expect: ["零拷贝"] },
  { question: "消费组再平衡在扩缩容分区时会发生什么？", expect: ["消费组", "再平衡"] },
  { question: "幂等键与去重表如何防止重复下单？", expect: ["幂等键", "去重表"] },
  { question: "数据库索引的覆盖查询为什么能回表次数降低？", expect: ["覆盖索引", "回表"] },
  { question: "熔断器模式在服务雪崩时如何保护调用方？", expect: ["熔断器"] },
  { question: "消息队列的削峰填谷适合什么业务形态？", expect: ["消息队列", "削峰填谷"] },
  { question: "灰度发布与金丝雀发布在流量切分上的差异？", expect: ["灰度发布", "金丝雀发布"] },
  { question: "反向代理与负载均衡在网关层如何分工？", expect: ["反向代理", "负载均衡"] },
];

const MISSING_RATE_THRESHOLD = 0.05;

interface EvalLiveConfig {
  readonly baseUrl: string;
  readonly model: string;
  readonly apiKey: string;
  readonly timeoutMs: number;
}

function readConfig(): EvalLiveConfig | null {
  const baseUrl = process.env.CHEESES_EVAL_LIVE_BASE_URL?.trim() ?? "";
  if (baseUrl.length === 0) {
    return null;
  }
  const model = process.env.CHEESES_EVAL_LIVE_MODEL?.trim() ?? "";
  if (model.length === 0) {
    console.error(
      "[eval-live-llm] 已设置 CHEESES_EVAL_LIVE_BASE_URL 但缺少 CHEESES_EVAL_LIVE_MODEL，无法执行真机冒烟。",
    );
    process.exit(2);
  }
  const keyVar = process.env.CHEESES_EVAL_LIVE_API_KEY_VAR?.trim() || "CHEESES_EVAL_LIVE_API_KEY";
  const apiKey = process.env[keyVar]?.trim() ?? "";
  if (apiKey.length === 0) {
    console.error(
      `[eval-live-llm] 密钥环境变量 ${keyVar} 未设置（脚本只读取该变量，绝不内联密钥），无法执行真机冒烟。`,
    );
    process.exit(2);
  }
  const timeoutRaw = Number(process.env.CHEESES_EVAL_LIVE_TIMEOUT_MS ?? "60000");
  const timeoutMs = Number.isFinite(timeoutRaw) && timeoutRaw > 0 ? timeoutRaw : 60_000;
  return { baseUrl, model, apiKey, timeoutMs };
}

function isZhipuEndpoint(baseUrl: string): boolean {
  try {
    return /(^|\.)bigmodel\.cn$/i.test(new URL(baseUrl).hostname);
  } catch {
    return false;
  }
}

/** 剥掉可能存在的 Markdown 围栏并解析模型回包 JSON（解析失败返回 null，计为全缺）。 */
function parseConceptList(content: string): string[] | null {
  const stripped = content
    .replace(/^```(?:json)?\s*/i, "")
    .replace(/```\s*$/i, "")
    .trim();
  try {
    const parsed = JSON.parse(stripped) as { concepts?: unknown };
    if (!Array.isArray(parsed.concepts)) {
      return null;
    }
    return parsed.concepts.filter((item): item is string => typeof item === "string");
  } catch {
    return null;
  }
}

async function askConcepts(config: EvalLiveConfig, question: string): Promise<string[] | null> {
  const res = await fetch(`${config.baseUrl.replace(/\/$/, "")}/chat/completions`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      authorization: `Bearer ${config.apiKey}`,
    },
    body: JSON.stringify({
      model: config.model,
      temperature: 0,
      ...(isZhipuEndpoint(config.baseUrl) ? { thinking: { type: "disabled" } } : {}),
      messages: [
        {
          role: "system",
          content:
            "你是知识库概念抽取器。从用户问题中抽取它所涉及的知识概念词（原样保留问题中的术语写法），" +
            '只输出 JSON：{"concepts": ["概念1", "概念2"]}。不要输出任何其他文字。',
        },
        { role: "user", content: question },
      ],
    }),
    signal: AbortSignal.timeout(config.timeoutMs),
  });
  if (!res.ok) {
    throw new Error(`真机端点返回 HTTP ${res.status}（model=${config.model}）`);
  }
  const payload = (await res.json()) as {
    choices?: Array<{ message?: { content?: unknown } }>;
  };
  const content = payload.choices?.[0]?.message?.content;
  if (typeof content !== "string") {
    return null;
  }
  return parseConceptList(content);
}

async function main(): Promise<void> {
  const config = readConfig();
  if (config === null) {
    console.log(
      "[eval-live-llm] 未配置 CHEESES_EVAL_LIVE_BASE_URL，按约定友好跳过真机模型冒烟（exit 0）。" +
        "配置端点后运行：pnpm exec tsx scripts/eval-live-llm.ts",
    );
    return;
  }

  console.log(
    `[eval-live-llm] 开始真机冒烟：endpoint=${config.baseUrl} model=${config.model} samples=${SAMPLES.length}（密钥不回显）`,
  );

  let totalExpected = 0;
  let totalMissing = 0;
  const missingBySample: string[] = [];

  for (const sample of SAMPLES) {
    let concepts: string[] | null;
    try {
      concepts = await askConcepts(config, sample.question);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      console.error(`[eval-live-llm] 真机端点调用失败：${message}（样本: ${sample.question}）`);
      process.exit(2);
    }
    const haystack = (concepts ?? []).join("\n").toLowerCase();
    const missing = sample.expect.filter((expected) => !haystack.includes(expected.toLowerCase()));
    totalExpected += sample.expect.length;
    totalMissing += missing.length;
    if (missing.length > 0) {
      missingBySample.push(`${sample.question} → 缺失: ${missing.join("、")}`);
    }
  }

  const missingRate = totalExpected === 0 ? 0 : totalMissing / totalExpected;
  if (missingRate > MISSING_RATE_THRESHOLD) {
    console.error(
      `[eval-live-llm] 概念缺失率 ${(missingRate * 100).toFixed(2)}% 超过阈值 ${MISSING_RATE_THRESHOLD * 100}%` +
        `（缺失 ${totalMissing}/${totalExpected}），拒绝输出结论，直接失败。`,
    );
    for (const line of missingBySample) {
      console.error(`  - ${line}`);
    }
    process.exit(1);
  }

  console.log(
    `[eval-live-llm] 真机冒烟通过：概念缺失率 ${(missingRate * 100).toFixed(2)}%` +
      `（缺失 ${totalMissing}/${totalExpected}，阈值 ${MISSING_RATE_THRESHOLD * 100}%），样本 ${SAMPLES.length} 条。`,
  );
  if (missingBySample.length > 0) {
    console.log("[eval-live-llm] 阈值内缺失明细：");
    for (const line of missingBySample) {
      console.log(`  - ${line}`);
    }
  }
}

main().catch((err: unknown) => {
  const message = err instanceof Error ? err.message : String(err);
  console.error(`[eval-live-llm] 冒烟脚本异常退出: ${message}`);
  process.exit(2);
});
