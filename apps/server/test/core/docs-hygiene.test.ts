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

const MAX_CONTRACTS_TOTAL_BYTES = 80 * 1024;
const MAX_AGENTS_LINES = 100;
const MAX_ACTIVE_RELEASE_LINES = 150;

function listMarkdownFiles(dir: string): string[] {
  return fs
    .readdirSync(dir)
    .filter((f) => f.endsWith(".md"))
    .sort()
    .map((f) => path.join(dir, f));
}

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
 * 1. `AGENTS.md` ≤ 100 行，活契约总计 ≤ 80KB，防文档回涨拖垮上下文；
 * 2. `12-决策台账ADR.md` 表格内 ADR 编号严格唯一，防并发撞号；
 * 3. 核心文档反引号引用的仓内路径必须真实存在，防死链接漂移；
 * 4. 当期版本切片 ≤ 150 行且每条验收项必须绑定真实测试路径或显式标「人工」。
 */
describe("docs hygiene guard (ADR-101)", () => {
  it("keeps AGENTS.md <= 100 lines and live contracts total <= 80KB", () => {
    const agentsLines = fs.readFileSync(AGENTS_MD, "utf8").split("\n").length;
    expect(agentsLines).toBeLessThanOrEqual(MAX_AGENTS_LINES);

    const contractFiles = listMarkdownFiles(CONTRACTS_DIR);
    expect(contractFiles.length).toBeGreaterThan(0);
    const totalBytes = contractFiles.reduce((sum, f) => sum + fs.statSync(f).size, 0);
    expect(totalBytes).toBeLessThanOrEqual(MAX_CONTRACTS_TOTAL_BYTES);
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
