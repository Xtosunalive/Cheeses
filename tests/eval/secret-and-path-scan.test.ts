import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

/**
 * M19 ARE `CREDENTIAL_ISOLATION`（契约 `07 §2.5` / ADR-099）：
 * 「零密钥、零本机绝对路径」全量扫描测试（纯正则 + node:fs，零新增依赖）。
 *
 * 扫描范围：`tests/**`（全部夹具/快照/数据文件）与 `docs/**`（contracts / releases / reviews 等全部文本），
 * 排除 node_modules、构建产物目录、二进制文件与锁文件。
 *
 * 断言口径（宁可精确、低误报）：
 * - 零本机绝对路径：`/Users/<name>/`、`/home/<name>/`、`/root/`（天然覆盖 `file:///Users/...` 形态）；
 * - 零密钥：仅高置信度密钥形态（OpenAI / Anthropic / AWS / Slack / GitHub / PEM 私钥块 /
 *   `api key = "字面量"` 显式赋值），不对低熵字符串泛报；
 * - 占位豁免：按「命中片段本身」判定（不按整行判定，避免同行注释含占位词而漏报真实密钥），
 *   命中片段含 `<...>` / `placeholder` / `your-...` / `xxx` / `{{...}}` / `${...}` / `REDACTED` /
 *   `EXAMPLE` / `example.com` / `dummy` / `sample` / `fake` 等明显占位符时豁免。
 *
 * 处置约定：命中若落在冻结切片（`docs/releases/` 旧版）或 `docs/contracts/**` 须停手上报用户裁决；
 * `docs/reviews/**` 与 `tests/**` 非冻结夹具就地脱敏（替换为相对路径或 `<REDACTED>` 占位）。
 *
 * 范围边界：备份导出包产物（运行时生成）的零密钥断言属 Wave 2 后续 API 级测试，本测试不覆盖。
 *
 * 自命中规避：本文件自身豁免扫描；模式正则以转义/字符类形式书写、自检夹具以字符串拼接构造，
 * 即使豁免失效，源码文本也不含可被自身匹配的字面量。
 */

const REPO_ROOT = path.resolve(import.meta.dirname, "../..");
const SELF_FILE = path.resolve(import.meta.dirname, "secret-and-path-scan.test.ts");

const SCAN_ROOTS = ["tests", "docs"] as const;

/** 排除的目录名（依赖、构建产物与测试输出） */
const EXCLUDED_DIR_NAMES = new Set([
  "node_modules",
  "dist",
  "build",
  "coverage",
  ".git",
  "test-results",
  "playwright-report",
]);

/** 二进制扩展名（不做文本扫描） */
const BINARY_EXTENSIONS = new Set([
  ".png",
  ".jpg",
  ".jpeg",
  ".gif",
  ".webp",
  ".ico",
  ".bmp",
  ".icns",
  ".pdf",
  ".zip",
  ".gz",
  ".tar",
  ".tgz",
  ".br",
  ".woff",
  ".woff2",
  ".ttf",
  ".otf",
  ".eot",
  ".mp4",
  ".mov",
  ".webm",
  ".mp3",
  ".wav",
  ".sqlite",
  ".sqlite3",
  ".db",
  ".wasm",
  ".node",
  ".dylib",
  ".so",
  ".dll",
  ".exe",
  ".bin",
]);

/** 锁文件（生成物，不扫描） */
const LOCKFILE_NAMES = new Set([
  "pnpm-lock.yaml",
  "package-lock.json",
  "yarn.lock",
  "bun.lockb",
  "bun.lock",
]);

interface ScanPattern {
  /** 模式名（报告用） */
  name: string;
  /** 全局正则（调用侧每行重置 lastIndex） */
  re: RegExp;
}

/** 本机绝对路径模式（扫描按行进行，命中片段不含换行） */
const PATH_PATTERNS: ScanPattern[] = [
  // macOS 用户目录绝对路径，含 file:///Users/<name>/ 形态（前缀不参与匹配）
  { name: "macOS 本机绝对路径", re: /\/Users\/[A-Za-z0-9._-]+\/?/g },
  // Linux 用户目录绝对路径
  { name: "Linux 本机绝对路径", re: /\/home\/[A-Za-z0-9._-]+\/?/g },
  // root 家目录绝对路径（字面量形态，占位豁免不适用，写作 /root/<...> 亦会命中）
  { name: "root 目录绝对路径", re: /\/root\//g },
  // Windows 用户目录绝对路径（含 C:\Users\<user>\ 与 file:///C:/Users/<user>/ 形态）
  {
    name: "Windows 本机绝对路径",
    re: /[A-Za-z]:(?:\\|\/)Users(?:\\|\/)[A-Za-z0-9._-]+(?:\\|\/)?/g,
  },
];

/** 高置信度密钥模式（量词类均以 `[` 开头，源码文本无法形成可匹配字面量） */
const SECRET_PATTERNS: ScanPattern[] = [
  // OpenAI 风格密钥（sk- 前缀 + 20 位以上随机段）
  { name: "OpenAI 风格密钥", re: /\bsk-[A-Za-z0-9_-]{20,}\b/g },
  // Anthropic 风格密钥（sk-ant- 前缀）
  { name: "Anthropic 风格密钥", re: /\bsk-ant-[A-Za-z0-9_-]{20,}\b/g },
  // AWS AccessKeyId（AKIA 前缀 + 16 位大写字母数字）
  { name: "AWS AccessKeyId", re: /\bAKIA[A-Z0-9]{16}\b/g },
  // Slack token（xoxb-/xoxa-/xoxp-/xoxr-/xoxs- 前缀）
  { name: "Slack token", re: /\bxox[baprs]-[A-Za-z0-9-]{10,}\b/g },
  // GitHub classic token（ghp_/gho_/ghu_/ghs_/ghr_ 前缀）
  { name: "GitHub token", re: /\bgh[pousr]_[A-Za-z0-9]{20,}\b/g },
  // GitHub fine-grained PAT（github_pat_ 前缀）
  { name: "GitHub fine-grained PAT", re: /\bgithub_pat_[A-Za-z0-9_]{20,}\b/g },
  // PEM 私钥块起始行
  { name: "PEM 私钥块", re: /-----BEGIN [A-Z ]*PRIVATE KEY-----/g },
  // api key 显式赋值字面量（api_key / apiKey / api-key 后跟 >= 8 字符引号字面量）
  { name: "api key 赋值字面量", re: /\bapi[_-]?key\s*[:=]\s*["'][^"']{8,}["']/gi },
];

/**
 * 占位符豁免（只作用于命中片段；片段按行截取，天然不含换行，无需在字符类中排除换行）。
 * `mock` 覆盖自声明虚构的对抗夹具密钥（如 `sk-e2e-mock-…`，真实密钥不会包含该词）。
 */
const PLACEHOLDER_EXEMPT_RE =
  /(<[^<>]{0,40}>|placeholder|your[-_][a-z0-9._-]*|x{3,}|\{\{[^}]{0,60}\}\}|\$\{[^}]{0,60}\}|REDACTED|EXAMPLE|example\.(?:com|org)|dummy|sample|fake|mock)/i;

interface ScanHit {
  /** 仓库相对路径 */
  relPath: string;
  /** 1 起始行号 */
  line: number;
  /** 命中的模式名 */
  patternName: string;
  /** 脱敏后的命中片段（仅保留前缀，防真实密钥泄漏进测试输出） */
  maskedSnippet: string;
}

/** 含 NUL 字节视为二进制，跳过文本扫描 */
function isTextBuffer(buf: Buffer): boolean {
  const probe = Math.min(buf.length, 8000);
  for (let i = 0; i < probe; i++) {
    if (buf[i] === 0) return false;
  }
  return true;
}

function* walkFiles(rootDir: string): Generator<string> {
  for (const entry of fs.readdirSync(rootDir, { withFileTypes: true })) {
    const fullPath = path.join(rootDir, entry.name);
    if (entry.isDirectory()) {
      if (EXCLUDED_DIR_NAMES.has(entry.name)) continue;
      yield* walkFiles(fullPath);
    } else if (entry.isFile()) {
      yield fullPath;
    }
  }
}

function isScannableFile(fullPath: string): boolean {
  if (LOCKFILE_NAMES.has(path.basename(fullPath))) return false;
  if (BINARY_EXTENSIONS.has(path.extname(fullPath).toLowerCase())) return false;
  return true;
}

/** 脱敏命中片段：仅保留前 12 个字符，阻断真实密钥进入断言输出 */
function maskSnippet(raw: string): string {
  const prefix = raw.slice(0, 12);
  return prefix.length < raw.length ? `${prefix}…<masked>` : prefix;
}

function scanText(text: string, relPath: string): ScanHit[] {
  const hits: ScanHit[] = [];
  const lines = text.split("\n");
  lines.forEach((line, lineIdx) => {
    for (const { name, re } of [...PATH_PATTERNS, ...SECRET_PATTERNS]) {
      re.lastIndex = 0;
      let match: RegExpExecArray | null = re.exec(line);
      while (match !== null) {
        if (!PLACEHOLDER_EXEMPT_RE.test(match[0])) {
          hits.push({
            relPath,
            line: lineIdx + 1,
            patternName: name,
            maskedSnippet: maskSnippet(match[0]),
          });
        }
        match = re.exec(line);
      }
    }
  });
  return hits;
}

/** 全量扫描 tests/** 与 docs/**，返回全部命中（自文件豁免） */
function collectAllHits(): { hits: ScanHit[]; scannedCount: number } {
  const hits: ScanHit[] = [];
  let scannedCount = 0;
  for (const relRoot of SCAN_ROOTS) {
    const rootDir = path.join(REPO_ROOT, relRoot);
    for (const fullPath of walkFiles(rootDir)) {
      if (fullPath === SELF_FILE) continue;
      if (!isScannableFile(fullPath)) continue;
      const buf = fs.readFileSync(fullPath);
      if (!isTextBuffer(buf)) continue;
      scannedCount++;
      hits.push(...scanText(buf.toString("utf8"), path.relative(REPO_ROOT, fullPath)));
    }
  }
  return { hits, scannedCount };
}

/**
 * 正向自检夹具：全部用字符串拼接构造，保证本文件源码不含可被自身匹配的字面量
 * （即使自文件豁免失效，也不会出现自命中假阳性）。
 */
const POSITIVE_FIXTURES: Array<{ text: string; expectedPattern: string }> = [
  { text: `see ${"/Us" + "ers/someuser/dev/proj"}`, expectedPattern: "macOS 本机绝对路径" },
  { text: `log dir ${"/ho" + "me/someuser/logs"}`, expectedPattern: "Linux 本机绝对路径" },
  { text: `config at ${"/roo" + "t/.config/app"}`, expectedPattern: "root 目录绝对路径" },
  {
    text: `const k = "${"sk-" + "a1B2c3D4e5F6g7H8i9J0k1L2m3N4"}";`,
    expectedPattern: "OpenAI 风格密钥",
  },
  {
    text: `const k = "${"sk-ant-" + "a1B2c3D4e5F6g7H8i9J0"}";`,
    expectedPattern: "Anthropic 风格密钥",
  },
  { text: `aws key ${"AKIA" + "Q2X7Y9Z1W4V6U8T0"}`, expectedPattern: "AWS AccessKeyId" },
  { text: `slack ${"xoxb-" + "1234-5678-abcdef"}`, expectedPattern: "Slack token" },
  {
    text: `gh ${"ghp_" + "A1b2C3d4E5f6G7h8I9j0K1l2M3n4"}`,
    expectedPattern: "GitHub token",
  },
  {
    text: `gh ${"github_pat_" + "A1b2C3d4E5f6G7h8I9j0_11A2"}`,
    expectedPattern: "GitHub fine-grained PAT",
  },
  {
    text: ["-----BEGIN ", "RSA ", "PRIVATE KEY-----"].join(""),
    expectedPattern: "PEM 私钥块",
  },
  { text: `apiKey: "${"super-secret-value-99"}"`, expectedPattern: "api key 赋值字面量" },
  {
    text: `winVault=${"C:\\Users\\" + "alice\\notes"}`,
    expectedPattern: "Windows 本机绝对路径",
  },
  {
    text: `winUri=file:///${"C:/Users/" + "alice/notes"}`,
    expectedPattern: "Windows 本机绝对路径",
  },
];

/** 占位符样例：必须全部豁免（零命中） */
const PLACEHOLDER_FIXTURES: string[] = [
  `docs live under ${"/Us" + "ers/<name>/notes"}`,
  `docs live under ${"C:\\Us" + "ers\\<name>\\notes"}`,
  `apiKey: "${"your-api-key-here"}`,
  `apiKey: "${"<your-key>"}`,
  `apiKey: "${"xxx placeholder value"}`,
  `path ${"/ho" + "me/REDACTED/dir"}`,
  `endpoint ${"/ho" + "me/sample-user/tmp"}`,
  `apiKey: "${"sk-e2e-" + "mock-0123456789abcdef"}`,
];

describe("ARE CREDENTIAL_ISOLATION：零密钥、零本机绝对路径全量扫描", () => {
  it("扫描范围非空（防配置漂移假绿）", () => {
    for (const relRoot of SCAN_ROOTS) {
      const rootDir = path.join(REPO_ROOT, relRoot);
      expect(fs.existsSync(rootDir), `扫描根目录应存在：${relRoot}`).toBe(true);
    }
    const { scannedCount } = collectAllHits();
    expect(scannedCount).toBeGreaterThanOrEqual(20);
  });

  it("tests/** 与 docs/** 零密钥模式命中、零本机绝对路径命中", () => {
    const { hits } = collectAllHits();
    const report = hits
      .map((h) => `${h.relPath}:${h.line} [${h.patternName}] ${h.maskedSnippet}`)
      .join("\n");
    expect(hits, report ? `发现疑似泄露（片段已脱敏）：\n${report}` : undefined).toEqual([]);
  });

  it("扫描器自检：合成密钥/路径样例必命中，占位符样例必豁免", () => {
    for (const fixture of POSITIVE_FIXTURES) {
      const hits = scanText(fixture.text, "self-check-fixture");
      expect(
        hits.some((h) => h.patternName === fixture.expectedPattern),
        `自检夹具应命中「${fixture.expectedPattern}」：${fixture.text}`,
      ).toBe(true);
    }
    for (const text of PLACEHOLDER_FIXTURES) {
      expect(scanText(text, "self-check-placeholder"), `占位符样例应豁免：${text}`).toEqual([]);
    }
  });
});
