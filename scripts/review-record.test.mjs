import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { REPO } from "./reuse/attribution.mjs";

const url = `https://github.com/${REPO}/pull/302`;
const link = `${url}#issuecomment-123`;
const template = readFileSync(
  new URL("../.github/pull_request_template.md", import.meta.url),
  "utf8",
)
  .replaceAll("\r\n", "\n")
  .replaceAll("\n", "\r\n");
const conclusion = "1. 必改硬伤：无\n2. 超出范围·挂后续：无\n3. 已过滤：例子含 `$HOME` 和引号 '";
const createdAt = "2026-12-01T10:00:00Z";
const record = {
  id: 123,
  html_url: link,
  author_association: "COLLABORATOR",
  created_at: "2026-12-01T10:01:00Z",
};

const fakeGh = `#!/usr/bin/env node
const fs = require("node:fs");
const state = JSON.parse(fs.readFileSync("remote.json"));
const args = process.argv.slice(2);
const [command, endpoint] = args;
const repo = "repos/${REPO}";
const comments = repo + "/issues/302/comments";
const method = args.includes("--method") ? args[args.indexOf("--method")+1] : "GET";
let result;
if (command === "pr" && endpoint === "view" && args.slice(2,6).join(" ") === "302 --repo ${REPO} --json") {
  result = state.pr;
} else if (command !== "api") process.exit(11);
else if (method === "GET" && endpoint === comments+"?per_page=100" && args.includes("--paginate") && args.includes("--slurp")) {
  if (state.listFails) process.exit(12);
  result = [[{body:"普通评论"}],state.comments];
} else if (method === "GET" && endpoint === repo + "/issues/comments/123") {
  result = {...state.comments[0], ...state.onRead};
} else {
  state.writes.push(method);
  fs.writeFileSync("remote.json", JSON.stringify(state));
  if (args.slice(-2).join(" ") !== "--input -") process.exit(13);
  const input = JSON.parse(fs.readFileSync(0));
  if (Object.keys(input).join() !== "body") process.exit(14);
  if (method === "POST" && endpoint === comments) {
    result = {...state.record, body:input.body};
    state.comments.push(result);
    Object.assign(state.pr,state.afterComment);
    if (state.blockAfterComment) state.workflow.delivery.reviewable = false;
  } else if (method === "PATCH" && endpoint === repo + "/pulls/302") {
    if (state.failPatch) process.exit(15);
    state.pr.body = input.body;
    result = state.pr;
  } else process.exit(16);
  fs.writeFileSync("remote.json", JSON.stringify(state));
}
console.log(JSON.stringify(result));
`;

function fixture(t, length = 64) {
  const cwd = mkdtempSync(join(tmpdir(), "review-record-"));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const file = (name) => join(cwd, name);
  mkdirSync(file("scripts/reuse"), { recursive: true });
  for (const name of ["review-record.mjs", "reuse/attribution.mjs", "reuse/review-evidence.mjs"]) {
    copyFileSync(new URL(name, import.meta.url), file(`scripts/${name}`));
  }
  writeFileSync(
    file("scripts/workflow.mjs"),
    `
    import { readFileSync } from "node:fs";
    if (process.argv.slice(2).join(" ") !== "--json --require-reviewable") process.exit(1);
    const state = JSON.parse(readFileSync("remote.json"));
    console.log(JSON.stringify(state.workflow));
    process.exitCode = state.exitCode ?? 0;
  `,
  );
  mkdirSync(file("bin"));
  symlinkSync(process.execPath, file("bin/node"));
  writeFileSync(file("bin/gh"), fakeGh, { mode: 0o755 });
  writeFileSync(
    file("bin/git"),
    `#!/usr/bin/env node
    if (process.argv.slice(2).join(" ") !== "rev-parse HEAD refs/remotes/origin/main") process.exit(1);
    console.log(JSON.parse(require("node:fs").readFileSync("remote.json")).revisions);
  `,
    { mode: 0o755 },
  );
  const head = "a".repeat(length);
  const base = "b".repeat(length);
  const binding = { url, headRefOid: head, baseRefOid: base };
  const workflow = {
    pr: binding,
    head,
    baseline: { local: base, remote: base },
    delivery: { reviewable: true },
  };
  const pr = {
    ...binding,
    number: 302,
    state: "OPEN",
    isDraft: true,
    isCrossRepository: false,
    baseRefName: "main",
    body: template,
    createdAt,
  };
  const initial = { pr, workflow, revisions: `${head}\n${base}`, comments: [], writes: [], record };
  const read = () => JSON.parse(readFileSync(file("remote.json")));
  const save = (changes) =>
    writeFileSync(file("remote.json"), JSON.stringify({ ...initial, ...changes }));
  save({});
  const setText = (text) => writeFileSync(file("复核 结论.txt"), text);
  setText(`${conclusion.replaceAll("\n", "\r\n")}\n`);
  const args = [
    "--pr",
    "302",
    "--head",
    head,
    "--base",
    base,
    "--file",
    "复核 结论.txt",
    "--zero-required",
  ];
  const run = (options = [...args, "--execute"], expected = 0) => {
    const result = spawnSync(process.execPath, ["scripts/review-record.mjs", ...options], {
      cwd,
      encoding: "utf8",
      env: { PATH: file("bin"), TMPDIR: cwd, TEMP: cwd, TMP: cwd },
    });
    assert.equal(result.status, expected, result.stderr || result.stdout);
    return expected ? result.stderr : JSON.parse(result.stdout);
  };
  const comment = [
    "## 外部独立复核",
    "复核 PR：#302",
    `复核 head：${head}`,
    `复核 base：${base}`,
    "必改清零：0",
    "",
    conclusion,
  ].join("\n");
  return { head, base, args, comment, run, read, save, setText, pr, workflow, file };
}

test("默认及显式干跑只预览评论和回填正文，接受完整 40 位 SHA", (t) => {
  const { args, run, read, comment } = fixture(t, 40);
  const preview = run(args);
  assert.deepEqual(run([...args, "--dry-run"]), preview);
  assert.equal(preview.execute, false);
  assert.equal(preview.comment, comment);
  assert.equal(preview.link, null);
  assert.match(preview.body, /复核时序（晚于 PR 创建）：晚于 PR 创建/);
  assert.deepEqual(read().writes, []);
});

test("真实 CLI 入口按六项回填，保留原文与换行，重复执行不再写入", (t) => {
  const { run, read, head, base, comment, args } = fixture(t);
  assert.equal(run().link, link);
  assert.equal(read().comments[0].body, comment);
  const expected = template
    .replace("和必改清零）：", `和必改清零）：${link}`)
    .replace("复核 PR：", "复核 PR：#302")
    .replace("复核 head：", `复核 head：${head}`)
    .replace("复核 base：", `复核 base：${base}`)
    .replace("复核时序（晚于 PR 创建）：", "复核时序（晚于 PR 创建）：晚于 PR 创建")
    .replace("必改清零：", "必改清零：0");
  assert.equal(read().pr.body, expected);
  assert.equal(run(args).createComment, false);
  assert.equal(run().updated, false);
  assert.deepEqual(read().writes, ["POST", "PATCH"]);
});

test("参数与文件异常在写入前拦截", (t) => {
  const { args, run, setText, read } = fixture(t);
  for (const bad of [
    args.slice(0, -1),
    args.slice(2),
    args.toSpliced(1, 1, "0"),
    args.toSpliced(3, 1, "abc"),
    args.toSpliced(5, 1, "a".repeat(41)),
    [...args, "--head", args[3]],
    [...args, "--dry-run"],
    [...args, "--unknown"],
  ]) {
    run([...bad, "--execute"], 1);
  }
  for (const text of [
    " \n",
    Buffer.from([255]),
    "含\0二进制",
    "结论\n- 必改清零：2",
    "复核 PR：#9",
  ]) {
    setText(text);
    run(undefined, 1);
  }
  assert.deepEqual(read().writes, []);
});

test("拒绝无准入、基线或提交漂移、错误 PR、缺失及冲突的正文和读取失败", (t) => {
  const { pr, workflow, save, run, read, base } = fixture(t);
  for (const change of [
    { exitCode: 2 },
    { workflow: { ...workflow, delivery: { reviewable: false } } },
    { workflow: { ...workflow, baseline: { ...workflow.baseline, remote: null } } },
    { workflow: { ...workflow, pr: { ...workflow.pr, url: `${url}1` } } },
    { revisions: `${base}\n${base}` },
    { listFails: true },
    ...[
      { state: "CLOSED" },
      { isCrossRepository: true },
      { baseRefName: "release" },
      { number: 777 },
      { headRefOid: base },
      { baseRefOid: pr.headRefOid },
      { body: template.replace("- 复核 PR：", "") },
      { body: `${template}\n- 复核 head：` },
      { body: template.replace("复核 PR：", "复核 PR：#99") },
      { body: template.replace("和必改清零）：", `和必改清零）：${link}`) },
    ].map((changes) => ({ pr: { ...pr, ...changes } })),
  ]) {
    save(change);
    run(undefined, 1);
    assert.deepEqual(read().writes, []);
  }
});

test("第二页已有同轮评论时拒绝歧义、异文、无权限、时间或链接异常", (t) => {
  const { save, run, read, comment } = fixture(t);
  const existing = { ...record, body: comment };
  for (const changes of [
    { body: `${comment}追加` },
    { created_at: createdAt },
    { author_association: "NONE" },
    { html_url: link.replace("302", "303") },
    null,
  ]) {
    save({ comments: changes ? [{ ...existing, ...changes }] : [existing, existing] });
    run(undefined, 1);
    assert.deepEqual(read().writes, []);
  }
});

test("评论成功但回填失败后原参数重试只补正文", (t) => {
  const { save, run, read } = fixture(t);
  save({ failPatch: true });
  assert.match(run(undefined, 1), /#issuecomment-123/);
  save({ ...read(), failPatch: false });
  assert.equal(run().link, link);
  assert.deepEqual(read().writes, ["POST", "PATCH", "PATCH"]);
  assert.equal(read().comments.length, 1);
});

test("发评后正文或准入变化即停，保留他人修改", (t) => {
  const { save, run, read, base } = fixture(t);
  for (const change of [
    { afterComment: { body: `${template}其他人的编辑` } },
    { afterComment: { headRefOid: base } },
    { blockAfterComment: true },
  ]) {
    save(change);
    run(undefined, 1);
    assert.deepEqual(read().writes, ["POST"]);
    assert.equal(read().pr.body, change.afterComment?.body ?? template);
  }
});

test("分页查询后评论被编辑，回填前按评论 ID 复查并停止", (t) => {
  const { save, run, read, comment } = fixture(t);
  save({ comments: [{ ...record, body: comment }], onRead: { body: "已撤回" } });
  assert.match(run(undefined, 1), /已有评论/);
  assert.deepEqual(read().writes, []);
});

test("同一 PR 已加锁时拒绝并行写入", (t) => {
  const { file, run, read } = fixture(t);
  mkdirSync(file("cheeses-review-record-302.lock"));
  assert.match(run(undefined, 1), /写入锁/);
  assert.deepEqual(read().writes, []);
});

test("复核后提交变化时只替换同一 PR 完整的上一轮绑定", (t) => {
  const { run, read, save, head, pr } = fixture(t);
  run();
  const previous = read().pr.body.replace(head, "c".repeat(head.length)).replace(link, `${link}9`);
  save({ pr: { ...pr, body: previous } });
  assert.equal(run().updated, true);
  assert.ok(read().pr.body.includes(head));
  assert.ok(!read().pr.body.includes(`${link}9`));
  assert.equal(run().updated, false);
});
