import { type ChildProcess, spawn } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  LOCAL_OWNER_AUTH_CONTEXT,
  McpPassageContextOutputSchema,
  McpSearchPassagesOutputSchema,
  McpToolNotFoundSchema,
} from "@cheeses/shared";
import { describe, expect, it } from "vitest";
import { createTempVault } from "../../../../../vitest.setup.js";
import { createApp } from "../../../src/app.js";
import { createDefaultOntologyFile } from "../../../src/core/loader-truth.js";
import { serializeYamlFile } from "../../../src/core/loader-yaml.js";
import { LocalSecurityManager } from "../../../src/core/local-security.js";
import { SqliteFtsReadModelStore } from "../../../src/core/sqlite-store.js";
import { VectorsSummaryOps } from "../../../src/core/vectors-summary-ops.js";
import { computePiiPolicyHash } from "../../../src/domains/ai/index.js";
import { SUMMARY_PROMPT_VERSION } from "../../../src/domains/summary/summary-pure.js";

/**
 * M10 stdio 独立入口真机冒烟（契约 07 §2.3 / AC-R10-01 / 复核切片 C P1-2 回归）：
 * - P1-2：外部注入 `CHEESES_LOG_LEVEL=debug`（shell/.env 传递形态）绝不能击穿
 *   stdout 零噪声——stdout 必须恰为 JSON-RPC 协议帧（initialize 握手 + tools/list
 *   恰 9 只读工具），日志行一律不得出现（入口无条件锁静默，pino 默认出口是 stdout）；
 * - fail-closed：`CHEESES_MCP_BEARER_TOKEN` 与安全文件令牌不一致 → 非零码退出且
 *   stdout 0 字节。
 * 全程 os.tmpdir() 隔离一次性库，绝不触碰真实笔记库；子进程显式回收防僵尸
 * （stdin 保持打开会让入口长驻，断言前必须先 kill 再等 exit）。
 */

const SERVER_DIR = fileURLToPath(new URL("../../../", import.meta.url));
const STUDIO_ENTRY = path.join(SERVER_DIR, "src", "mcp-stdio.ts");
const TSX_CLI = createRequire(import.meta.url).resolve("tsx/cli");

const FRAME_TIMEOUT_MS = 45_000;

interface StdioChild {
  readonly child: ChildProcess;
  /** 自 spawn 起累计的 stdout/stderr 文本（监听器即挂即收，与退出无关）。 */
  stdoutText: string;
  stderrText: string;
}

function spawnStdio(vaultRealDir: string, extraEnv: Record<string, string>): StdioChild {
  // 先剥离继承的令牌值，再由 extraEnv 显式决定是否注入
  const env: Record<string, string | undefined> = Object.fromEntries(
    Object.entries(process.env).filter(([key]) => key !== "CHEESES_MCP_BEARER_TOKEN"),
  );
  Object.assign(env, extraEnv);
  // --conditions=development：vitest 拉起的 tsx 子进程直消费 @cheeses/shared 源码（v3.2 #65-E）
  const child = spawn(process.execPath, [TSX_CLI, "--conditions=development", STUDIO_ENTRY], {
    cwd: SERVER_DIR,
    env,
    stdio: ["pipe", "pipe", "pipe"],
  });
  const handle: StdioChild = { child, stdoutText: "", stderrText: "" };
  child.stdout?.on("data", (chunk: Buffer) => {
    handle.stdoutText += chunk.toString("utf8");
  });
  child.stderr?.on("data", (chunk: Buffer) => {
    handle.stderrText += chunk.toString("utf8");
  });
  return handle;
}

/** 等待 stdout 出现指定数量的非空行（超时或进程早退即失败）。 */
function waitForStdoutLines(handle: StdioChild, minLines: number): Promise<string> {
  return new Promise((resolve, reject) => {
    const check = () => {
      const nonEmpty = handle.stdoutText.split("\n").filter((line) => line.trim().length > 0);
      return nonEmpty.length >= minLines ? nonEmpty.join("\n") : null;
    };
    const ready = check();
    if (ready !== null) {
      resolve(ready);
      return;
    }
    const onData = () => {
      const result = check();
      if (result !== null) {
        handle.child.stdout?.off("data", onData);
        clearTimeout(timer);
        resolve(result);
      }
    };
    const timer = setTimeout(() => {
      handle.child.stdout?.off("data", onData);
      reject(new Error(`等待 stdout 协议帧超时；已收集=${handle.stdoutText}`));
    }, FRAME_TIMEOUT_MS);
    handle.child.stdout?.on("data", onData);
    handle.child.once("exit", () => {
      clearTimeout(timer);
      const result = check();
      if (result === null) {
        reject(new Error(`stdio 进程提前退出；stdout=${handle.stdoutText}`));
      }
    });
  });
}

/** 等待子进程自退；超时仍存活才 SIGTERM（避免误杀尚在引导的 fail-closed 自退）。 */
async function waitForExit(handle: StdioChild, timeoutMs: number): Promise<void> {
  const { child } = handle;
  if (child.exitCode !== null || child.signalCode !== null) {
    return;
  }
  await new Promise<void>((resolve) => {
    const timer = setTimeout(() => {
      child.kill();
      resolve();
    }, timeoutMs);
    child.once("exit", () => {
      clearTimeout(timer);
      resolve();
    });
  });
}

/** 立即终止仍存活的子进程并等待退出（长驻会话回收用）。 */
async function killChild(handle: StdioChild): Promise<void> {
  const { child } = handle;
  if (child.exitCode !== null || child.signalCode !== null) {
    return;
  }
  child.kill();
  await new Promise<void>((resolve) => child.once("exit", () => resolve()));
}

describe("mcp-stdio 独立入口真机冒烟（P1-2 回归 + fail-closed）", () => {
  it("外部注入 CHEESES_LOG_LEVEL=debug 时 stdout 仍恰为 JSON-RPC 帧（initialize + tools/list 9 工具）", async () => {
    const vault = createTempVault("cheeses-stdio-debug-");
    fs.mkdirSync(path.join(vault.realDir, "notes"), { recursive: true });
    fs.writeFileSync(path.join(vault.realDir, "notes/a.md"), "第一行\n正文第二行\n", "utf8");

    const handle = spawnStdio(vault.realDir, {
      CHEESES_LIBRARY_DIR: vault.realDir,
      // 对抗注入：模拟用户 shell/.env 导出的调试日志级别（pino 默认出口 stdout）
      CHEESES_LOG_LEVEL: "debug",
    });
    try {
      handle.child.stdin?.write(
        `${JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "initialize",
          params: {
            protocolVersion: "2025-11-25",
            capabilities: {},
            clientInfo: { name: "vitest-stdio", version: "0.0.0" },
          },
        })}\n`,
      );
      handle.child.stdin?.write(
        `${JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/list" })}\n`,
      );
      const stdout = await waitForStdoutLines(handle, 2);

      const frames = stdout
        .split("\n")
        .map((line) => line.trim())
        .filter((line) => line.length > 0);
      expect(frames).toHaveLength(2);
      const initialized = JSON.parse(frames[0]!) as {
        id: number;
        result: { serverInfo: { name: string } };
      };
      expect(initialized.id).toBe(1);
      expect(initialized.result.serverInfo.name).toBe("cheeses-mcp");
      const tools = JSON.parse(frames[1]!) as { result: { tools: Array<{ name: string }> } };
      expect(tools.result.tools).toHaveLength(9);
      const toolNames = tools.result.tools.map((t) => t.name);
      expect(toolNames).toContain("search_passages");
      expect(toolNames).toContain("get_passage_context");
      // 先杀子进程（stdin 不关则入口长驻），再断言诊断全在 stderr
      await killChild(handle);
      expect(handle.stderrText).toContain("cheeses-mcp");
      expect(handle.stderrText).toContain("未设置 CHEESES_MCP_BEARER_TOKEN");
      // 零建库保证：vectors.sqlite 不存在时 stdio 绝不创建
      expect(fs.existsSync(path.join(vault.realDir, ".cheeses/vectors.sqlite"))).toBe(false);
    } finally {
      handle.child.stdin?.end();
      await killChild(handle);
    }
  }, 60_000);

  it("CHEESES_MCP_BEARER_TOKEN 与安全文件令牌不一致：非零码退出且 stdout 0 字节", async () => {
    const vault = createTempVault("cheeses-stdio-mismatch-");
    fs.mkdirSync(path.join(vault.realDir, "notes"), { recursive: true });
    fs.writeFileSync(path.join(vault.realDir, "notes/a.md"), "第一行\n正文第二行\n", "utf8");

    const handle = spawnStdio(vault.realDir, {
      CHEESES_LIBRARY_DIR: vault.realDir,
      CHEESES_MCP_BEARER_TOKEN: "deadbeef", // 长度/取值均与 64 位 hex 文件令牌不符
    });
    await waitForExit(handle, FRAME_TIMEOUT_MS);
    expect(handle.child.exitCode).toBe(2);
    expect(handle.stdoutText).toBe(""); // fail-closed 前零协议输出
    // M18（R19）：多令牌注册表认证失配（含旧令牌回落失配）一律 fail-closed 退出
    expect(handle.stderrText).toContain("fail-closed");
    // 首次 load 已生成安全文件（错配比对依据真实存在）
    expect(
      fs.readFileSync(path.join(vault.realDir, ".cheeses/local-security.json"), "utf8"),
    ).toMatch(/"mcp_bearer_token"/);
  }, 60_000);

  it("P0-3 回归：stdio 启动零真身写入，且同一长连接内撤回 MCP 开放域与轮换令牌立即生效", async () => {
    const vault = createTempVault("cheeses-stdio-live-sync-");
    const authDomainId = "d0000002-0000-4000-8000-000000000002";
    const conceptId = "c0000002-0000-4000-8000-000000000002";
    // v1.3（ADR-073）：MCP 开放边界唯一由 access_policy.mcp_exposure 声明（外部直改
    // ontology.yaml 后同一长连接内立即生效的保鲜语义不变）。
    const writeOntology = (mcpOpen: boolean) => {
      const base = createDefaultOntologyFile();
      fs.mkdirSync(path.join(vault.realDir, "ontology"), { recursive: true });
      fs.writeFileSync(
        path.join(vault.realDir, "ontology/ontology.yaml"),
        serializeYamlFile({
          ...base,
          domains: [
            ...base.domains,
            {
              id: authDomainId,
              name: "开放工程域",
              color: "sky",
              match_tags: [],
              linked_doc_ids: [],
              linked_dir_prefixes: [],
            },
          ],
          access_policy: {
            ai_processing: { allowed_dir_prefixes: [], allowed_doc_ids: [] },
            mcp_exposure: { allowed_domain_ids: mcpOpen ? [authDomainId] : [] },
          },
        }),
        "utf8",
      );
    };
    writeOntology(true);
    fs.mkdirSync(path.join(vault.realDir, "concepts"), { recursive: true });
    fs.writeFileSync(
      path.join(vault.realDir, "concepts/live-concept.md"),
      [
        "---",
        'spec_version: "1.0"',
        `id: "${conceptId}"`,
        "domain_ids:",
        `  - "${authDomainId}"`,
        'name: "实时同步概念"',
        "aliases: []",
        'summary: "用于验证 stdio 跨进程实时撤权。"',
        "tags: []",
        'certification: "certified"',
        "ontology_version: 1",
        "properties: {}",
        "evidence: []",
        "---",
        "",
        "# 实时同步概念",
        "",
        "## 要点",
        "- 要点一",
        "",
      ].join("\n"),
      "utf8",
    );
    const security = new LocalSecurityManager(vault.realDir);
    const initialToken = security.getSecurityFile().mcp_bearer_token;

    const handle = spawnStdio(vault.realDir, {
      CHEESES_LIBRARY_DIR: vault.realDir,
      CHEESES_MCP_BEARER_TOKEN: initialToken,
    });
    try {
      handle.child.stdin?.write(
        `${JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "initialize",
          params: {
            protocolVersion: "2025-11-25",
            capabilities: {},
            clientInfo: { name: "vitest-stdio-live", version: "0.0.0" },
          },
        })}\n`,
      );
      handle.child.stdin?.write(
        `${JSON.stringify({
          jsonrpc: "2.0",
          id: 2,
          method: "tools/call",
          params: { name: "check_readiness", arguments: {} },
        })}\n`,
      );
      await waitForStdoutLines(handle, 2);
      // 1) 物理零真身写：stdio 绝不得创建或改写 ontology/sources.yaml
      expect(fs.existsSync(path.join(vault.realDir, "ontology/sources.yaml"))).toBe(false);
      const firstLines = handle.stdoutText.split("\n").filter((l) => l.trim().length > 0);
      const firstReady = JSON.parse(
        (JSON.parse(firstLines[1]!) as { result: { content: Array<{ text: string }> } }).result
          .content[0]!.text,
      ) as { authorized_concepts_count: number };
      expect(firstReady.authorized_concepts_count).toBe(1);

      // 2) 外部撤回 MCP 开放域：同一长连接下一次 tools/call 必须立即归零（零陈旧脏读）
      await new Promise((r) => setTimeout(r, 30));
      writeOntology(false);
      handle.child.stdin?.write(
        `${JSON.stringify({
          jsonrpc: "2.0",
          id: 3,
          method: "tools/call",
          params: { name: "check_readiness", arguments: {} },
        })}\n`,
      );
      await waitForStdoutLines(handle, 3);
      const secondLines = handle.stdoutText.split("\n").filter((l) => l.trim().length > 0);
      const secondReady = JSON.parse(
        (JSON.parse(secondLines[2]!) as { result: { content: Array<{ text: string }> } }).result
          .content[0]!.text,
      ) as { authorized_concepts_count: number };
      expect(secondReady.authorized_concepts_count).toBe(0);

      // 3) 外部重置令牌：同一长连接下一次 tools/call 必须立即拒绝
      await new Promise((r) => setTimeout(r, 30));
      security.rotateToken();
      handle.child.stdin?.write(
        `${JSON.stringify({
          jsonrpc: "2.0",
          id: 4,
          method: "tools/call",
          params: { name: "check_readiness", arguments: {} },
        })}\n`,
      );
      await waitForStdoutLines(handle, 4);
      const thirdLines = handle.stdoutText.split("\n").filter((l) => l.trim().length > 0);
      const thirdFrame = JSON.parse(thirdLines[3]!) as {
        result?: { isError?: boolean };
        error?: unknown;
      };
      expect(thirdFrame.error !== undefined || thirdFrame.result?.isError === true).toBe(true);
    } finally {
      handle.child.stdin?.end();
      await killChild(handle);
    }
  }, 60_000);

  it("W4 回归：真实 stdio 子进程与 HTTP 同口径返回 L0/L1 摘要、not_generated、degraded_reason 且对 vectors.sqlite 零写入", async () => {
    const vault = createTempVault("cheeses-stdio-passages-");
    const writeNote = (rel: string, content: string) => {
      const abs = path.join(vault.realDir, rel);
      fs.mkdirSync(path.dirname(abs), { recursive: true });
      fs.writeFileSync(abs, content, "utf8");
    };
    writeNote(
      "open/guide.md",
      [
        "# Open Guide",
        "",
        "stdiopasskey summarized passage content here.",
        "",
        "stdiopasskey unsummarized passage content here.",
        "",
      ].join("\n"),
    );
    writeNote(
      "closed/secret.md",
      ["# Closed Secret", "", "stdiopasskey closed secret passage must never leak.", ""].join("\n"),
    );

    const { services } = createApp({
      libraryRealDir: vault.realDir,
      watcherEnabled: false,
      authMode: "disabled_local_only",
    });
    await services.system.initializeOnBoot();

    const openDoc = services.store.getDocumentByRelPath("open/guide.md")!;
    const closedDoc = services.store.getDocumentByRelPath("closed/secret.md")!;
    const openPassages = [...(services.store.passages?.iterateAll() ?? [])]
      .filter((p) => p.document_id === openDoc.document.id)
      .sort((a, b) => a.start_line - b.start_line);
    const summarizedPassage = openPassages.find((p) => p.start_line === 3)!;
    const unsummarizedPassage = openPassages.find((p) => p.start_line === 5)!;
    const closedPassage = [...(services.store.passages?.iterateAll() ?? [])].find(
      (p) => p.document_id === closedDoc.document.id && p.start_line === 3,
    )!;

    services.ai.updateAiModels({
      overrides: {
        summary: { base_url: "http://127.0.0.1:11434/v1", model: "qwen2.5:7b", api_key: "" },
      },
    });
    services.summaryConsent.enable(LOCAL_OWNER_AUTH_CONTEXT, { local_dir_prefixes: ["open"] });
    await services.accessPolicy.updateAccessPolicy(
      { passage_exposure: { enabled: true, allowed_dir_prefixes: ["open"] } },
      LOCAL_OWNER_AUTH_CONTEXT,
    );

    const summaryOps = new VectorsSummaryOps(services.vectors);
    summaryOps.upsertSummary({
      passageId: summarizedPassage.passage_id,
      documentId: openDoc.document.id,
      contentHash: openDoc.document.content_hash,
      passageHash: summarizedPassage.passage_hash,
      startLine: summarizedPassage.start_line,
      endLine: summarizedPassage.end_line,
      modelId: "qwen2.5:7b",
      promptVer: SUMMARY_PROMPT_VERSION,
      piiPolicyHash: computePiiPolicyHash(services.localSecurity.getPiiConfig()),
      l0Text: "stdio L0 摘要：已授权摘要",
      l1Facts: ["事实A：stdio 与 HTTP 共享 L0/L1 投影"],
      status: "ready",
    });

    const token = services.localSecurity.getSecurityFile().mcp_bearer_token;
    services.summaryQueue.dispose();
    services.embeddingQueue.dispose();
    if (services.store instanceof SqliteFtsReadModelStore) {
      services.store.close();
    }
    services.collab.close();

    const vectorsPath = path.join(vault.realDir, ".cheeses/vectors.sqlite");
    const vectorsBytesBefore = fs.readFileSync(vectorsPath);
    const vectorsHashBefore = crypto.createHash("sha256").update(vectorsBytesBefore).digest("hex");
    const vectorsMtimeBefore = fs.statSync(vectorsPath).mtimeMs;

    const handle = spawnStdio(vault.realDir, {
      CHEESES_LIBRARY_DIR: vault.realDir,
      CHEESES_MCP_BEARER_TOKEN: token,
    });
    try {
      const send = (payload: unknown) => {
        handle.child.stdin?.write(`${JSON.stringify(payload)}\n`);
      };
      send({
        jsonrpc: "2.0",
        id: 1,
        method: "initialize",
        params: {
          protocolVersion: "2025-11-25",
          capabilities: {},
          clientInfo: { name: "vitest-stdio-passages", version: "0.0.0" },
        },
      });
      send({
        jsonrpc: "2.0",
        id: 2,
        method: "tools/call",
        params: {
          name: "search_passages",
          arguments: { query: "stdiopasskey", detail_level: "l1", limit: 10 },
        },
      });
      send({
        jsonrpc: "2.0",
        id: 3,
        method: "tools/call",
        params: {
          name: "get_passage_context",
          arguments: {
            passage_id: summarizedPassage.passage_id,
            detail_level: "l1",
            before: 0,
            after: 1,
          },
        },
      });
      send({
        jsonrpc: "2.0",
        id: 4,
        method: "tools/call",
        params: {
          name: "get_passage_context",
          arguments: {
            passage_id: closedPassage.passage_id,
            detail_level: "l1",
            before: 0,
            after: 0,
          },
        },
      });

      const stdout = await waitForStdoutLines(handle, 4);
      const frames = stdout
        .split("\n")
        .map((l) => l.trim())
        .filter((l) => l.length > 0)
        .map(
          (l) =>
            JSON.parse(l) as {
              id: number;
              result: { structuredContent?: unknown; content: Array<{ text: string }> };
            },
        );
      const parseStructured = (id: number) => {
        const frame = frames.find((f) => f.id === id)!;
        return frame.result.structuredContent ?? JSON.parse(frame.result.content[0]!.text);
      };

      const searchOut = McpSearchPassagesOutputSchema.parse(parseStructured(2));
      expect(searchOut.total).toBe(2);
      expect(searchOut.recall_route).toBe("fts_only");
      expect(searchOut.degraded_reason).toBe("embedding_not_configured");
      expect(JSON.stringify(searchOut)).not.toContain("closed/secret.md");

      const readyItem = searchOut.items.find(
        (item) => item.passage_id === summarizedPassage.passage_id,
      );
      expect(readyItem?.excerpt).toBe("stdio L0 摘要：已授权摘要");
      expect(readyItem?.summary_status).toBe("ready");
      expect(readyItem?.l0).toBe("stdio L0 摘要：已授权摘要");
      expect(readyItem?.l1_facts).toEqual(["事实A：stdio 与 HTTP 共享 L0/L1 投影"]);

      const unsumItem = searchOut.items.find(
        (item) => item.passage_id === unsummarizedPassage.passage_id,
      );
      expect(unsumItem?.summary_status).toBe("not_generated");
      expect(unsumItem?.l0).toBeNull();
      expect(unsumItem?.l1_facts).toEqual([]);

      const foundCtx = McpPassageContextOutputSchema.parse(parseStructured(3));
      expect(foundCtx.status).toBe("FOUND");
      if (foundCtx.status === "FOUND") {
        expect(foundCtx.target.passage_id).toBe(summarizedPassage.passage_id);
        expect(foundCtx.target.summary_status).toBe("ready");
        expect(foundCtx.target.l0).toBe("stdio L0 摘要：已授权摘要");
        expect(foundCtx.after).toHaveLength(1);
        expect(foundCtx.after[0]?.passage_id).toBe(unsummarizedPassage.passage_id);
        expect(foundCtx.after[0]?.summary_status).toBe("not_generated");
      }

      const closedCtx = McpToolNotFoundSchema.parse(parseStructured(4));
      expect(closedCtx.status).toBe("NOT_FOUND");

      await killChild(handle);
      const vectorsHashAfter = crypto
        .createHash("sha256")
        .update(fs.readFileSync(vectorsPath))
        .digest("hex");
      expect(vectorsHashAfter).toBe(vectorsHashBefore);
      expect(fs.statSync(vectorsPath).mtimeMs).toBe(vectorsMtimeBefore);
      const walPath = `${vectorsPath}-wal`;
      if (fs.existsSync(walPath)) {
        expect(fs.statSync(walPath).size).toBe(0);
      }
    } finally {
      handle.child.stdin?.end();
      await killChild(handle);
    }
  }, 60_000);
});
