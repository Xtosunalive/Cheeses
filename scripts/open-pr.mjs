import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

function parseArgs(argv) {
  const opts = {
    title: "",
    issue: "",
    milestone: "",
    spec: "",
    bodyFile: "",
    summary: "",
    dryRun: false,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--dry-run") opts.dryRun = true;
    else if (arg === "--title" && i + 1 < argv.length) opts.title = argv[++i];
    else if (arg === "--issue" && i + 1 < argv.length) opts.issue = argv[++i];
    else if (arg === "--milestone" && i + 1 < argv.length) opts.milestone = argv[++i];
    else if (arg === "--spec" && i + 1 < argv.length) opts.spec = argv[++i];
    else if (arg === "--body-file" && i + 1 < argv.length) opts.bodyFile = argv[++i];
    else if (arg === "--summary" && i + 1 < argv.length) opts.summary = argv[++i];
  }
  return opts;
}

function buildPrBody(opts) {
  const templatePath = path.resolve(process.cwd(), ".github/pull_request_template.md");
  const template = fs.existsSync(templatePath) ? fs.readFileSync(templatePath, "utf8") : "";

  const scopeLines = [];
  if (opts.issue) {
    scopeLines.push(`- 关联 Issue：#${opts.issue.replace(/^#/, "")}`);
  } else {
    scopeLines.push("- 治理授权：内部开发体系治理");
  }
  if (opts.spec) {
    scopeLines.push(`- 版本规格：${opts.spec}`);
  }

  const evidenceBlock = template.includes("## 自动证据")
    ? "本次提交的 Checks → CI → `quality` 提供对比基线、能力影响和门禁自测结果。构建与回归结果见同次 CI。开工授权另行确认。"
    : "见 CI `quality` 检查结果。";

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
    evidenceBlock,
    "",
    "## 本次未验什么",
    "",
    unverified,
    "",
  ].join("\n");
}

function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (!opts.title) {
    console.error(
      'Usage: node scripts/open-pr.mjs --title "<title>" [--issue <N>] [--milestone "<name>"] [--spec "<path>"] [--body-file "<path>"] [--summary "<text>"] [--dry-run]',
    );
    process.exit(1);
  }

  const body = buildPrBody(opts);
  if (opts.dryRun) {
    console.log(
      JSON.stringify(
        {
          title: opts.title,
          milestone: opts.milestone || null,
          body,
        },
        null,
        2,
      ),
    );
    process.exit(0);
  }

  const ghArgs = ["pr", "create", "--title", opts.title, "--body", body];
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

main();
