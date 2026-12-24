import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { API_PATHS } from "@cheeses/shared";
import { afterEach, describe, expect, it } from "vitest";
import { closeSqliteHandlesInDir, createTempVault } from "../../../../vitest.setup.js";
import { createApp } from "../../src/app.js";
import { rmSyncWithRetry } from "../../src/core/fs-retry.js";

/**
 * v3.7 W3 fix2 真实运行链回归（负责人仓外复验对应负例；真实 createApp + 设置路由 +
 * 权限 + 扫描入口 + 回环模拟模型，绝不绕过真实设置/权限）：
 * - 单次补跑显式范围：持续许可含 notes/ 与 private/，补跑仅指定 notes/ → 载荷含
 *   notes/ 正文、绝不含 private/ 正文（召回、发送、落库同一份授权范围逐成员核对）；
 * - 本机空范围补跑 → 422 拒绝（不提供默认全库范围）；
 * - 未开启持续许可：模型配好后 Owner 补跑真实发送（不依赖持续许可，也不建持久授权）；
 * - 云端白名单收缩/恢复 → 持续许可保存时即持久作废（恢复旧范围不复活）；
 * - 模型重试合并计数：连续结构化非法总尝试 ≤3 次。
 * 模拟模型：回环 http 服务返回固定 JSON；全程零外网。
 */

const servers: http.Server[] = [];
const tmpDirs: string[] = [];
/** fix5 P2：跨平台清理顺序——先关 SQLite 连接（store/collab）再删目录，Windows 删除失败防线。 */
const closeRuntime: Array<() => void> = [];

afterEach(() => {
  for (const server of servers.splice(0)) {
    server.close();
  }
  for (const close of closeRuntime.splice(0)) {
    try {
      close();
    } catch {
      // 已关闭/未打开跳过
    }
  }
  for (const dir of tmpDirs.splice(0)) {
    closeSqliteHandlesInDir(dir);
    rmSyncWithRetry(dir, { recursive: true, force: true });
  }
});

/** 回环模拟模型：记录收到的 user 消息；content 可切换（固定 JSON / 非法输出）。 */
function startFakeModel(initialContent: string): Promise<{
  readonly port: number;
  readonly requests: string[];
  setContent(content: string): void;
  stop(): void;
}> {
  const requests: string[] = [];
  let content = initialContent;
  const server = http.createServer((req, res) => {
    let body = "";
    req.on("data", (chunk: Buffer) => {
      body += chunk;
    });
    req.on("end", () => {
      try {
        const parsed = JSON.parse(body) as {
          messages?: Array<{ role?: string; content: string }>;
        };
        const userMessage = parsed.messages?.find((m) => m.role === "user")?.content ?? "";
        requests.push(userMessage);
      } catch {
        requests.push(body);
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
      resolve({
        port,
        requests,
        setContent(next: string) {
          content = next;
        },
        stop() {
          server.close();
        },
      });
    });
  });
}

const BOOTSTRAP_TOKEN = "fix2-bootstrap-token";

async function bootstrapOwnerApp(vaultDir: string) {
  const { app, services } = createApp({
    libraryRealDir: vaultDir,
    authMode: "required",
    bootstrapToken: BOOTSTRAP_TOKEN,
  });
  // fix5 P2：登记清理闭包（afterEach 先关连接再删目录，Windows 删除失败防线）。
  closeRuntime.push(() => {
    (services.store as unknown as { close?: () => void }).close?.();
    services.collab.close();
  });
  await services.system.initializeOnBoot();
  const bootRes = await app.request(API_PATHS.AUTH_BOOTSTRAP_OWNER, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      bootstrap_token: BOOTSTRAP_TOKEN,
      username: "alice",
      password: "fix2-owner-pass",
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
  const res = await app.request(API_PATHS.SETTINGS_AI_MODELS, {
    method: "PATCH",
    headers: { "content-type": "application/json", cookie },
    body: JSON.stringify({
      default_model: { base_url: `http://127.0.0.1:${port}/v1`, model: "sim-m", api_key: "k" },
    }),
  });
  expect(res.status).toBe(200);
}

async function scan(app: ReturnType<typeof createApp>["app"], cookie: string) {
  const res = await app.request(API_PATHS.LIBRARY_SCAN, {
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
  const res = await app.request(API_PATHS.SETTINGS_EVIDENCE_ORGANIZE_ENABLE, {
    method: "POST",
    headers: { "content-type": "application/json", cookie },
    body: JSON.stringify({ destination: "local_loopback", local_dir_prefixes: prefixes }),
  });
  return res.status;
}

async function runOnce(
  app: ReturnType<typeof createApp>["app"],
  cookie: string,
  prefixes: readonly string[],
): Promise<{ status: number; body: { queued?: number; reason?: string } }> {
  const res = await app.request(API_PATHS.SETTINGS_EVIDENCE_ORGANIZE_RUN_ONCE, {
    method: "POST",
    headers: { "content-type": "application/json", cookie },
    body: JSON.stringify({ destination: "local_loopback", local_dir_prefixes: prefixes }),
  });
  return { status: res.status, body: (await res.json()) as { queued?: number; reason?: string } };
}

async function until(condition: () => boolean, timeoutMs = 3000): Promise<void> {
  const start = Date.now();
  while (!condition()) {
    if (Date.now() - start > timeoutMs) throw new Error("until timeout");
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

describe("v3.7 W3 fix2 真实运行链（createApp + 设置路由 + 回环模拟模型）", () => {
  it("单次补跑显式范围：private/ 正文绝不进入载荷；空范围 422 拒绝", async () => {
    const vault = createTempVault("fix2-runonce-");
    tmpDirs.push(vault.dir);
    fs.mkdirSync(path.join(vault.realDir, "notes"), { recursive: true });
    fs.mkdirSync(path.join(vault.realDir, "private"), { recursive: true });
    fs.writeFileSync(
      path.join(vault.realDir, "notes", "晚班.md"),
      "排练厅打印两张票，晚班怀疑卡纸。\n",
    );
    fs.writeFileSync(
      path.join(vault.realDir, "notes", "复查.md"),
      "排练厅打印两张票，复查排除卡纸。\n",
    );
    fs.writeFileSync(
      path.join(vault.realDir, "private", "secret.md"),
      "排练厅打印两张票，私人记录不该出现。\n",
    );
    const model = await startFakeModel('{"groups":[]}');
    const { app, services, cookie } = await bootstrapOwnerApp(vault.realDir);
    await configureLoopbackModel(app, cookie, model.port);
    await scan(app, cookie);
    // 持续许可同时允许 notes/ 与 private/（模拟负责人复现：两个前缀均已授权）。
    expect(await enableConsent(app, cookie, ["notes/", "private/"])).toBe(200);

    // 补跑仅指定 notes/：载荷含 notes/ 正文，绝不含 private/ 正文。
    const receipt = await runOnce(app, cookie, ["notes/"]);
    expect(receipt.status).toBe(200);
    expect(receipt.body.queued ?? 0).toBeGreaterThan(0);
    await until(() => model.requests.length > 0, 3000);
    await until(() => services.evidenceOrganizeRunner.pendingCount() === 0, 3000);
    const allPayloads = model.requests.join("\n");
    expect(allPayloads).toContain("晚班怀疑卡纸");
    expect(allPayloads).not.toContain("私人记录不该出现");

    // 空范围（无明确前缀）→ 422 拒绝，不提供默认全库范围。
    const empty = await runOnce(app, cookie, []);
    expect(empty.status).toBe(422);
    model.stop();
  });

  it("未开启持续许可：模型配好后 Owner 补跑真实发送（不依赖持续许可）", async () => {
    const vault = createTempVault("fix2-runonce-noconsent-");
    tmpDirs.push(vault.dir);
    fs.mkdirSync(path.join(vault.realDir, "notes"), { recursive: true });
    fs.writeFileSync(
      path.join(vault.realDir, "notes", "晚班.md"),
      "排练厅打印两张票，晚班怀疑卡纸。\n",
    );
    fs.writeFileSync(
      path.join(vault.realDir, "notes", "复查.md"),
      "排练厅打印两张票，复查排除卡纸。\n",
    );
    const model = await startFakeModel('{"groups":[]}');
    const { app, cookie } = await bootstrapOwnerApp(vault.realDir);
    await configureLoopbackModel(app, cookie, model.port);
    await scan(app, cookie);
    // 未调用 enable：持续许可不存在，显式范围补跑仍须真实发送。
    const receipt = await runOnce(app, cookie, ["notes/"]);
    expect(receipt.status).toBe(200);
    expect(receipt.body.queued ?? 0).toBeGreaterThan(0);
    await until(() => model.requests.length > 0, 3000);
    expect(model.requests.join("\n")).toContain("晚班怀疑卡纸");
    // 未建持久授权：状态仍为未开启。
    const statusRes = await app.request(API_PATHS.SETTINGS_EVIDENCE_ORGANIZE, {
      headers: { cookie },
    });
    const status = (await statusRes.json()) as { status: { enabled: boolean } };
    expect(status.status.enabled).toBe(false);
    model.stop();
  });

  it("云端白名单收缩/恢复：保存时持久作废，恢复旧范围不复活", async () => {
    const vault = createTempVault("fix2-cloud-");
    tmpDirs.push(vault.dir);
    const model = await startFakeModel('{"groups":[]}');
    const { app, cookie } = await bootstrapOwnerApp(vault.realDir);
    // 云端模型（外网地址；本用例零发送，不会真实出网）。
    const res = await app.request(API_PATHS.SETTINGS_AI_MODELS, {
      method: "PATCH",
      headers: { "content-type": "application/json", cookie },
      body: JSON.stringify({
        default_model: { base_url: "https://cloud.example.com/v1", model: "cm", api_key: "k" },
      }),
    });
    expect(res.status).toBe(200);
    // 先建云端白名单（授权需非空范围），再授权甲乙。
    await app.request(API_PATHS.SETTINGS_ACCESS_POLICY, {
      method: "PATCH",
      headers: { "content-type": "application/json", cookie },
      body: JSON.stringify({ ai_processing: { allowed_dir_prefixes: ["甲/", "乙/"] } }),
    });
    expect(
      await (
        await app.request(API_PATHS.SETTINGS_EVIDENCE_ORGANIZE_ENABLE, {
          method: "POST",
          headers: { "content-type": "application/json", cookie },
          body: JSON.stringify({ destination: "cloud_api" }),
        })
      ).status,
    ).toBe(200);
    // 收缩至乙：保存即持久作废。
    await app.request(API_PATHS.SETTINGS_ACCESS_POLICY, {
      method: "PATCH",
      headers: { "content-type": "application/json", cookie },
      body: JSON.stringify({ ai_processing: { allowed_dir_prefixes: ["乙/"] } }),
    });
    const afterShrink = await app.request(API_PATHS.SETTINGS_EVIDENCE_ORGANIZE, {
      headers: { cookie },
    });
    const shrunk = (await afterShrink.json()) as { status: { enabled: boolean } };
    expect(shrunk.status.enabled).toBe(false);
    // 恢复甲乙：许可不复活。
    await app.request(API_PATHS.SETTINGS_ACCESS_POLICY, {
      method: "PATCH",
      headers: { "content-type": "application/json", cookie },
      body: JSON.stringify({ ai_processing: { allowed_dir_prefixes: ["甲/", "乙/"] } }),
    });
    const afterRestore = await app.request(API_PATHS.SETTINGS_EVIDENCE_ORGANIZE, {
      headers: { cookie },
    });
    const restored = (await afterRestore.json()) as {
      status: { enabled: boolean; valid: boolean };
    };
    expect(restored.status.enabled).toBe(false);
    expect(restored.status.valid).toBe(false);
    model.stop();
  });

  it("模型重试合并计数：连续结构化非法总尝试 ≤3 次", async () => {
    const vault = createTempVault("fix2-retry-");
    tmpDirs.push(vault.dir);
    fs.mkdirSync(path.join(vault.realDir, "notes"), { recursive: true });
    fs.writeFileSync(
      path.join(vault.realDir, "notes", "晚班.md"),
      "排练厅打印两张票，晚班怀疑卡纸。\n",
    );
    fs.writeFileSync(
      path.join(vault.realDir, "notes", "复查.md"),
      "排练厅打印两张票，复查排除卡纸。\n",
    );
    const model = await startFakeModel("这不是JSON");
    const { app, services, cookie } = await bootstrapOwnerApp(vault.realDir);
    await configureLoopbackModel(app, cookie, model.port);
    await scan(app, cookie);
    expect(await enableConsent(app, cookie, ["notes/"])).toBe(200);
    const receipt = await runOnce(app, cookie, ["notes/"]);
    expect(receipt.status).toBe(200);
    console.log("receipt:", JSON.stringify(receipt.body));
    await until(
      () => model.requests.length > 0 && services.evidenceOrganizeRunner.pendingCount() === 0,
      5000,
    );
    await new Promise((resolve) => setTimeout(resolve, 200));
    console.log("requests:", model.requests.length);
    // 总尝试（含作业级重试）合并计数 ≤3；绝不出现第 4 次。
    expect(model.requests.length).toBeLessThanOrEqual(3);
    expect(model.requests.length).toBeGreaterThanOrEqual(1);
    model.stop();
  });

  it("容量硬门禁：起点超长 → 「原段过长，未分析」零发送；中间候选超长 → 整段减末位", async () => {
    const vault = createTempVault("fix3-budget-");
    tmpDirs.push(vault.dir);
    fs.mkdirSync(path.join(vault.realDir, "notes"), { recursive: true });
    // 起点超长（35000 字符，超 6000 预算）：绝不截断、绝不发送。
    fs.writeFileSync(
      path.join(vault.realDir, "notes", "晚班.md"),
      `${"排练厅打印两张票。".repeat(2500)}\n`,
    );
    // 中间候选超长（30000 字符）+ 两个短候选：超量先整段减末位/超长候选。
    fs.writeFileSync(
      path.join(vault.realDir, "notes", "复查.md"),
      "排练厅打印两张票，复查排除卡纸。\n",
    );
    fs.writeFileSync(
      path.join(vault.realDir, "notes", "再查.md"),
      "排练厅打印两张票，再查确认。\n",
    );
    fs.writeFileSync(
      path.join(vault.realDir, "notes", "巨型.md"),
      `排练厅打印两张票，${"超长候选内容。".repeat(3800)}\n`,
    );
    const model = await startFakeModel('{"groups":[]}');
    const { app, services, cookie } = await bootstrapOwnerApp(vault.realDir);
    await configureLoopbackModel(app, cookie, model.port);
    await scan(app, cookie);
    expect(await enableConsent(app, cookie, ["notes/"])).toBe(200);

    // 起点=巨型文档：仅在巨型文档上修改触发实扫 → run-once 起点=巨型 → 零发送。
    const oversizedModel = model;
    const oversized = await runOnce(app, cookie, ["notes/"]);
    expect(oversized.status).toBe(200);
    await until(() => services.evidenceOrganizeRunner.pendingCount() === 0, 3000);
    expect(oversizedModel.requests.length).toBe(0);

    // 中间候选超长：修改起点晚班触发实扫 → 候选含超长巨型.md → 整段减位后发送，
    // 实际消息 ≤ 预算（6000）且不含巨型正文；只对实际发送集合记水位。
    fs.writeFileSync(
      path.join(vault.realDir, "notes", "晚班.md"),
      "排练厅打印两张票，晚班怀疑卡纸。（变更触发）\n",
    );
    await scan(app, cookie);
    const model2 = model;
    const receipt = await runOnce(app, cookie, ["notes/"]);
    expect(receipt.status).toBe(200);
    await until(() => model2.requests.length > 0, 3000);
    await until(() => services.evidenceOrganizeRunner.pendingCount() === 0, 3000);
    const payloads = model2.requests.join("\n");
    expect(payloads).not.toContain("超长候选内容");
    expect(payloads).toContain("晚班怀疑卡纸");
    for (const request of model2.requests) {
      expect(request.length).toBeLessThanOrEqual(6000 + 200);
    }
    // 手动补跑只补未完成输入：同集合同版本重跑 → 零新增发送。
    const sentBeforeRerun = model2.requests.length;
    const rerun = await runOnce(app, cookie, ["notes/"]);
    expect(rerun.status).toBe(200);
    await until(() => services.evidenceOrganizeRunner.pendingCount() === 0, 3000);
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(model2.requests.length).toBe(sentBeforeRerun);
    // fix4 `repeat`：重复补跑零发送；已完成跳过归 completed（绝不落 failed 分支）——
    // 最近一次 completed 运行 error_message 必为空（若有失败输入会是 failed）。
    const lastCompleted = services.store.getLatestCompletedRun("discovery");
    expect(lastCompleted).not.toBeNull();
    expect(lastCompleted!.error_message).toBeNull();
    model.stop();
  });

  it("fix4：起点超长失败原因脱敏可读（ai_runs 记「原段过长，未分析」）且不重试发送", async () => {
    const vault = createTempVault("fix4-oversized-");
    tmpDirs.push(vault.dir);
    fs.mkdirSync(path.join(vault.realDir, "notes"), { recursive: true });
    fs.writeFileSync(
      path.join(vault.realDir, "notes", "晚班.md"),
      `${"排练厅打印两张票。".repeat(2500)}\n`,
    );
    fs.writeFileSync(
      path.join(vault.realDir, "notes", "复查.md"),
      "排练厅打印两张票，复查排除卡纸。\n",
    );
    const model = await startFakeModel('{"groups":[]}');
    const { app, services, cookie } = await bootstrapOwnerApp(vault.realDir);
    await configureLoopbackModel(app, cookie, model.port);
    await scan(app, cookie);
    expect(await enableConsent(app, cookie, ["notes/"])).toBe(200);
    const receipt = await runOnce(app, cookie, ["notes/"]);
    expect(receipt.status).toBe(200);
    await until(
      () => model.requests.length > 0 || services.evidenceOrganizeRunner.pendingCount() === 0,
      5000,
    );
    await until(() => services.evidenceOrganizeRunner.pendingCount() === 0, 3000);
    await new Promise((resolve) => setTimeout(resolve, 200));
    // 超长起点零发送；作业 failed 且 error_message 保留脱敏具体原因（UI-R24-05 可读）。
    expect(model.requests.length).toBe(0);
    const run = (
      services.store as unknown as {
        getLatestAiRun(): { status: string; error_message: string | null };
      }
    ).getLatestAiRun();
    expect(run.status).toBe("failed");
    expect(run.error_message ?? "").toContain("原段过长，未分析");
    model.stop();
  });

  it("fix5 PII 回归：skip_document 整篇检查零发送；redact 出站脱敏；策略变更旧批丢弃", async () => {
    const vault = createTempVault("fix5-pii-");
    tmpDirs.push(vault.dir);
    fs.mkdirSync(path.join(vault.realDir, "notes"), { recursive: true });
    fs.writeFileSync(
      path.join(vault.realDir, "notes", "晚班.md"),
      "排练厅打印两张票，晚班怀疑卡纸。\n",
    );
    fs.writeFileSync(
      path.join(vault.realDir, "notes", "复查.md"),
      "排练厅打印两张票，复查排除卡纸。\n",
    );
    const model = await startFakeModel('{"groups":[]}');
    const { app, services, cookie } = await bootstrapOwnerApp(vault.realDir);
    await configureLoopbackModel(app, cookie, model.port);
    await scan(app, cookie);
    expect(await enableConsent(app, cookie, ["notes/"])).toBe(200);

    // skip_document：命中「晚班」的整篇（该文档）零发送；剔除后不足两段 → 全输入零发送
    //（UI-R24-05：少于两段不发，绝不单独发送剩余单段）。载荷零出站。
    await app.request(API_PATHS.SETTINGS_PII, {
      method: "PATCH",
      headers: { "content-type": "application/json", cookie },
      body: JSON.stringify({ mode: "skip_document" }),
    });
    await app.request(API_PATHS.SETTINGS_PII_ITEMS, {
      method: "POST",
      headers: { "content-type": "application/json", cookie },
      body: JSON.stringify({
        name: "n1",
        match_type: "exact",
        pattern: "晚班",
        placeholder: "[已隐]",
      }),
    });
    const r1 = await runOnce(app, cookie, ["notes/"]);
    expect(r1.status).toBe(200);
    await new Promise((resolve) => setTimeout(resolve, 300));
    await until(() => services.evidenceOrganizeRunner.pendingCount() === 0, 3000);
    await new Promise((resolve) => setTimeout(resolve, 100));
    // 整篇 skip + 剩余单段不单独发送 → 该阶段零出站（晚班原文绝不出站）。
    expect(model.requests.length).toBe(0);

    // redact：切回 redact_and_restore + 规则「卡纸」→[SHIFT]：出站含占位符、不含原文。
    await app.request(API_PATHS.SETTINGS_PII, {
      method: "PATCH",
      headers: { "content-type": "application/json", cookie },
      body: JSON.stringify({ mode: "redact_and_restore" }),
    });
    await app.request(API_PATHS.SETTINGS_PII_ITEMS, {
      method: "POST",
      headers: { "content-type": "application/json", cookie },
      body: JSON.stringify({
        name: "n2",
        match_type: "exact",
        pattern: "卡纸",
        placeholder: "[SHIFT]",
      }),
    });
    const before = model.requests.length;
    // 策略变化推进失效计数 → 排队时绑定新版本（本次入队即新版本，正常发送）。
    const r2 = await runOnce(app, cookie, ["notes/"]);
    expect(r2.status).toBe(200);
    await until(() => model.requests.length > before, 3000);
    await until(() => services.evidenceOrganizeRunner.pendingCount() === 0, 3000);
    const redactPayloads = model.requests.slice(before).join("\n");
    expect(redactPayloads).toContain("[SHIFT]");
    expect(redactPayloads).not.toContain("卡纸");
    model.stop();
  });

  it("fix7 必改1：在途批挂起 → PII 策略变更 → 放行：旧回答零落库零水位，新批按新策略重发", async () => {
    // 复核必改1真实场景：持续许可开启 → 模型挂起使一批在途 → 修改 PII 策略（新增
    // 规则）→ 放行模型。在途旧回答按失效计数核对被丢弃（零组零水位），重试按新策略
    // 重发新请求（出站文本已按新规则脱敏）。
    const vault = createTempVault("fix7-inflight-pii-");
    tmpDirs.push(vault.dir);
    fs.mkdirSync(path.join(vault.realDir, "notes"), { recursive: true });
    fs.writeFileSync(
      path.join(vault.realDir, "notes", "晚班.md"),
      "排练厅打印两张票，晚班怀疑卡纸。\n",
    );
    fs.writeFileSync(
      path.join(vault.realDir, "notes", "复查.md"),
      "排练厅打印两张票，复查排除卡纸。\n",
    );
    // 挂起模型：首个请求挂起直到放行；记录每个请求的原始出站文本。
    // 用对象持有 release 闭包：TS 控制流不会跨异步回调收窄普通变量（复核 TS2349）。
    const releaseHolder: { fn: (() => void) | null } = { fn: null };
    const gate = new Promise<void>((resolve) => {
      releaseHolder.fn = resolve;
    });
    const release = () => releaseHolder.fn?.();
    const requests: string[] = [];
    const server = http.createServer((req, res) => {
      let body = "";
      req.on("data", (chunk: Buffer) => {
        body += chunk;
      });
      req.on("end", async () => {
        const parsed = JSON.parse(body) as {
          messages?: Array<{ role?: string; content: string }>;
        };
        requests.push(parsed.messages?.find((m) => m.role === "user")?.content ?? "");
        if (requests.length === 1) {
          await gate; // 首请求挂起，制造在途窗口。
        }
        res.setHeader("content-type", "application/json");
        res.end(
          JSON.stringify({
            choices: [
              { message: { role: "assistant", content: '{"groups":[]}' }, finish_reason: "stop" },
            ],
          }),
        );
      });
    });
    await new Promise<void>((resolve) => {
      server.listen(0, "127.0.0.1", () => {
        servers.push(server);
        resolve();
      });
    });
    const address = server.address();
    const port = typeof address === "object" && address ? address.port : 0;
    const model = { requests, stop: () => server.close() };

    const { app, services, cookie } = await bootstrapOwnerApp(vault.realDir);
    const modelRes = await app.request(API_PATHS.SETTINGS_AI_MODELS, {
      method: "PATCH",
      headers: { "content-type": "application/json", cookie },
      body: JSON.stringify({
        default_model: { base_url: `http://127.0.0.1:${port}/v1`, model: "sim-m", api_key: "k" },
      }),
    });
    expect(modelRes.status).toBe(200);
    await scan(app, cookie);
    expect(await enableConsent(app, cookie, ["notes/"])).toBe(200);

    const r1 = await runOnce(app, cookie, ["notes/"]);
    expect(r1.status).toBe(200);
    await until(() => requests.length >= 1, 3000); // 在途：首请求已出站。
    const sendsBeforeChange = requests.length;

    // 在途窗口内修改 PII 策略（新增规则）→ 失效计数推进 → 旧批丢弃。
    await app.request(API_PATHS.SETTINGS_PII_ITEMS, {
      method: "POST",
      headers: { "content-type": "application/json", cookie },
      body: JSON.stringify({
        name: "n2",
        match_type: "exact",
        pattern: "卡纸",
        placeholder: "[SHIFT]",
      }),
    });

    release();
    // 旧批按失效计数核对被丢弃：零新增发送（请求保持 1 个——在途那次已出站不可撤回，
    // 但其回答不得落库），零组零水位。
    await until(() => services.evidenceOrganizeRunner.pendingCount() === 0, 5000);
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(requests.length).toBe(1);
    expect(requests[0]).not.toContain("[SHIFT]");
    // 组/水位零（响应均为无匹配空组），旧回答未落任何组。
    const groupRows = (
      services.collab as unknown as {
        db: { prepare: (s: string) => { get: (...a: never[]) => { c: number } } };
      }
    ).db
      .prepare("SELECT COUNT(*) AS c FROM evidence_groups")
      .get() as { c: number };
    expect(groupRows.c).toBe(0);
    // fix7 复核补充：机制失效时这里会写 1 行完成水位（旧回答落库）——修复后必须为 0。
    const staleWatermarkRows = (
      services.collab as unknown as {
        db: { prepare: (s: string) => { get: (...a: never[]) => { c: number } } };
      }
    ).db
      .prepare("SELECT COUNT(*) AS c FROM evidence_watermarks")
      .get() as { c: number };
    expect(staleWatermarkRows.c).toBe(0);

    // 标题后半段：再发起一次 runOnce → 新批按新策略真实重发（载荷含 [SHIFT]、零原文）。
    const r2 = await runOnce(app, cookie, ["notes/"]);
    expect(r2.status).toBe(200);
    await until(() => requests.length >= 2, 5000);
    expect(requests[1]).toContain("[SHIFT]");
    expect(requests[1]).not.toContain("卡纸");
    // 新批完成：按新输出版本记 1 行完成水位；组仍为零（空组响应）。
    await until(() => services.evidenceOrganizeRunner.pendingCount() === 0, 3000);
    const finalWatermarkRows = (
      services.collab as unknown as {
        db: { prepare: (s: string) => { get: (...a: never[]) => { c: number } } };
      }
    ).db
      .prepare("SELECT COUNT(*) AS c FROM evidence_watermarks")
      .get() as { c: number };
    expect(finalWatermarkRows.c).toBe(1);
    model.stop();
  });

  it("fix6 跨段回归：skip_document 命中同篇非召回段 → 整篇任何段不得出站", async () => {
    // 复现负责人负例：A 第 1 段「同题调查，夜间检修发现卡纸。」（召回段，无命中），
    // 第 2 段「海岛植物标本归档编号 ZXQ5917。」（非召回段，PII 规则命中）→ 整篇跳过，
    // A 任何段不得出站/入组/入水位；B 无跨篇可用匹配 → 亦零发送。
    const vault = createTempVault("fix6-crossseg-");
    tmpDirs.push(vault.dir);
    fs.mkdirSync(path.join(vault.realDir, "notes"), { recursive: true });
    fs.writeFileSync(
      path.join(vault.realDir, "notes", "A.md"),
      "同题调查，夜间检修发现卡纸。\n\n海岛植物标本归档编号 ZXQ5917。\n",
    );
    fs.writeFileSync(path.join(vault.realDir, "notes", "B.md"), "同题调查，复查排除卡纸。\n");
    const model = await startFakeModel('{"groups":[]}');
    const { app, services, cookie } = await bootstrapOwnerApp(vault.realDir);
    await configureLoopbackModel(app, cookie, model.port);
    await scan(app, cookie);
    expect(await enableConsent(app, cookie, ["notes/"])).toBe(200);
    await app.request(API_PATHS.SETTINGS_PII, {
      method: "PATCH",
      headers: { "content-type": "application/json", cookie },
      body: JSON.stringify({ mode: "skip_document" }),
    });
    await app.request(API_PATHS.SETTINGS_PII_ITEMS, {
      method: "POST",
      headers: { "content-type": "application/json", cookie },
      body: JSON.stringify({
        name: "specimen",
        match_type: "exact",
        pattern: "ZXQ5917",
        placeholder: "[已隐]",
      }),
    });
    const receipt = await runOnce(app, cookie, ["notes/"]);
    expect(receipt.status).toBe(200);
    await new Promise((resolve) => setTimeout(resolve, 300));
    await until(() => services.evidenceOrganizeRunner.pendingCount() === 0, 3000);
    await new Promise((resolve) => setTimeout(resolve, 100));
    // A 整篇跳过（命中在非召回段）；B 无跨篇可用匹配 → 全部零出站，零组零水位。
    expect(model.requests.length).toBe(0);
    // 载荷为零即证明：A 第 1 段（召回段）与 ZXQ5917（非召回段）均未出站。
    model.stop();
  });
});
