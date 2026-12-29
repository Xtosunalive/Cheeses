import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

const VALUE_FLAGS = new Set([
  "--title",
  "--issue",
  "--milestone",
  "--spec",
  "--body-file",
  "--summary",
]);

const KNOWN_FLAGS = new Set([...VALUE_FLAGS, "--draft", "--execute", "--dry-run"]);

function parseArgs(argv) {
  const opts = {
    title: "",
    issue: "",
    milestone: "",
    spec: "",
    bodyFile: "",
    summary: "",
    draft: true,
    execute: false,
    dryRun: false,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--draft") opts.draft = true;
    else if (arg === "--execute") opts.execute = true;
    else if (arg === "--dry-run") opts.dryRun = true;
    else if (VALUE_FLAGS.has(arg)) {
      if (i + 1 >= argv.length) {
        console.error(`缺少 ${arg} 的值`);
        process.exit(1);
      }
      if (argv[i + 1].startsWith("--")) {
        console.error(`缺少 ${arg} 的值`);
        process.exit(1);
      }
      const key = {
        "--title": "title",
        "--issue": "issue",
        "--milestone": "milestone",
        "--spec": "spec",
        "--body-file": "bodyFile",
        "--summary": "summary",
      }[arg];
      opts[key] = argv[++i];
    }
  }
  return opts;
}

function buildPrBody(opts) {
  const templatePath = path.resolve(process.cwd(), ".github/pull_request_template.md");
  const template = fs.existsSync(templatePath) ? fs.readFileSync(templatePath, "utf8") : "";

  const scopeLines = [];
  if (opts.issue) {
    scopeLines.push(`- 关联 Issue：#${opts.issue.replace(/^#/, "")}`);
  } else if (opts.spec) {
    scopeLines.push(`- 版本规格：${opts.spec}`);
  } else if (opts.bodyFile) {
    scopeLines.push(`- 治理授权：${opts.bodyFile}`);
  }

  const evidenceBlock = template.includes("## 自动证据")
    ? "本次提交的 Checks → CI → `quality` 提供对比基线、能力影响和门禁自测结果。构建与回归结果见同次 CI。开工授权另行确认。"
    : "见 CI `quality` 检查结果。";
  const evidenceLines = [
    evidenceBlock,
    "",
    "- 真入口冒烟：",
    "- 外部独立复核链接（合入前；须注明 PR、完整 head/base SHA、复核时序和必改清零）：",
    "- 复核 PR：",
    "- 复核 head：",
    "- 复核 base：",
    "- 复核时序（晚于 PR 创建）：",
    "- 必改清零：",
    "- 浅/深 + 1024px 截图（改 web 必填）：",
  ];

  const extra = [];
  if (opts.summary) {
    extra.push(`- 变更摘要：${opts.summary}`);
  }
  if (opts.bodyFile) {
    const content = fs.readFileSync(path.resolve(process.cwd(), opts.bodyFile), "utf8").trim();
    if (content) extra.push(content);
  }

  const unverified = extra.length > 0 ? extra.join("\n") : "- 无额外说明（待 CI 与人工复核）。";

  return [
    "## 唯一范围来源",
    "",
    ...scopeLines,
    "",
    "## 自动证据",
    "",
    ...evidenceLines,
    "",
    "## 本次未验什么",
    "",
    unverified,
    "",
  ].join("\n");
}

function main() {
  const opts = parseArgs(process.argv.slice(2));
  for (const arg of process.argv.slice(2)) {
    if (arg.startsWith("--") && !KNOWN_FLAGS.has(arg)) {
      console.error(`未知参数 ${arg}，可用：${[...KNOWN_FLAGS].join(" ")}`);
      process.exit(1);
    }
  }
  if (!opts.title) {
    console.error(
      'Usage: node scripts/open-pr.mjs --title "<title>" [--issue <N>] [--milestone "<name>"] [--spec "<path>"] [--body-file "<path>"] [--summary "<text>"] [--draft] [--execute] [--dry-run]',
    );
    process.exit(1);
  }
  if (!opts.issue && !opts.spec && !opts.bodyFile) {
    console.error("缺少范围来源：请传 --issue、--spec 或 --body-file。");
    process.exit(1);
  }
  if (opts.issue && !/^#?[1-9]\d*$/.test(opts.issue)) {
    console.error("关联 Issue 只接受一个有效编号。");
    process.exit(1);
  }
  if (opts.spec && !safeRelativeFile(opts.spec, "版本规格")) process.exit(1);
  if (opts.bodyFile && !safeRelativeFile(opts.bodyFile, "授权记录")) process.exit(1);
  if (
    opts.bodyFile &&
    !fs.readFileSync(path.resolve(process.cwd(), opts.bodyFile), "utf8").trim()
  ) {
    console.error("授权记录文件不能为空。");
    process.exit(1);
  }

  const body = buildPrBody(opts);
  if (opts.dryRun || !opts.execute) {
    console.log(
      JSON.stringify(
        {
          title: opts.title,
          milestone: opts.milestone || null,
          source: opts.issue ? "issue" : opts.spec ? "spec" : "authorization",
          draft: opts.draft,
          execute: opts.execute,
          body,
        },
        null,
        2,
      ),
    );
    process.exit(0);
  }

  const ghArgs = ["pr", "create", "--title", opts.title, "--body", body];
  ghArgs.push("--draft");
  if (opts.milestone) {
    ghArgs.push("--milestone", opts.milestone);
  }

  const prRes = spawnSync("gh", ghArgs, { encoding: "utf8", stdio: "inherit" });
  if (prRes.status !== 0) {
    process.exit(prRes.status ?? 1);
  }

  const wfRes = spawnSync("node", ["scripts/workflow.mjs", "--json"], {
    encoding: "utf8",
    stdio: "inherit",
  });
  process.exit(wfRes.status ?? 0);
}

function safeRelativeFile(file, label) {
  const resolved = path.resolve(process.cwd(), file);
  let real = null;
  let stat = null;
  try {
    const rootReal = fs.realpathSync(process.cwd());
    real = fs.realpathSync(resolved);
    stat = fs.lstatSync(resolved);
    if (!real.startsWith(`${rootReal}${path.sep}`)) real = null;
  } catch {
    real = null;
  }
  if (
    path.isAbsolute(file) ||
    file.split(/[\\/]/).includes("..") ||
    !real ||
    stat?.isSymbolicLink() ||
    !stat?.isFile()
  ) {
    console.error(`${label}必须是仓内已存在的普通相对文件。`);
    return false;
  }
  if (label === "版本规格" && !/^docs\/releases\/v\d+\.\d+\.md$/.test(file)) {
    console.error("版本规格必须位于 docs/releases/vX.Y.md。");
    return false;
  }
  return true;
}

main();
