import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";

const REPO_ROOT = path.resolve(import.meta.dirname, "../../../..");
const CONTRACTS_DIR = path.join(REPO_ROOT, "docs/contracts");
const RELEASES_DIR = path.join(REPO_ROOT, "docs/releases");
const AGENTS_MD = path.join(REPO_ROOT, "AGENTS.md");
const UI_CHECKLIST_MD = path.join(REPO_ROOT, "docs/UI-CHECKLIST.md");

const MAX_REQUIREMENT_BYTES = 80 * 1024;
const REQUIREMENTS = "01-需求与黄金剧本.md";
const INTERACTIONS = "07-交互动作与接口视觉.md";
const MAX_AGENTS_LINES = 100;
const MAX_ACTIVE_RELEASE_LINES = 150;

function listMarkdownFiles(dir: string): string[] {
  return fs
    .readdirSync(dir)
    .filter((f) => f.endsWith(".md"))
    .sort()
    .map((f) => path.join(dir, f));
}

const contextScript = path.join(REPO_ROOT, "scripts/reuse/context.mjs");
type Contracts = Record<string, string>;
const {
  contractReadBytes,
  selectContext,
}: {
  contractReadBytes(contracts: Contracts): Map<string, number>;
  selectContext(contracts: Contracts, id: string, full?: boolean): string;
} = await import(contextScript);

function getLatestReleaseSlice(): string {
  const files = fs
    .readdirSync(RELEASES_DIR)
    .filter((f) => /^v\d+\.\d+\.md$/.test(f))
    .sort((a, b) => {
      const [am, an] = a.slice(1, -3).split(".").map(Number);
      const [bm, bn] = b.slice(1, -3).split(".").map(Number);
      return (am ?? 0) !== (bm ?? 0) ? (am ?? 0) - (bm ?? 0) : (an ?? 0) - (bn ?? 0);
    });
  const latest = files.at(-1);
  if (!latest) {
    throw new Error("No docs/releases/vX.Y.md found");
  }
  return path.join(RELEASES_DIR, latest);
}

/**
 * 文档工程守卫（ADR-101）：
 * 1. `AGENTS.md` ≤ 100 行，多需求逐个装载，每次公共基线与单个需求合计 ≤ 80 KiB；
 * 2. `12-决策台账ADR.md` 表格内 ADR 编号严格唯一，防并发撞号；
 * 3. 核心文档反引号引用的仓内路径必须真实存在，防死链接漂移；
 * 4. 当期版本切片 ≤ 150 行且每条验收项必须绑定真实测试路径或显式标「人工」。
 */
describe("docs hygiene guard (ADR-101)", () => {
  it("keeps AGENTS.md <= 100 lines", () => {
    const agentsLines = fs.readFileSync(AGENTS_MD, "utf8").split("\n").length;
    expect(agentsLines).toBeLessThanOrEqual(MAX_AGENTS_LINES);
  });

  it("keeps each requirement's live contract read within 80 KiB", () => {
    const contractFiles = listMarkdownFiles(CONTRACTS_DIR);
    expect(contractFiles.length).toBeGreaterThan(0);
    const contracts = Object.fromEntries(
      contractFiles.map((file) => [path.basename(file), fs.readFileSync(file, "utf8")]),
    );
    for (const [id, bytes] of contractReadBytes(contracts)) {
      expect(bytes, id).toBeLessThanOrEqual(MAX_REQUIREMENT_BYTES);
    }
  });

  it("prints selected rows, includes the baseline on request and rejects unknown IDs", () => {
    const run = (...args: string[]) => spawnSync(process.execPath, [contextScript, ...args]);
    const selected = run("R24");
    expect(selected.status).toBe(0);
    expect(selected.stdout.toString().startsWith("| `R24` |")).toBe(true);
    const full = run("R24", "--full");
    expect(full.status).toBe(0);
    expect(full.stdout.length).toBeGreaterThan(selected.stdout.length);
    expect(full.stdout.length).toBeLessThanOrEqual(MAX_REQUIREMENT_BYTES);
    const invalid = run("R99999", "--full");
    expect(invalid.status).toBe(1);
    expect(invalid.stdout.length).toBe(0);
  });

  it("counts all six AC and fifteen UI rows together but loads other requirements separately", () => {
    const header = "| 编号 | 能力域 | 边界 |\n| :--- | :--- | :--- |\n";
    const summary = "| `R24` | 证据 | 记录 |\n";
    const ac = Array.from(
      { length: 6 },
      (_, i) => `| AC-R24-0${i + 1} | 用户场景 | 预期结果 | 异常边界 |\r\n`,
    ).join("");
    const ui = Array.from(
      { length: 15 },
      (_, i) =>
        `| UI-R24-${String(i + 1).padStart(2, "0")} | AC-R24-01, AC-R24-02,AC-R24-03 | 入口 | 动作 | 反馈 |`,
    ).join("\n");
    const other = "| `R123` | 搜索 | 检索 |\n| AC-R123-01 | 搜索 | 命中 | 无结果 |\n";
    const padding = MAX_REQUIREMENT_BYTES - Buffer.byteLength(header + summary + ac + ui);
    const fixture = (extra: number) => ({
      [REQUIREMENTS]: header + summary + other + ac,
      [INTERACTIONS]: ui,
      "06.md": "x".repeat(padding + extra),
    });
    const read = (extra: number) => contractReadBytes(fixture(extra));
    expect(selectContext(fixture(0), "R24")).toBe(summary + ac + ui);
    expect(selectContext(fixture(0), "R123", true)).toBe(header + other + "x".repeat(padding));
    expect(read(0).get("R24")).toBe(MAX_REQUIREMENT_BYTES);
    expect(read(0).get("R123")).toBe(padding + Buffer.byteLength(header + other));
    expect(read(1).get("R24")).toBe(MAX_REQUIREMENT_BYTES + 1);
  });

  it("preserves design table formatting and charges mixed AC lists only to their requirement", () => {
    const header = "|编号|能力域|边界|\n|---|---|---|\n";
    const summary = " |R24|证据|记录|\n";
    const ac = "|`AC-R24-01`|查看|显示|异常|\n|AC-R24-02|搜索|返回|失败|\n";
    const ui =
      "  |\t`UI-R24-01`　|`AC-R24-01`， `AC-R24-02`|入口页|查看\\|搜索|显示结果|  \r\n" +
      "|UI-R24-02|`AC-R24-01，AC-R24-02`|首页|检索|显示结果|";
    const contracts = { [REQUIREMENTS]: header + summary + ac, [INTERACTIONS]: ui };
    expect(selectContext(contracts, "R24")).toBe(summary + ac + ui);
    expect(contractReadBytes(contracts).get("公共基线")).toBe(Buffer.byteLength(header));
  });

  it("requires a unique visible summary even when AC and UI rows exist", () => {
    const header = "| 编号 | 能力域 | 边界 |\n";
    const summary = "| `R1` | A | B |\n";
    const ac = "| AC-R1-01 | 搜索 | 返回 | 失败 |\n";
    const ui = "| UI-R1-01 | AC-R1-01 | 首页 | 查询 | 结果 |";
    for (const rows of [
      "",
      `${summary}|R1|C|D|\n`,
      `<!--\n${summary}-->\n`,
      `~~~\n${header}${summary}~~~\n`,
    ]) {
      const contracts = { [REQUIREMENTS]: header + rows + ac, [INTERACTIONS]: ui };
      expect(() => selectContext(contracts, "R1")).toThrow(/未知需求/);
      expect(() => selectContext(contracts, "R1", true)).toThrow(/未知需求/);
      expect(contractReadBytes(contracts)).toEqual(
        new Map([["公共基线", Buffer.byteLength(header + rows + ac + ui)]]),
      );
    }
  });

  it("keeps duplicate summaries, malformed rows, prose and misplaced IDs in the baseline", () => {
    const ac = "| AC-R1-01 | 场景 | 结果 | 异常 |\n";
    const contracts = {
      [REQUIREMENTS]: [
        "| 编号 | 能力域 | 边界 |",
        "| :--- | :--- | :--- |",
        "| `R1` | A | B |",
        "| `R1` | C | D |",
        "",
        "| `R2` | A | B |",
        `引用 ${ac}`,
        "| AC-R1-02 | A |  | B |",
        "| AC-R1-03 | A | B | C | D |",
        "| UI-R1-01 | AC-R1-01 | A | B | C |",
      ].join("\n"),
      [INTERACTIONS]: `${ac}| UI-R1-02 | AC-R2-01 | A | B | C |`,
      "12.md": ac,
    };
    const total = Buffer.byteLength(Object.values(contracts).join(""));
    expect(contractReadBytes(contracts)).toEqual(new Map([["公共基线", total]]));
  });

  it("enforces unique ADR IDs in docs/contracts/12-决策台账ADR.md", () => {
    const adrFile = path.join(CONTRACTS_DIR, "12-决策台账ADR.md");
    const content = fs.readFileSync(adrFile, "utf8");
    const seen = new Set<string>();
    const duplicates: string[] = [];
    for (const line of content.split("\n")) {
      const m = /^\|\s*\*\*(ADR-[\d/–-]+)\*\*\s*\|/.exec(line.trim());
      if (!m?.[1]) continue;
      if (seen.has(m[1])) {
        duplicates.push(m[1]);
      }
      seen.add(m[1]);
    }
    expect(duplicates).toEqual([]);
  });

  it("verifies all concrete repo paths referenced in AGENTS.md, UI-CHECKLIST.md, and docs/contracts/*.md exist", () => {
    const filesToCheck = [AGENTS_MD, UI_CHECKLIST_MD, ...listMarkdownFiles(CONTRACTS_DIR)];
    const missing: string[] = [];
    const repoPathRe = /`((?:docs|apps|packages|tests|\.githooks)\/[^`\s*{}<>]+)`/g;
    for (const file of filesToCheck) {
      const content = fs.readFileSync(file, "utf8");
      for (const match of content.matchAll(repoPathRe)) {
        const raw = match[1];
        if (!raw || raw.includes("vX.Y") || raw.includes("X.Y")) continue;
        const cleaned = raw.replace(/\/+$/, "");
        if (!fs.existsSync(path.join(REPO_ROOT, cleaned))) {
          missing.push(`${path.relative(REPO_ROOT, file)} -> ${cleaned}`);
        }
      }
    }
    expect(missing).toEqual([]);
  });

  it("ensures latest release slice is <= 150 lines and every acceptance item cites a real test or 人工", () => {
    const latestFile = getLatestReleaseSlice();
    const content = fs.readFileSync(latestFile, "utf8");
    const lines = content.split("\n");
    expect(lines.length).toBeLessThanOrEqual(MAX_ACTIVE_RELEASE_LINES);

    const unbound: string[] = [];
    const testPathRe = /`((?:apps|tests)\/[^`\s]+\.(?:test|spec)\.[tj]sx?)`/g;
    for (const line of lines) {
      if (!/^\s*-\s*\[[ xX]\]/.test(line)) continue;
      const matches = [...line.matchAll(testPathRe)].map((m) => m[1]!).filter(Boolean);
      const hasValidTest =
        matches.length > 0 && matches.every((p) => fs.existsSync(path.join(REPO_ROOT, p)));
      const hasManualMark = line.includes("人工");
      if (!hasValidTest && !hasManualMark) {
        unbound.push(line.trim());
      }
    }
    expect(unbound).toEqual([]);
  });

  it("blocks commits containing GitHub closing keywords + #N in .githooks/pre-push while allowing plain #N", () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "cheeses-prepush-"));
    try {
      const binDir = path.join(tmpDir, "bin");
      fs.mkdirSync(binDir, { recursive: true });
      const pnpmShStub = path.join(binDir, "pnpm");
      fs.writeFileSync(pnpmShStub, "#!/bin/sh\nexit 0\n", "utf8");
      fs.chmodSync(pnpmShStub, 0o755);
      if (process.platform === "win32") {
        fs.writeFileSync(path.join(binDir, "pnpm.cmd"), "@echo off\r\nexit /b 0\r\n", "utf8");
      }

      const stripGitEnv = (source: NodeJS.ProcessEnv, excludePath = false) =>
        Object.fromEntries(
          Object.entries(source).filter(([k]) => {
            const upper = k.toUpperCase();
            if (upper.startsWith("GIT_")) return false;
            if (excludePath && upper === "PATH") return false;
            return true;
          }),
        );

      const repoDir = path.join(tmpDir, "repo");
      fs.mkdirSync(repoDir, { recursive: true });
      const gitEnv = stripGitEnv(process.env);
      const runGit = (args: string[]) =>
        execFileSync("git", args, { cwd: repoDir, encoding: "utf8", env: gitEnv }).trim();

      runGit(["init"]);
      runGit(["config", "user.email", "test@example.com"]);
      runGit(["config", "user.name", "Test User"]);
      fs.writeFileSync(path.join(repoDir, "a.txt"), "1\n", "utf8");
      runGit(["add", "a.txt"]);
      runGit(["commit", "-m", "chore: base"]);
      const baseSha = runGit(["rev-parse", "HEAD"]);

      const hookEnv = stripGitEnv(process.env, true);
      const existingPath = process.env.PATH ?? process.env.Path ?? "";
      hookEnv.PATH = `${binDir}${path.delimiter}${existingPath}`;

      const runHook = (headSha: string) =>
        spawnSync("sh", [path.join(REPO_ROOT, ".githooks/pre-push")], {
          cwd: repoDir,
          input: `refs/heads/main ${headSha} refs/heads/main ${baseSha}\n`,
          encoding: "utf8",
          env: hookEnv,
        });

      // 1. 仅写编号：放行
      fs.writeFileSync(path.join(repoDir, "a.txt"), "2\n", "utf8");
      runGit(["add", "a.txt"]);
      runGit(["commit", "-m", "fix(web): handle edge case (#127)"]);
      expect(runHook(runGit(["rev-parse", "HEAD"])).status).toBe(0);

      // 2. 中文「参考 #12」：放行
      fs.writeFileSync(path.join(repoDir, "a.txt"), "3\n", "utf8");
      runGit(["add", "a.txt"]);
      runGit(["commit", "-m", "docs: 参考 #12 补充说明"]);
      expect(runHook(runGit(["rev-parse", "HEAD"])).status).toBe(0);

      // 3. 含关闭关键字：拦截
      fs.writeFileSync(path.join(repoDir, "a.txt"), "4\n", "utf8");
      runGit(["add", "a.txt"]);
      runGit(["commit", "-m", "fix: resolve issue", "-m", "Closes #127"]);
      const blocked = runHook(runGit(["rev-parse", "HEAD"]));
      expect(blocked.status).not.toBe(0);
      expect(`${blocked.stdout}${blocked.stderr}`).toContain("看板关闭纪律");
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("blocks GitHub closing keywords when pushing a new branch in a SHA-256 repository", () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "cheeses-prepush-sha256-"));
    try {
      const binDir = path.join(tmpDir, "bin");
      fs.mkdirSync(binDir, { recursive: true });
      const pnpmShStub = path.join(binDir, "pnpm");
      fs.writeFileSync(pnpmShStub, "#!/bin/sh\nexit 0\n", "utf8");
      fs.chmodSync(pnpmShStub, 0o755);
      if (process.platform === "win32") {
        fs.writeFileSync(path.join(binDir, "pnpm.cmd"), "@echo off\r\nexit /b 0\r\n", "utf8");
      }

      const stripGitEnv = (source: NodeJS.ProcessEnv, excludePath = false) =>
        Object.fromEntries(
          Object.entries(source).filter(([k]) => {
            const upper = k.toUpperCase();
            if (upper.startsWith("GIT_")) return false;
            if (excludePath && upper === "PATH") return false;
            return true;
          }),
        );

      const repoDir = path.join(tmpDir, "repo");
      fs.mkdirSync(repoDir, { recursive: true });
      const gitEnv = stripGitEnv(process.env);
      const runGit = (args: string[]) =>
        execFileSync("git", args, { cwd: repoDir, encoding: "utf8", env: gitEnv }).trim();

      runGit(["init", "--object-format=sha256"]);
      runGit(["config", "user.email", "test@example.com"]);
      runGit(["config", "user.name", "Test User"]);
      fs.writeFileSync(path.join(repoDir, "a.txt"), "1\n", "utf8");
      runGit(["add", "a.txt"]);
      runGit(["commit", "-m", "fix: auto-close attempt", "-m", "Closes #155"]);
      const headSha = runGit(["rev-parse", "HEAD"]);
      expect(headSha).toHaveLength(64);

      const hookEnv = stripGitEnv(process.env, true);
      const existingPath = process.env.PATH ?? process.env.Path ?? "";
      hookEnv.PATH = `${binDir}${path.delimiter}${existingPath}`;

      const zeroSha256 = "0".repeat(64);
      const blocked = spawnSync("sh", [path.join(REPO_ROOT, ".githooks/pre-push")], {
        cwd: repoDir,
        input: `refs/heads/feat/new ${headSha} refs/heads/feat/new ${zeroSha256}\n`,
        encoding: "utf8",
        env: hookEnv,
      });
      expect(blocked.status).not.toBe(0);
      expect(`${blocked.stdout}${blocked.stderr}`).toContain("看板关闭纪律");
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("blocks new page components exactly when check-reuse reports page errors, whatever preview tags exist", () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "cheeses-prepush-preview-"));
    try {
      const binDir = path.join(tmpDir, "bin");
      fs.mkdirSync(binDir, { recursive: true });
      const pnpmShStub = path.join(binDir, "pnpm");
      fs.writeFileSync(pnpmShStub, "#!/bin/sh\nexit 0\n", "utf8");
      fs.chmodSync(pnpmShStub, 0o755);
      if (process.platform === "win32") {
        fs.writeFileSync(path.join(binDir, "pnpm.cmd"), "@echo off\r\nexit /b 0\r\n", "utf8");
      }

      const stripGitEnv = (source: NodeJS.ProcessEnv, excludePath = false) =>
        Object.fromEntries(
          Object.entries(source).filter(([k]) => {
            const upper = k.toUpperCase();
            if (upper.startsWith("GIT_")) return false;
            if (excludePath && upper === "PATH") return false;
            return true;
          }),
        );

      const repoDir = path.join(tmpDir, "repo");
      fs.mkdirSync(repoDir, { recursive: true });
      const gitEnv = stripGitEnv(process.env);
      const runGit = (args: string[]) =>
        execFileSync("git", args, { cwd: repoDir, encoding: "utf8", env: gitEnv }).trim();

      runGit(["init", "-b", "main"]);
      runGit(["config", "user.email", "test@example.com"]);
      runGit(["config", "user.name", "Test User"]);
      fs.mkdirSync(path.join(repoDir, "docs/releases"), { recursive: true });
      fs.writeFileSync(path.join(repoDir, "docs/releases/v3.6.md"), "# v3.6\n", "utf8");
      // 复用门禁桩：报告新增页面缺少活跃规格。钩子只按 check-reuse 的 pages.errors 判定。
      const gateStub = (errors: string[]) =>
        fs.writeFileSync(
          path.join(repoDir, "scripts/check-reuse.mjs"),
          `console.log(JSON.stringify(${JSON.stringify({
            ok: errors.length === 0,
            route: "check",
            active_specs: [],
            errors,
            pages: { added: ["apps/web/src/features/demo/DemoView.tsx"], errors },
          })}));\n`,
          "utf8",
        );
      fs.mkdirSync(path.join(repoDir, "scripts"), { recursive: true });
      gateStub(["新增页面组件 apps/web/src/features/demo/DemoView.tsx 缺少活跃规格"]);
      runGit(["add", "."]);
      runGit(["commit", "-m", "chore: base"]);
      const baseSha = runGit(["rev-parse", "HEAD"]);
      // 模拟历史已合入 main 的旧签收标签 + origin/main 追踪引用
      runGit(["tag", "preview/v3.6-approved"]);
      runGit(["update-ref", "refs/remotes/origin/main", baseSha]);

      // 新分支新增页面组件，门禁报页面错误 -> 拦截，历史标签和分支标签都不能代替签收
      runGit(["checkout", "-b", "feat/new-page"]);
      fs.mkdirSync(path.join(repoDir, "apps/web/src/features/demo"), { recursive: true });
      fs.writeFileSync(
        path.join(repoDir, "apps/web/src/features/demo/DemoView.tsx"),
        "export const DemoView = () => null;\n",
        "utf8",
      );
      runGit(["add", "."]);
      runGit(["commit", "-m", "feat(web): add demo view"]);
      const headSha = runGit(["rev-parse", "HEAD"]);

      const hookEnv = stripGitEnv(process.env, true);
      const existingPath = process.env.PATH ?? process.env.Path ?? "";
      hookEnv.PATH = `${binDir}${path.delimiter}${existingPath}`;

      const zeroSha = "0".repeat(headSha.length);
      const blocked = spawnSync("sh", [path.join(REPO_ROOT, ".githooks/pre-push")], {
        cwd: repoDir,
        input: `refs/heads/feat/new-page ${headSha} refs/heads/feat/new-page ${zeroSha}\n`,
        encoding: "utf8",
        env: hookEnv,
      });
      expect(blocked.status).not.toBe(0);
      expect(`${blocked.stdout}${blocked.stderr}`).toContain("预览签收闸门");
      expect(blocked.stdout).toContain("DemoView.tsx 缺少活跃规格");

      runGit(["tag", "preview/demo-approved"]);
      const tagged = spawnSync("sh", [path.join(REPO_ROOT, ".githooks/pre-push")], {
        cwd: repoDir,
        input: `refs/heads/feat/new-page ${headSha} refs/heads/feat/new-page ${zeroSha}\n`,
        encoding: "utf8",
        env: hookEnv,
      });
      expect(tagged.status).not.toBe(0);

      // 门禁不再报页面错误（规格已签收）-> 放行
      gateStub([]);
      const allowed = spawnSync("sh", [path.join(REPO_ROOT, ".githooks/pre-push")], {
        cwd: repoDir,
        input: `refs/heads/feat/new-page ${headSha} refs/heads/feat/new-page ${zeroSha}\n`,
        encoding: "utf8",
        env: hookEnv,
      });
      expect(allowed.status).toBe(0);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
