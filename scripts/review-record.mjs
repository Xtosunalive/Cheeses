import { execFileSync } from "node:child_process";
import { lstatSync, mkdirSync, readFileSync, rmdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { REPO } from "./reuse/attribution.mjs";
import { reviewEvidence } from "./reuse/review-evidence.mjs";

const root = new URL("../", import.meta.url);
const usage =
  "node scripts/review-record.mjs --pr <编号> --head <完整 SHA> --base <完整 SHA> --file <结论文件> --zero-required [--dry-run | --execute]";
const sha = /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/i;
const heading = "## 外部独立复核";
const field =
  /^([ \t]*[-*]?[ \t]*(外部独立复核链接|复核 PR|复核 head|复核 base|复核时序|必改清零)(?:（[^）]*）)?[ \t]*[:：])(.*)$/i;

function options() {
  const { values, tokens } = parseArgs({
    tokens: true,
    options: {
      pr: { type: "string" },
      head: { type: "string" },
      base: { type: "string" },
      file: { type: "string" },
      "zero-required": { type: "boolean" },
      "dry-run": { type: "boolean" },
      execute: { type: "boolean" },
    },
  });
  if (
    new Set(tokens.map((token) => token.name)).size !== tokens.length ||
    (values.execute && values["dry-run"])
  )
    throw Error("参数重复或执行模式冲突。");
  if (!values["zero-required"])
    throw Error("仅限已裁决并确认必改清零的复核，须显式传 --zero-required。");
  const { pr, head, base, file } = values;
  if (
    !/^[1-9]\d*$/.test(pr) ||
    !Number.isSafeInteger(Number(pr)) ||
    !sha.test(head) ||
    !sha.test(base) ||
    !file
  )
    throw Error(usage);
  if (!lstatSync(file).isFile()) throw Error("--file 须为普通文件。");
  const conclusion = new TextDecoder("utf-8", { fatal: true })
    .decode(readFileSync(file))
    .replaceAll("\r\n", "\n")
    .trim();
  if (
    !conclusion ||
    /\p{Cc}/u.test(conclusion.replaceAll(/[\n\t]/g, "")) ||
    conclusion.split("\n").some((line) => line.trim() === heading || field.test(line))
  ) {
    throw Error("--file 只接受非空 UTF-8 纯文本结论，请移除重复的复核标题和证据字段。");
  }
  const binding = [
    heading,
    `复核 PR：#${pr}`,
    `复核 head：${head.toLowerCase()}`,
    `复核 base：${base.toLowerCase()}`,
  ].join("\n");
  return {
    pr,
    head: head.toLowerCase(),
    base: base.toLowerCase(),
    execute: values.execute === true,
    url: `https://github.com/${REPO}/pull/${pr}`,
    comments: `repos/${REPO}/issues/${pr}/comments`,
    binding,
    comment: `${binding}\n必改清零：0\n\n${conclusion}`,
  };
}

function run(command, args, input) {
  try {
    return execFileSync(command, args, {
      cwd: root,
      input,
      encoding: "utf8",
      stdio: ["pipe", "pipe", "pipe"],
      timeout: command === process.execPath ? 180000 : 30000,
      maxBuffer: 32 * 1024 * 1024,
      env: {
        ...process.env,
        GH_HOST: "github.com",
        GH_PROMPT_DISABLED: "1",
        GIT_OPTIONAL_LOCKS: "0",
      },
    }).trim();
  } catch {
    if (command === process.execPath)
      throw Error("请先通过 node scripts/workflow.mjs --json --require-reviewable。");
    throw Error(`${command} ${args[0]} 失败，请核实权限和远端状态后用原参数重试。`);
  }
}

function gh(...args) {
  return JSON.parse(run("gh", args));
}

function write(method, endpoint, body) {
  return JSON.parse(
    run("gh", ["api", endpoint, "--method", method, "--input", "-"], JSON.stringify({ body })),
  );
}

function checkAdmission(target) {
  const status = JSON.parse(
    run(process.execPath, ["scripts/workflow.mjs", "--json", "--require-reviewable"]),
  );
  if (
    status.delivery?.reviewable !== true ||
    status.pr?.url !== target.url ||
    status.head !== target.head ||
    status.pr.headRefOid !== target.head ||
    status.pr.baseRefOid !== target.base ||
    status.baseline?.local !== target.base ||
    status.baseline.remote !== target.base
  ) {
    throw Error("reviewable、当前 PR、HEAD 或本地与远端基线不匹配。");
  }
}

function livePr(target) {
  const pr = gh(
    "pr",
    "view",
    target.pr,
    "--repo",
    REPO,
    "--json",
    "url,number,state,body,createdAt,headRefOid,baseRefOid,baseRefName,isCrossRepository",
  );
  if (
    pr.url !== target.url ||
    pr.number !== Number(target.pr) ||
    pr.state !== "OPEN" ||
    pr.baseRefName !== "main" ||
    pr.isCrossRepository !== false ||
    pr.headRefOid !== target.head ||
    pr.baseRefOid !== target.base ||
    !Number.isFinite(Date.parse(pr.createdAt)) ||
    typeof pr.body !== "string"
  ) {
    throw Error("实时 PR 状态、来源、提交或基线不匹配。");
  }
  const revisions = run("git", ["rev-parse", "HEAD", "refs/remotes/origin/main"]);
  if (revisions !== `${target.head}\n${target.base}`)
    throw Error("当前 HEAD 或 origin/main 已变化。");
  return pr;
}

function existingComment(target) {
  const pages = gh("api", `${target.comments}?per_page=100`, "--paginate", "--slurp");
  if (!pages.length || !pages.every(Array.isArray)) throw Error("无法核对所有评论。");
  const matches = pages
    .flat()
    .filter((record) => record.body.replaceAll("\r\n", "\n").startsWith(`${target.binding}\n`));
  if (matches.length > 1) throw Error("本轮存在多条复核记录，请人工核对。");
  return matches[0];
}

// Replace only a complete previous binding for this PR. Partial edits and
// conflicting records for the current revision require a human decision.
function previousBinding(body, target) {
  const values = new Map();
  for (const line of body.split(/\r?\n/)) {
    const match = field.exec(line);
    if (match) values.set(match[2].toLowerCase(), match[3].trim());
  }
  const oldHead = values.get("复核 head");
  const oldBase = values.get("复核 base");
  const oldLink = values.get("外部独立复核链接") ?? "";
  return (
    values.get("复核 pr") === `#${target.pr}` &&
    sha.test(oldHead) &&
    sha.test(oldBase) &&
    (oldHead !== target.head || oldBase !== target.base) &&
    oldLink.startsWith(`${target.url}#issuecomment-`) &&
    /#issuecomment-[1-9]\d*$/.test(oldLink) &&
    values.get("复核时序") === "晚于 PR 创建" &&
    values.get("必改清零") === "0"
  );
}

function fill(body, target, link) {
  const replacePrevious = previousBinding(body, target);
  const values = new Map([
    ["外部独立复核链接", link],
    ["复核 PR", `#${target.pr}`],
    ["复核 head", target.head],
    ["复核 base", target.base],
    ["复核时序", "晚于 PR 创建"],
    ["必改清零", "0"],
  ]);
  const lines = body.split("\n").map((line) => {
    const match = field.exec(line.endsWith("\r") ? line.slice(0, -1) : line);
    if (!match) return line;
    const [, prefix, label, old] = match;
    const value = values.get(label);
    if (!values.delete(label) || (!replacePrevious && old.trim() && old.trim() !== value))
      throw Error(`正文「${label}」重复或已有冲突内容，请人工核对。`);
    if (old.trim() === value) return line;
    return prefix + (value ?? "（发布后填入真实评论链接）") + (line.endsWith("\r") ? "\r" : "");
  });
  if (values.size) throw Error("正文缺少复核模板字段，请先补齐六项。");
  return lines.join("\n");
}

function verify(pr, target, record) {
  if (
    !Number.isSafeInteger(record.id) ||
    record.html_url !== `${target.url}#issuecomment-${record.id}` ||
    record.body.replaceAll("\r\n", "\n") !== target.comment ||
    !reviewEvidence(pr, () => record).valid
  ) {
    throw Error("已有评论的链接、内容、作者权限或时序与本轮复核不符。");
  }
}

function recordReview(target) {
  checkAdmission(target);
  let record = existingComment(target);
  const pr = livePr(target);
  let body = fill(pr.body, target, record?.html_url);
  if (record) verify({ ...pr, body }, target, record);
  if (!target.execute)
    return {
      execute: false,
      comment: target.comment,
      link: record?.html_url ?? null,
      body,
      createComment: !record,
      updateBody: body !== pr.body,
    };

  if (!record) {
    const created = write("POST", target.comments, target.comment);
    verify({ ...pr, body: fill(pr.body, target, created.html_url) }, target, created);
    console.error(`评论已发布 ${created.html_url}。若回填中断，可使用原参数重试。`);
    checkAdmission(target);
    record = existingComment(target);
    if (record?.id !== created.id) throw Error("无法确认刚发布的评论，请稍后重试。");
    body = fill(pr.body, target, record.html_url);
    verify({ ...pr, body }, target, record);
  }
  // 分页查询和回填之间，评论或正文都可能被他人修改。
  const endpoint = `repos/${REPO}/issues/comments/${record.id}`;
  verify({ ...pr, body }, target, gh("api", endpoint));
  const current = livePr(target);
  if (current.body === body) return { execute: true, link: record.html_url, updated: false };
  if (current.body !== pr.body) throw Error("PR 正文已被修改，请重新干跑。");
  write("PATCH", `repos/${REPO}/pulls/${target.pr}`, body);
  const saved = livePr(target);
  if (saved.body !== body) throw Error("回读 PR 正文与预期不一致，请人工核对。");
  verify(saved, target, gh("api", endpoint));
  return { execute: true, link: record.html_url, updated: true };
}

function main() {
  if (process.argv.length === 3 && process.argv[2] === "--help") return console.log(usage);
  const target = options();
  const lock = join(tmpdir(), `cheeses-review-record-${target.pr}.lock`);
  if (target.execute) mkdirSync(lock);
  try {
    console.log(JSON.stringify(recordReview(target), null, 2));
  } finally {
    if (target.execute) rmdirSync(lock);
  }
}

try {
  main();
} catch (error) {
  if (error.code === "EEXIST") console.error("本机已有该 PR 的复核写入锁，请核对执行状态。");
  else if (error.code || error instanceof SyntaxError)
    console.error("请核对输入参数、结论文件或命令返回值。", usage);
  else console.error(error.message);
  process.exitCode = 1;
}
