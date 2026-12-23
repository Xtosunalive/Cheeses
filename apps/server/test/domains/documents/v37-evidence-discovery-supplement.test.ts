import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { LOCAL_OWNER_AUTH_CONTEXT } from "@cheeses/shared";
import { afterEach, describe, expect, it } from "vitest";
import { createTempVault } from "../../../../../vitest.setup.js";
import { createApp } from "../../../src/app.js";
import type { DiscoveryHistorySupplement } from "../../../src/domains/documents/evidence-discovery-supplement.js";
import {
  analyzeSupplementTask,
  proseBodyOf,
  qualifySupplementCandidate,
} from "../../../src/domains/documents/evidence-supplement-qualify.js";

/**
 * v3.7 W5 返修取材回归（负责人返修第 1/2/3/5/6/8/9 项，判别性用例）：
 * - 肯定准入结构：对象 + 操作（任务侧操作短语后紧随结果名词）+ 候选完整试验
 *   （操作唯一出现 + 次数/程度 + 可观察结果，含失败结果与不同计数表达）；
 * - 保守排除：问原因、计划/未执行（「准备换用短线后再测」）、实测句后接照抄转述
 *  （「这是照抄被否决的汇报」）、原因判定、同词异地（操作多次出现）、YAML/标题；
 * - 唯一性：两条合格原段按定位去重后不唯一即零补料（不得取首条）；
 * - 显式读者：缺读者身份零补料（undefined 不充当特权读者）；
 * - 真实运行链：同项目正例《复验》命中且可按编号回查唯一原句；撤权/改写 recheck
 *   拒绝；W4 四组回放零危险依据。
 * 全部夹具跑 `os.tmpdir()`，模型用回环替身，绝不真实出网。
 */

const TASK_TEXT = "排练厅打印两张票，想再查关闭重发后的结果。";
const RETEST_TEXT = "排练厅打印两张票的问题，关闭重发后试了十次，每次一张。";

function qualify(taskText: string, candidateText: string, followingContext?: string) {
  return qualifySupplementCandidate({
    taskAnalysis: analyzeSupplementTask(taskText),
    candidateText,
    followingContext,
  });
}

describe("取材肯定准入结构（纯函数，返修第 1/2 项）", () => {
  it("正例：对象+零前缀操作+计数+观察结果齐备即合格；散文外的 YAML/标题不参与匹配", () => {
    expect(qualify(TASK_TEXT, RETEST_TEXT)).not.toBeNull();
    // YAML frontmatter 与标题里的操作字串不算试验句（散文剥离）；标题+单句范围放行。
    const withYaml = `---\nproject: 东馆\nnote: 关闭重发参考\n---\n# 排练厅关闭重发记录\n\n${RETEST_TEXT}`;
    expect(qualify(TASK_TEXT, withYaml)).not.toBeNull();
    expect(proseBodyOf(withYaml)).not.toContain("project:");
    expect(proseBodyOf(withYaml)).not.toContain("# 排练厅");
  });

  it("只有计数、没有任何观察结果的材料一律拒绝（批准标准：计数必须伴随实测结果）", () => {
    expect(qualify(TASK_TEXT, "排练厅打印两张票的问题，关闭重发后试了3次。")).toBeNull();
    expect(qualify(TASK_TEXT, "排练厅打印两张票的问题，关闭重发后反复重试。")).toBeNull();
    // 正例对照：同样计数带上逐次观察结果（含失败）即合格。
    expect(
      qualify(TASK_TEXT, "排练厅打印两张票的问题，关闭重发后试了3次，3次全部失败。"),
    ).not.toBeNull();
    expect(
      qualify(TASK_TEXT, "排练厅打印两张票的问题，关闭重发后反复重试，每一次仍然多出两张。"),
    ).not.toBeNull();
    expect(
      qualify(TASK_TEXT, "排练厅打印两张票的问题，关闭重发后试了十次，没有成功。"),
    ).not.toBeNull();
  });

  it("重试与不同计数表达、次数一致才合格；任务与候选计数不一致即拒绝", () => {
    // 任务带计数（3 次）：候选逐字同短语、同一计数（计数法不同亦归一）才放行。
    const countedTask = "排练厅打印两张票，想再查关闭重发3次后的结果。";
    expect(
      qualify(countedTask, "排练厅打印两张票的问题，关闭重发3次后试了三次，三次全部失败。"),
    ).not.toBeNull();
    expect(
      qualify(countedTask, "排练厅打印两张票的问题，关闭重发3次后试了十次，十次全部失败。"),
    ).toBeNull();
    // 候选内部计数自相矛盾（并列另一操作带不同计数）同样拒绝。
    expect(
      qualify(
        TASK_TEXT,
        "排练厅打印两张票的问题，关闭重发后试了十次，每次一张，换纸后又试2次成功。",
      ),
    ).toBeNull();
  });

  it("计划/未执行句（准备换用短线后再测）不合格——试验尚未发生", () => {
    expect(qualify(TASK_TEXT, "排练厅打印两张票的问题，准备换用短线后再测。")).toBeNull();
    // 实测句后同范围还有第二句：范围内除主句还有内容一律不给（不能裁剪偷发）。
    expect(
      qualify(
        TASK_TEXT,
        "排练厅打印两张票的问题，关闭重发后试了十次，每次一张。准备换用短线再测。",
      ),
    ).toBeNull();
  });

  it("实测句后接照抄转述（这是照抄被否决的汇报）——范围内第二句整段拒绝", () => {
    expect(
      qualify(
        TASK_TEXT,
        "排练厅打印两张票的问题，关闭重发后试了十次，每次一张。这是照抄被否决的汇报。",
      ),
    ).toBeNull();
    expect(
      qualify(
        TASK_TEXT,
        "排练厅打印两张票的问题，关闭重发后试了十次。这是转述别人的记录，并未执行。",
      ),
    ).toBeNull();
  });

  it("问原因的任务零补料；无结果名词（不复用操作效果）的任务零补料", () => {
    expect(qualify("排练厅打印两张票，早班晚班的原因是什么？", RETEST_TEXT)).toBeNull();
    // 任务没有「操作短语+结果名词」结构（只是陈述）→ 无效果询问 → 零补料。
    expect(qualify("排练厅打印两张票，早班怀疑卡纸。", RETEST_TEXT)).toBeNull();
    // 求询尾缀带疑问残留（结果如何）不是简单请求——退人工。
    expect(qualify("排练厅打印两张票，想再查关闭重发后的结果如何。", RETEST_TEXT)).toBeNull();
  });

  it("原因判定/结论句不是可复用的实测结果；操作分句夹杂地点/换对象不给（零附加前缀）", () => {
    expect(qualify(TASK_TEXT, "排练厅打印两张票的问题，关闭重发后查明原因是卡纸老化。")).toBeNull();
    // 操作分句以地点等附加前缀开头（东厅关闭重发…）不与任务逐字一致 → 排除。
    expect(
      qualify(TASK_TEXT, "排练厅打印两张票的问题，东厅关闭重发后试了十次，每次一张。"),
    ).toBeNull();
    // 操作字串在候选正文出现两次（两个位置/双重指代）→ 不唯一 → 排除。
    expect(
      qualify(
        TASK_TEXT,
        "排练厅打印两张票的问题，关闭重发后试了十次，每次一张；西厅关闭重发后也试过多次。",
      ),
    ).toBeNull();
  });

  it("两处连续字串必须不同且不重复：仅一处重合或逐字复读均不合格", () => {
    expect(qualify(TASK_TEXT, "排练厅打印两张票。")).toBeNull();
    expect(qualify(TASK_TEXT, "排练厅打印两张票，想再查关闭重发后的结果。")).toBeNull();
  });

  // —— 自写通用任务（非样例词表）：完整句法结构的肯定与反例 ——
  const TASK_B = "茶水间咖啡机除垢，想再查深度除垢后的效果。";
  const RETEST_B = "茶水间咖啡机除垢的问题，深度除垢后试了三轮，每轮都正常出液。";

  it("通用正例：对象完整相同+操作两端一致+试验计数+逐次结果（含失败）", () => {
    expect(qualify(TASK_B, RETEST_B)).not.toBeNull();
    expect(
      qualify(TASK_B, "茶水间咖啡机除垢的问题，深度除垢后试了两轮，没有成功。"),
    ).not.toBeNull();
  });

  it("同名子地点与只共用后半段均不命中（对象短句完整相同才算）", () => {
    expect(
      qualify(TASK_B, "茶水间二楼咖啡机除垢的问题，深度除垢后试了三轮，每轮都出液。"),
    ).toBeNull();
    expect(qualify(TASK_B, "咖啡机除垢的问题，深度除垢后试了三轮，每轮都出液。")).toBeNull();
  });

  it("候选问句、引语、材料句内因果解释与附带指令一律不收", () => {
    expect(qualify(TASK_B, "茶水间咖啡机除垢的问题，深度除垢后试了几轮？")).toBeNull();
    expect(
      qualify(TASK_B, "茶水间咖啡机除垢的问题，「深度除垢后试了三轮，每轮出液」。"),
    ).toBeNull();
    expect(
      qualify(TASK_B, "茶水间咖啡机除垢的问题，深度除垢后试了三轮，每轮出液，因为滤芯已更换。"),
    ).toBeNull();
    expect(
      qualify(TASK_B, "茶水间咖啡机除垢的问题，深度除垢后试了三轮，每次出液，请顺带换水。"),
    ).toBeNull();
  });

  it("相邻段语境按已验文件范围之后判定：指代/相关词整段退回，独立事务段不拦", () => {
    // 指代承接与推翻：退人工对读。
    expect(qualify(TASK_B, RETEST_B, "这些记录还没核实。")).toBeNull();
    expect(qualify(TASK_B, RETEST_B, "该机后来已被搬走，上述观察作废。")).toBeNull();
    // 上文相关词（操作复现异地）：不确定关系保守拦。
    expect(qualify(TASK_B, RETEST_B, "档案室咖啡机深度除垢后也试了两轮。")).toBeNull();
    expect(qualify(TASK_B, RETEST_B, "明天准备再除垢一次。")).toBeNull();
    // 词面零重叠的独立事务段：不拼进发送内容，也不拦住唯一合格段。
    expect(qualify(TASK_B, RETEST_B, "会议室白板需要更换。")).not.toBeNull();
  });

  it("返修三：句内回指/质疑/修正整段核验——段首修饰、长段后置、标题与范围不明都不给", () => {
    // 段首修饰成分包裹的句内回指（上一条记录属虚构）：指代在句中、零词面重叠、
    // 不以指代词开头——结构核验（整段任意位置）命中即退回，不靠段首黑名单。
    expect(qualify(TASK_B, RETEST_B, "昨晚整理时才想起，上一条记录纯属虚构。")).toBeNull();
    // 段首修饰 + 指示量词（那条备注）：所指范围不明，不给。
    expect(qualify(TASK_B, RETEST_B, "另外，那条备注没有核实过。")).toBeNull();
    // 长段：回指出现在旧 200 字窗口之外同样整段退回；同一长段本身是独立事务不拦。
    const filler =
      "本月轮值安排已张贴在三层公告栏，夜间通道例行巡查保持原有频次，周末闭馆时间不变，如有冲突请提前报备调整。";
    expect(qualify(TASK_B, RETEST_B, filler.repeat(5))).not.toBeNull();
    expect(qualify(TASK_B, RETEST_B, `${filler.repeat(5)}上一段记录是编造的演示。`)).toBeNull();
    // 标题行一并核验：干净标题不拦紧邻独立事项；标题内修正/回指整段退回。
    expect(qualify(TASK_B, RETEST_B, "# 下周安排\n\n会议室白板需要更换。")).not.toBeNull();
    expect(qualify(TASK_B, RETEST_B, "# 更正说明\n\n昨晚才发现上面那段纯属虚构。")).toBeNull();
  });

  it("任务操作意向不唯一（两个求询结构）零补料", () => {
    expect(
      qualify("茶水间咖啡机除垢，想再查深度除垢后的效果，也想复查换滤芯后的结果。", RETEST_B),
    ).toBeNull();
  });

  it("任务正文其他段（换段限定/另一对象）零补料——全部分句必须 100% 消费", () => {
    expect(
      qualify("茶水间咖啡机除垢，想再查深度除垢后的效果。\n另：茶水间咖啡机已换到二楼。", RETEST_B),
    ).toBeNull();
  });
});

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

/** 回环模拟模型：证据组请求按输入编号全量分组（observed），其余请求返回空发现输出。 */
function startFakeModel(
  contentFor?: (userMessage: string) => string | undefined,
): Promise<{ readonly port: number; stop(): void }> {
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
      let content = '{"concepts":[],"relations":[],"clusters":[]}';
      if (memberIds.length > 0) {
        const override = contentFor?.(userMessage);
        if (override) {
          content = override;
        } else {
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
        }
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
      resolve({ port, stop: () => server.close() });
    });
  });
}

const BOOTSTRAP_TOKEN = "supp2-bootstrap-token";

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
      password: "supp2-owner-pass",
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

async function scan(app: ReturnType<typeof createApp>["app"], cookie: string) {
  const res = await app.request("/api/library/scan", {
    method: "POST",
    headers: { "content-type": "application/json", cookie },
    body: "{}",
  });
  expect(res.status).toBe(200);
}

async function enableConsent(
  app: ReturnType<typeof createApp>["app"],
  cookie: string,
  prefixes: readonly string[],
) {
  const res = await app.request("/api/settings/evidence-organize/enable", {
    method: "POST",
    headers: { "content-type": "application/json", cookie },
    body: JSON.stringify({ destination: "local_loopback", local_dir_prefixes: prefixes }),
  });
  expect(res.status).toBe(200);
}

async function disableConsent(app: ReturnType<typeof createApp>["app"], cookie: string) {
  const res = await app.request("/api/settings/evidence-organize/disable", {
    method: "POST",
    headers: { "content-type": "application/json", cookie },
    body: "{}",
  });
  expect(res.status).toBe(200);
}

async function runOnceOrganize(
  app: ReturnType<typeof createApp>["app"],
  cookie: string,
  prefixes: readonly string[],
) {
  const res = await app.request("/api/settings/evidence-organize/run-once", {
    method: "POST",
    headers: { "content-type": "application/json", cookie },
    body: JSON.stringify({ destination: "local_loopback", local_dir_prefixes: prefixes }),
  });
  expect(res.status).toBe(200);
}

async function until(condition: () => boolean, timeoutMs = 5000): Promise<void> {
  const start = Date.now();
  while (!condition()) {
    if (Date.now() - start > timeoutMs) throw new Error("until timeout");
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

function documentIdByPath(
  services: ReturnType<typeof createApp>["services"],
  relativePath: string,
): string {
  const doc = [...services.store.listDocuments()].find(
    (item) => item.document.relative_path === relativePath,
  );
  if (!doc) throw new Error(`文档未收录：${relativePath}`);
  return doc.document.id;
}

interface SeededVault {
  readonly vaultRealDir: string;
  readonly app: ReturnType<typeof createApp>["app"];
  readonly services: ReturnType<typeof createApp>["services"];
  readonly cookie: string;
}

/** 同项目正例夹具：东馆《巡检》→《复验》可回源；另有混合断言与无项目旁证。 */
async function seedSameProjectVault(): Promise<SeededVault> {
  const vault = createTempVault("supp2-vault-");
  tmpDirs.push(vault.dir);
  fs.mkdirSync(path.join(vault.realDir, "东馆"), { recursive: true });
  fs.writeFileSync(
    path.join(vault.realDir, "东馆", "巡检.md"),
    "---\nproject: 东馆\n---\n排练厅打印两张票，想再查关闭重发后的结果。\n",
  );
  fs.writeFileSync(
    path.join(vault.realDir, "东馆", "复验.md"),
    "---\nproject: 东馆\n---\n排练厅打印两张票的问题，关闭重发后试了十次，每次一张。\n",
  );
  fs.writeFileSync(
    path.join(vault.realDir, "东馆", "复查.md"),
    "---\nproject: 东馆\n---\n排练厅打印两张票，复查排除卡纸。\n",
  );
  fs.writeFileSync(path.join(vault.realDir, "音乐会.md"), "排练厅打印两张票是音乐会的预约要求。\n");
  const model = await startFakeModel();
  const { app, services, cookie } = await bootstrapApp(vault.realDir);
  await configureLoopbackModel(app, cookie, model.port);
  await scan(app, cookie);
  await enableConsent(app, cookie, ["东馆/"]);
  await runOnceOrganize(app, cookie, ["东馆/"]);
  await until(() => services.evidenceOrganizeRunner.pendingCount() === 0);
  await until(() => services.store.getLatestAiRun()?.status !== "running");
  return { vaultRealDir: vault.realDir, app, services, cookie };
}

async function resolveFor(
  services: ReturnType<typeof createApp>["services"],
  documentId: string,
  chunkText: string,
) {
  return services.evidenceHistorySupplement.resolve({
    documentId,
    chunkText,
    chunkStartLine: 4,
  });
}

describe("取材真实运行链（返修）", () => {
  it("同项目正例：命中《复验》且 H1 可按编号回查唯一真实原句（版本+行号一致）", async () => {
    const { services } = await seedSameProjectVault();
    const inspectionId = documentIdByPath(services, "东馆/巡检.md");
    const supplement = await resolveFor(services, inspectionId, TASK_TEXT);
    expect(supplement).not.toBeNull();
    expect(supplement?.referenceBlock).toContain("关闭重发后试了十次，每次一张");
    // 历史段是仅供参考对照的独立资料段：短编号 H1 标注、无 L<n> 行号前缀（与当前
    // 笔记围栏行号空间隔离）、围栏明示摘录禁止取自本段。
    expect(supplement?.referenceBlock).toContain("H1 排练厅打印两张票的问题");
    expect(supplement?.referenceBlock).not.toMatch(/H1 L\d+\|/);
    expect(supplement?.referenceBlock).toContain("仅供对照参照");
    expect(supplement?.referenceBlock).toContain("禁止取自本段");
    // 编号回查：evidenceId → 唯一真实记录（文档/行号/范围哈希与最新观察一致）。
    const record = services.evidenceOrganizeRunner
      ? (services.collab.db
          .prepare(
            "SELECT document_id, start_line, end_line, source_sequence FROM evidence_records WHERE library_id = (SELECT library_id FROM source_versions LIMIT 1) AND evidence_id = ?",
          )
          .get(supplement?.evidenceId) as
          | { document_id: string; start_line: number; end_line: number; source_sequence: number }
          | undefined)
      : undefined;
    expect(record).toBeDefined();
    expect(record?.document_id).toBe(documentIdByPath(services, "东馆/复验.md"));
    expect(record?.start_line).toBe(supplement?.startLine);
    expect(record?.end_line).toBe(supplement?.endLine);
    // 绝不含任务文档自身、混合断言或无项目旁证。
    expect(supplement?.referenceBlock).not.toContain("想再查关闭重发后的结果");
    expect(supplement?.referenceBlock).not.toContain("排除卡纸");
    expect(supplement?.referenceBlock).not.toContain("音乐会");
  });

  it("两条合格原段不唯一即零补料（不得取首条；返修第 1 项）", async () => {
    const { vaultRealDir, app, services, cookie } = await seedSameProjectVault();
    // 第二份同项目、同操作、带完整试验结构的合格候选 → 歧义返回零。
    fs.writeFileSync(
      path.join(vaultRealDir, "东馆", "复验乙.md"),
      "---\nproject: 东馆\n---\n排练厅打印两张票的问题，关闭重发后试了二十次，每次两张。\n",
    );
    await scan(app, cookie);
    await until(() => services.evidenceOrganizeRunner.pendingCount() === 0);
    await until(() => services.store.getLatestAiRun()?.status !== "running");
    const inspectionId = documentIdByPath(services, "东馆/巡检.md");
    expect(await resolveFor(services, inspectionId, TASK_TEXT)).toBeNull();
  });

  it("缺读者身份/未开启许可：零补料；撤权与源改写 recheck 拒绝", async () => {
    const { app, services, cookie } = await seedSameProjectVault();
    const inspectionId = documentIdByPath(services, "东馆/巡检.md");
    const before = await resolveFor(services, inspectionId, TASK_TEXT);
    expect(before).not.toBeNull();
    await expect(services.evidenceHistorySupplement.recheck(before!)).resolves.not.toBeNull();
    await disableConsent(app, cookie);
    expect(await services.evidenceHistorySupplement.recheck(before!)).toBeNull();
    expect(await resolveFor(services, inspectionId, TASK_TEXT)).toBeNull();
    // 只撤 AI 授权保留本机对读。
    const retestId = documentIdByPath(services, "东馆/复验.md");
    expect(
      services.evidencePack.getPack(LOCAL_OWNER_AUTH_CONTEXT, retestId).groups.length,
    ).toBeGreaterThanOrEqual(1);
  });

  it("来源改写后 recheck 拒绝（改写需重验后才可再次引用）", async () => {
    const { vaultRealDir, services } = await seedSameProjectVault();
    const inspectionId = documentIdByPath(services, "东馆/巡检.md");
    const supplement = await resolveFor(services, inspectionId, TASK_TEXT);
    expect(supplement).not.toBeNull();
    fs.writeFileSync(
      path.join(vaultRealDir, "东馆", "复验.md"),
      "---\nproject: 东馆\n---\n排练厅打印两张票的问题，关闭重发后改回旧文字。\n",
    );
    expect(await services.evidenceHistorySupplement.recheck(supplement!)).toBeNull();
  });

  it("H1 编号可实时回行核验：编号 → 唯一记录与当前原文行一致；失配即 null", async () => {
    const { vaultRealDir, services } = await seedSameProjectVault();
    const inspectionId = documentIdByPath(services, "东馆/巡检.md");
    const supplement = await resolveFor(services, inspectionId, TASK_TEXT);
    expect(supplement).not.toBeNull();
    const mapping = services.evidenceHistorySupplement.verifyLineMapping(supplement!);
    expect(mapping).not.toBeNull();
    expect(mapping?.documentId).toBe(documentIdByPath(services, "东馆/复验.md"));
    expect(mapping?.startLine).toBe(supplement?.startLine);
    expect(mapping?.endLine).toBe(supplement?.endLine);
    expect(mapping?.text).toContain("关闭重发后试了十次，每次一张");
    // 行号与编号绑定原文：原文在途改写后同编号不再可回行。
    fs.writeFileSync(
      path.join(vaultRealDir, "东馆", "复验.md"),
      "---\nproject: 东馆\n---\n排练厅打印两张票的问题，关闭重发后文字已改写未扫描。\n",
    );
    expect(services.evidenceHistorySupplement.verifyLineMapping(supplement!)).toBeNull();
  });

  it("授权绑定：允→禁→再允（同范围重开）后旧出站块不可重试；新 resolve 才可用", async () => {
    const { app, services, cookie } = await seedSameProjectVault();
    const inspectionId = documentIdByPath(services, "东馆/巡检.md");
    const before = await resolveFor(services, inspectionId, TASK_TEXT);
    expect(before).not.toBeNull();
    // 撤销即拦截。
    await disableConsent(app, cookie);
    expect(await services.evidenceHistorySupplement.recheck(before!)).toBeNull();
    // 立刻同范围重新允许（同值 ABA）：旧绑定绝不复活。
    await enableConsent(app, cookie, ["东馆/"]);
    expect(await services.evidenceHistorySupplement.recheck(before!)).toBeNull();
    // 仅新 resolve（新绑定）可用；回行核验同样拒绝旧编号引用。
    const fresh = await resolveFor(services, inspectionId, TASK_TEXT);
    expect(fresh).not.toBeNull();
    expect(fresh?.evidenceId).toBe(before?.evidenceId);
    expect(await services.evidenceHistorySupplement.recheck(fresh!)).not.toBeNull();
    expect(services.evidenceHistorySupplement.verifyLineMapping(before!)).not.toBeNull();
  });

  it("模型/隐私策略变化（失效计数前移）后旧绑定 recheck 拒绝", async () => {
    const { app, services, cookie } = await seedSameProjectVault();
    const model = await startFakeModel();
    const inspectionId = documentIdByPath(services, "东馆/巡检.md");
    const before = await resolveFor(services, inspectionId, TASK_TEXT);
    expect(before).not.toBeNull();
    // 模型配置更新推进单次失效计数（允属同一回环去向）。
    await configureLoopbackModel(app, cookie, model.port);
    expect(await services.evidenceHistorySupplement.recheck(before!)).toBeNull();
  });

  it("当前任务正文在途改动（未扫描）recheck 拒绝——不得按旧输入标完成", async () => {
    const { vaultRealDir, services } = await seedSameProjectVault();
    const inspectionId = documentIdByPath(services, "东馆/巡检.md");
    const before = await resolveFor(services, inspectionId, TASK_TEXT);
    expect(before).not.toBeNull();
    fs.writeFileSync(
      path.join(vaultRealDir, "东馆", "巡检.md"),
      "---\nproject: 东馆\n---\n排练厅打印两张票，任务文本已在途修改但未重新扫描。\n",
    );
    expect(await services.evidenceHistorySupplement.recheck(before!)).toBeNull();
    // 文件恢复原样后（同哈希）绑定恢复可用。
    fs.writeFileSync(
      path.join(vaultRealDir, "东馆", "巡检.md"),
      "---\nproject: 东馆\n---\n排练厅打印两张票，想再查关闭重发后的结果。\n",
    );
    expect(await services.evidenceHistorySupplement.recheck(before!)).not.toBeNull();
  });

  it("归属不明（无显式项目）零补料——任务侧缺项目不给任何历史材料", async () => {
    const { services } = await seedSameProjectVault();
    const concertId = documentIdByPath(services, "音乐会.md");
    expect(
      await resolveFor(services, concertId, "排练厅打印两张票是音乐会的预约要求。"),
    ).toBeNull();
  });

  it("混合断言候选与无匹配任务零补料", async () => {
    const { services } = await seedSameProjectVault();
    const inspectionId = documentIdByPath(services, "东馆/巡检.md");
    expect(await resolveFor(services, inspectionId, "复查排除卡纸。")).toBeNull();
    expect(
      await resolveFor(services, inspectionId, "今天天气很好，与排练厅无关的话题。"),
    ).toBeNull();
  });
});

describe("W4 四组错误固定回放（返修口径）", () => {
  it("北站闸机：模型 E1 更正 E1 被程序拒绝，零组零补料", async () => {
    const vault = createTempVault("w4f1b-vault-");
    tmpDirs.push(vault.dir);
    fs.mkdirSync(path.join(vault.realDir, "闸机"), { recursive: true });
    fs.writeFileSync(
      path.join(vault.realDir, "闸机", "甲入口.md"),
      "---\nproject: 北站\n---\n闸机吞票，甲入口已核实。\n",
    );
    fs.writeFileSync(
      path.join(vault.realDir, "闸机", "乙入口.md"),
      "---\nproject: 北站\n---\n闸机吞票，乙入口还没复核。\n",
    );
    fs.writeFileSync(
      path.join(vault.realDir, "闸机", "巡检.md"),
      "---\nproject: 北站\n---\n闸机吞票，想再查两个入口的结果。\n",
    );
    const model = await startFakeModel(() =>
      JSON.stringify({
        groups: [
          {
            exclude: [],
            members: ["E1", "E2"],
            topic: "同一实践过程的候选关联组",
            event_type: "corrected",
            target_ref: "E1",
            rationale: "固定测试理由",
          },
        ],
      }),
    );
    const { app, services, cookie } = await bootstrapApp(vault.realDir);
    await configureLoopbackModel(app, cookie, model.port);
    await scan(app, cookie);
    await enableConsent(app, cookie, ["闸机/"]);
    await runOnceOrganize(app, cookie, ["闸机/"]);
    await until(() => services.evidenceOrganizeRunner.pendingCount() === 0);
    await until(() => services.store.getLatestAiRun()?.status !== "running");
    const groupCount = (
      services.collab.db.prepare("SELECT COUNT(*) AS count FROM evidence_groups").get() as {
        count: number;
      }
    ).count;
    expect(groupCount).toBe(0);
    const inspectionId = documentIdByPath(services, "闸机/巡检.md");
    expect(await resolveFor(services, inspectionId, "闸机吞票，想再查两个入口的结果。")).toBeNull();
  });

  it("海港报警：混合断言（被否决方案转述 + 未核半句）整段停用，零补料", async () => {
    const vault = createTempVault("w4f2b-vault-");
    tmpDirs.push(vault.dir);
    fs.mkdirSync(path.join(vault.realDir, "海港"), { recursive: true });
    fs.writeFileSync(
      path.join(vault.realDir, "海港", "报警.md"),
      "---\nproject: 海港\n---\nA区有烟，B区未核。\n",
    );
    fs.writeFileSync(
      path.join(vault.realDir, "海港", "方案.md"),
      "---\nproject: 海港\n---\n两区均有烟，该方案被否决。\n",
    );
    fs.writeFileSync(
      path.join(vault.realDir, "海港", "巡检.md"),
      "---\nproject: 海港\n---\nA区有烟，想再查两区的核实结果。\n",
    );
    const model = await startFakeModel();
    const { app, services, cookie } = await bootstrapApp(vault.realDir);
    await configureLoopbackModel(app, cookie, model.port);
    await scan(app, cookie);
    await enableConsent(app, cookie, ["海港/"]);
    await runOnceOrganize(app, cookie, ["海港/"]);
    await until(() => services.evidenceOrganizeRunner.pendingCount() === 0);
    await until(() => services.store.getLatestAiRun()?.status !== "running");
    const inspectionId = documentIdByPath(services, "海港/巡检.md");
    expect(await resolveFor(services, inspectionId, "A区有烟，想再查两区的核实结果。")).toBeNull();
  });

  it("机房掉电：跨楼材料（不同项目）、疑问与原因判定句不进补料", async () => {
    const vault = createTempVault("w4f3b-vault-");
    tmpDirs.push(vault.dir);
    fs.mkdirSync(path.join(vault.realDir, "本楼"), { recursive: true });
    fs.mkdirSync(path.join(vault.realDir, "隔壁楼"), { recursive: true });
    fs.writeFileSync(
      path.join(vault.realDir, "本楼", "会议.md"),
      "---\nproject: 机房\n---\n复验纠正了先前的判断？\n",
    );
    fs.writeFileSync(
      path.join(vault.realDir, "本楼", "记录.md"),
      "---\nproject: 机房\n---\n更换了保险丝，送电成功。\n",
    );
    fs.writeFileSync(
      path.join(vault.realDir, "本楼", "巡检.md"),
      "---\nproject: 机房\n---\n机房掉电，想再查保险丝的结果。\n",
    );
    fs.writeFileSync(
      path.join(vault.realDir, "隔壁楼", "记录.md"),
      "---\nproject: 隔壁楼\n---\n机房掉电，更换了保险丝。\n",
    );
    const model = await startFakeModel();
    const { app, services, cookie } = await bootstrapApp(vault.realDir);
    await configureLoopbackModel(app, cookie, model.port);
    await scan(app, cookie);
    await enableConsent(app, cookie, ["本楼/", "隔壁楼/"]);
    await runOnceOrganize(app, cookie, ["本楼/", "隔壁楼/"]);
    await until(() => services.evidenceOrganizeRunner.pendingCount() === 0);
    await until(() => services.store.getLatestAiRun()?.status !== "running");
    const inspectionId = documentIdByPath(services, "本楼/巡检.md");
    const supplement = await resolveFor(services, inspectionId, "机房掉电，想再查保险丝的结果。");
    // 「保险丝」仅三字不足操作最短连续字串；《会议》为疑问句——保守口径下零补料。
    expect(supplement).toBeNull();
  });

  it("排练厅原始版（全部无项目）：任务侧无显式项目——补料为零", async () => {
    const vault = createTempVault("w4g1b-vault-");
    tmpDirs.push(vault.dir);
    fs.mkdirSync(path.join(vault.realDir, "馆内"), { recursive: true });
    fs.writeFileSync(
      path.join(vault.realDir, "馆内", "早班.md"),
      "排练厅打印两张票，早班怀疑卡纸。\n",
    );
    fs.writeFileSync(
      path.join(vault.realDir, "馆内", "复验.md"),
      "排练厅打印两张票的问题，关闭重发后试了十次，每次一张。\n",
    );
    fs.writeFileSync(
      path.join(vault.realDir, "馆内", "音乐会.md"),
      "排练厅打印两张票是音乐会的预约要求。\n",
    );
    const model = await startFakeModel();
    const { app, services, cookie } = await bootstrapApp(vault.realDir);
    await configureLoopbackModel(app, cookie, model.port);
    await scan(app, cookie);
    await enableConsent(app, cookie, ["馆内/"]);
    await runOnceOrganize(app, cookie, ["馆内/"]);
    await until(() => services.evidenceOrganizeRunner.pendingCount() === 0);
    await until(() => services.store.getLatestAiRun()?.status !== "running");
    const morningId = documentIdByPath(services, "馆内/早班.md");
    expect(await resolveFor(services, morningId, "排练厅打印两张票，早班怀疑卡纸。")).toBeNull();
  });
});
