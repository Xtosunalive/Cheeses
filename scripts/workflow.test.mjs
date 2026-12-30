import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { observeWorktrees } from "./reuse/recovery-worktrees.mjs";
import { recoveryStep } from "./reuse/recovery.mjs";

// Fixtures select their own CI route, including child processes launched outside runCli.
for (const key of ["REUSE_PATCH", "REUSE_SPEC", "REUSE_BRANCH", "REUSE_PULL_REQUEST"]) {
  delete process.env[key];
}

// Git hooks export GIT_DIR and similar variables. Drop them so no child process reaches the real repo.
for (const key of Object.keys(process.env)) {
  if (key.startsWith("GIT_")) delete process.env[key];
}
process.env.GIT_CONFIG_NOSYSTEM = "1";

const repo = "Xtosunalive/Cheeses";
const url = `https://github.com/${repo}`;
const spec = "docs/releases/v3.7.md";
const manifest = {
  schema_version: 2,
  stage: "preflight",
  next: "复核范围及历史保留承诺",
  blockers: ["等待裁决"],
};

function release(reuse = manifest, track = "A") {
  function block(name, data) {
    return [
      `<!-- ${name}:start -->`,
      "\x60\x60\x60json",
      JSON.stringify(data),
      "\x60\x60\x60",
      `<!-- ${name}:end -->`,
    ].join("\n");
  }
  return [
    block("derivation-check", { schema_version: 2, track }),
    block("reuse-check", reuse),
  ].join("\n");
}

// Intercept gh (and git ls-remote when the fixture supplies a remote) before loading the CLI,
// including on Windows. Other Git commands and the checker run as subprocesses.
function mockGitHub() {
  const child = require("node:child_process");
  const spawn = child.spawnSync;
  child.spawnSync = (command, args, options) => {
    const github = JSON.parse(process.env.FIXTURE_GITHUB);
    if (command === "git" && args[0] === "ls-remote" && "remote" in github) {
      return github.remote === null
        ? { status: 128, stderr: "PRIVATE_OUTPUT" }
        : { status: 0, stdout: `${github.remote}\trefs/heads/main\n` };
    }
    if (command !== "gh") return spawn(command, args, options);
    const { prs, issue, runs, milestones } = github;
    if (args[0] === "pr" && args[1] === "list" && args[3] === "merged")
      return { status: 0, stdout: JSON.stringify(github.merged ?? []) };
    const isPr =
      args[0] === "pr" && args[1] === "list" && args[2] === "--state" && args[3] === "open";
    const headIdx = isPr ? args.indexOf("--head") : -1;
    const headBranch = headIdx >= 0 ? args[headIdx + 1] : null;
    const prData = isPr
      ? headBranch
        ? prs.filter((entry) => entry.headRefName === headBranch)
        : prs
      : undefined;
    const isIssue = /^issue view [1-9]\d*$/.test(args.slice(0, 3).join(" "));
    const workflowMatch = args
      .slice(0, 8)
      .join(" ")
      .match(/^run list --workflow (CI|Quality) --branch main --event push$/);
    const isRun = Boolean(workflowMatch);
    if (args[0] === "api" && args[1] === "repos/Xtosunalive/Cheeses/issues/comments/123")
      return github.comment ? { status: 0, stdout: JSON.stringify(github.comment) } : { status: 1 };
    const isApi =
      args[0] === "api" &&
      /^repos\/Xtosunalive\/Cheeses\/milestones\?state=open/.test(args[1] ?? "");
    const runData = isRun
      ? Array.isArray(runs) || runs === null
        ? runs
        : runs?.[workflowMatch[1]]
      : undefined;
    const data = isPr ? prData : isIssue ? issue : isRun ? runData : milestones;
    if (
      (!isPr && !isIssue && !isRun && !isApi) ||
      (!isApi && args[args.indexOf("--repo") + 1] !== "Xtosunalive/Cheeses") ||
      data === undefined
    ) {
      process.exit(99);
    }
    return data === null
      ? { status: 1, stderr: "PRIVATE_OUTPUT" }
      : { status: 0, stdout: JSON.stringify(data) };
  };
  require("node:module").syncBuiltinESMExports();
}

function fixture(t, objectFormat = "sha1") {
  const cwd = mkdtempSync(join(tmpdir(), "workflow-"));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const write = (file, text) => writeFileSync(join(cwd, file), text);
  const env = {
    PATH: process.env.PATH,
    SystemRoot: process.env.SystemRoot,
    HOME: cwd,
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_CONFIG_GLOBAL: join(cwd, "empty.config"),
  };
  const git = (...args) => execFileSync("git", args, { cwd, env, encoding: "utf8" }).trim();
  mkdirSync(join(cwd, "docs/releases"), { recursive: true });
  mkdirSync(join(cwd, "scripts/reuse"), { recursive: true });
  copyFileSync(
    new URL("./reuse/design-report.mjs", import.meta.url),
    join(cwd, "scripts/reuse/design-report.mjs"),
  );
  copyFileSync(
    new URL("./reuse/attribution.mjs", import.meta.url),
    join(cwd, "scripts/reuse/attribution.mjs"),
  );
  copyFileSync(new URL("./workflow.mjs", import.meta.url), join(cwd, "scripts/workflow.mjs"));
  for (const file of ["recovery.mjs", "recovery-worktrees.mjs", "review-evidence.mjs"]) {
    copyFileSync(new URL(`./reuse/${file}`, import.meta.url), join(cwd, "scripts/reuse", file));
  }
  write("mock.cjs", `(${mockGitHub.toString()})()`);
  // FIXTURE_D_SOURCES D sources stay unverified unless D_ROOT reaches the checker. With D_ROOT,
  // FIXTURE_D_MISMATCH and FIXTURE_D_UNCOMMITTED list paths that differ from D origin/main.
  write(
    "scripts/check-reuse.mjs",
    [
      'import { readFileSync } from "node:fs";',
      'console.error("PRIVATE_OUTPUT", process.cwd());',
      'const args = process.argv.slice(2).join(" ");',
      'const expected = process.env.FIXTURE_EXPECTED_GATE ?? "--base origin/main --json";',
      "if (args !== expected) process.exit(2);",
      'if (process.env.REUSE_PATCH === "1" || process.env.REUSE_SPEC || process.env.REUSE_BRANCH || process.env.REUSE_PULL_REQUEST === "1") process.exit(2);',
      'const release = readFileSync("docs/releases/v3.7.md", "utf8");',
      'const ready = release.includes(\'"stage":"ready"\');',
      "const blocked = !release.includes('\"blockers\":[]');",
      "const total = Number(process.env.FIXTURE_D_SOURCES ?? 0);",
      "const list = (name) => (process.env.D_ROOT ? (process.env[name] ?? '').split(',').filter(Boolean) : []);",
      "const uncommitted = list('FIXTURE_D_UNCOMMITTED');",
      "const mismatch = list('FIXTURE_D_MISMATCH');",
      "let status = 'verified';",
      "if (total && !process.env.D_ROOT) status = 'unverified';",
      "else if (uncommitted.length) status = 'uncommitted';",
      "else if (mismatch.length) status = 'mismatch';",
      "console.log(JSON.stringify({",
      "  ok: process.env.FIXTURE_GATE_OK !== '0',",
      "  route: process.env.FIXTURE_ROUTE,",
      '  product_code: process.env.FIXTURE_PRODUCT === "1",',
      "  design: JSON.parse(process.env.FIXTURE_DESIGN ?? 'null'),",
      "  ready: ready && !blocked && status === 'verified',",
      "  errors: [],",
      "  private: `PRIVATE_OUTPUT ${process.cwd()}`,",
      "  d_sources: { status, total, uncommitted, mismatch },",
      "}));",
    ].join("\n"),
  );
  write("package.json", JSON.stringify({ version: "3.6.2" }));
  write(spec, release());
  write("docs/releases/v3.6.md", release());
  write("docs/releases/v3.0.md", "# frozen");
  write("docs/releases/template.md", release());
  git("init", "-q", "-b", "rehearsal", `--object-format=${objectFormat}`);
  function commit(subject = "fixture") {
    git("add", ".");
    git(
      "-c",
      "user.name=Fixture",
      "-c",
      "user.email=test@example.invalid",
      "commit",
      "-qm",
      subject,
    );
    return git("rev-parse", "HEAD");
  }
  const head = commit();
  git("update-ref", "refs/remotes/origin/main", head);

  function run(flags, github = {}, expected = 0, extraEnv = {}) {
    const result = spawnSync(
      process.execPath,
      ["--require", "./mock.cjs", "scripts/workflow.mjs", ...flags],
      {
        cwd,
        encoding: "utf8",
        env: {
          ...env,
          FIXTURE_EXPECTED_GATE: flags.includes("--offline")
            ? "--spec docs/releases/v3.7.md --base origin/main --json"
            : "--base origin/main --json",
          ...extraEnv,
          FIXTURE_GITHUB: JSON.stringify(github),
        },
      },
    );
    assert.equal(result.status, expected, result.stderr + result.stdout);
    assert.equal(result.stderr, "");
    assert.ok(!result.stdout.includes(cwd));
    assert.doesNotMatch(result.stdout, /PRIVATE_OUTPUT|ghp_|github_pat_/);
    return flags.includes("--json") ? JSON.parse(result.stdout) : result.stdout;
  }
  const local = (expected, extraEnv) => run(["--offline", "--json"], {}, expected, extraEnv);
  const online = (prs, issue, remote = null, extraEnv = {}, milestones = undefined) =>
    run(["--json"], { prs, issue, remote, milestones }, 0, extraEnv);
  const onMain = (runs) => run(["--json"], { remote: null, runs });
  return { git, write, commit, run, local, online, onMain, head };
}

test("offline discovery uses stage, exact checker arguments and full SHA without a remote", (t) => {
  const { local, run, head, git } = fixture(t);
  const state = local();
  assert.deepEqual(state, {
    spec,
    version: "3.7",
    head,
    baseline: { local: head, remote: null },
    stage: "preflight",
    route: "spec",
    recovery: {
      phase: "unknown",
      next: "核实 GitHub 访问和远端基线后，在线运行 node scripts/workflow.mjs。",
    },
    track: "A",
    next: manifest.next,
    blockers: [...manifest.blockers, "preflight 演练停在 W1 前，W1/F1 尚未授权。"],
    ready: false,
    dirty: false,
    pr: null,
    ci: "offline",
    issue: null,
    valid: true,
    d_sources: { status: "verified", total: 0, uncommitted: [], mismatch: [] },
    origin_main: head,
    in_sync: true,
    worktrees: [],
    worktree_pr_status: "offline",
    milestone: null,
  });
  assert.match(run(["--offline"]), /规格校验通过.*禁止开工/);
  assert.deepEqual(run(["--offline", "--require-ready", "--json"], {}, 1), state);
  assert.equal(git("status", "--porcelain"), "");
});

test("even zero blockers and a passing checker cannot authorize W1", (t) => {
  const { write, local, run } = fixture(t);
  write(spec, release({ ...manifest, blockers: [] }, "B"));
  const state = local();
  assert.equal(state.track, "B");
  assert.equal(state.dirty, true);
  assert.equal(state.ready, false);
  assert.match(run(["--offline", "--require-ready"], {}, 1), /W1/);
});

test("no active release, conflicting stages, ambiguous JSON and invalid metadata fail closed", (t) => {
  const { git, write, commit, local } = fixture(t);
  write("docs/releases/v3.8.md", release());
  assert.match(local(1).blockers.join(), /多个/);
  rmSync(join(git("rev-parse", "--show-toplevel"), "docs/releases/v3.8.md"));
  for (const content of [
    `# preflight\n${release({ schema_version: 1 })}`,
    "# draft",
    release() + release(),
    release().replace('"preflight"', "{"),
    release({ ...manifest, stage: "approved" }),
    release({ ...manifest, next: "" }),
    release({ ...manifest, blockers: "none" }),
    release(manifest, "X"),
  ]) {
    write(spec, content);
    assert.equal(local(1).valid, false);
  }
  write(spec, release());
  write("package.json", JSON.stringify({ version: "3.7.0" }));
  git("update-ref", "refs/remotes/origin/main", commit());
  const released = local(1);
  assert.equal(released.spec, null);
  assert.match(released.blockers.join(), /未找到活跃规格/);
});

test("a patch release on main keeps the next minor spec active, matching check-reuse", (t) => {
  const { git, write, commit, local } = fixture(t);
  write("package.json", JSON.stringify({ version: "3.6.9" }));
  git("update-ref", "refs/remotes/origin/main", commit());
  const state = local();
  assert.equal(state.spec, spec);
  assert.equal(state.valid, true);
});

test("baseline reports local origin/main and blocks only when a readable remote differs", (t) => {
  const { git, head, local, online, run } = fixture(t);
  const bare = `${git("rev-parse", "--show-toplevel")}/remote.git`;
  git("init", "-q", "--bare", bare);
  git("remote", "add", "origin", bare);
  git("push", "-q", bare, "HEAD:refs/heads/main");
  assert.deepEqual(local().baseline, { local: head, remote: null });
  assert.deepEqual(run(["--json"]).baseline, { local: head, remote: head });
  assert.doesNotMatch(run(["--json"]).blockers.join(), /fetch/);
  const behind = online(undefined, undefined, "b".repeat(40));
  assert.equal(behind.baseline.remote, "b".repeat(40));
  assert.match(behind.blockers.join(), /本地基线落后，请 fetch/);
  assert.equal(online().baseline.remote, null);
});

test("in_sync holds only when HEAD equals local origin/main and the tree is clean", (t) => {
  const { git, write, commit, local, run, head } = fixture(t);
  assert.match(run(["--offline"]), /与 origin\/main 一致且干净 是/);

  write("docs/later.md", "# later");
  const ahead = commit();
  git("update-ref", "refs/remotes/origin/main", ahead);
  git("reset", "-q", "--hard", head);
  const behind = local();
  assert.equal(behind.head, head);
  assert.equal(behind.origin_main, ahead);
  assert.equal(behind.in_sync, false);
  assert.match(run(["--offline"]), /与 origin\/main 一致且干净 否/);

  git("update-ref", "refs/remotes/origin/main", head);
  write("docs/local.md", "# local");
  const dirty = local();
  assert.equal(dirty.origin_main, head);
  assert.equal(dirty.dirty, true);
  assert.equal(dirty.in_sync, false);
});

test("missing baseline and gate failures preserve local context without emitting diagnostics", (t) => {
  const { git, write, local, run } = fixture(t);
  git("update-ref", "-d", "refs/remotes/origin/main");
  assert.match(local(1).blockers.join(), /origin\/main/);
  git("update-ref", "refs/remotes/origin/main", "HEAD");
  write("scripts/check-reuse.mjs", 'throw new Error("PRIVATE_OUTPUT");');
  const state = local(1);
  assert.equal(state.spec, spec);
  assert.equal(state.ready, false);
  assert.match(run(["--offline"], {}, 1), /check-reuse/);
});

test("private paths and tokens in free text stay out of dashboard and console", (t) => {
  const { write, local, run } = fixture(t);
  for (const secret of [
    join(tmpdir(), "PRIVATE_OUTPUT"),
    "ghp_PRIVATE_OUTPUT",
    "C:\\PRIVATE_OUTPUT",
  ]) {
    write(spec, release({ ...manifest, next: secret }));
    assert.equal(local(1).valid, false);
    write(spec, release({ ...manifest, blockers: [secret] }));
    run(["--offline"], {}, 1);
  }
});

function githubFixture(t) {
  const fixtureRepo = fixture(t);
  fixtureRepo.git("remote", "add", "origin", `git@github.com:${repo}.git`);
  const jobs = ["changes", "quality", "unit-build", "e2e", "windows-gate"].map((name) => ({
    name,
    workflowName: "CI",
    status: "COMPLETED",
    conclusion: "SUCCESS",
  }));
  const pr = {
    headRefName: "rehearsal",
    headRefOid: fixtureRepo.head,
    baseRefOid: fixtureRepo.head,
    isCrossRepository: false,
    isDraft: false,
    url: `${url}/pull/7`,
    statusCheckRollup: jobs,
    title: "feat: 证据历史",
    milestone: null,
    body: "PRIVATE_OUTPUT #99\n- 关联 Issue（仅写 #N）：",
  };
  return { ...fixtureRepo, jobs, pr };
}

test("offline, failed GitHub, no PR, forks and detached HEAD still allow local recovery", (t) => {
  const { online, local, pr, git } = githubFixture(t);
  assert.equal(local().ci, "offline");
  assert.equal(online(null).ci, "unknown");
  assert.match(online(null).blockers.join(), /GitHub 查询失败/);
  assert.equal(online([]).ci, "no-pr");
  assert.equal(
    online([
      { ...pr, isCrossRepository: true },
      { ...pr, headRefName: "main" },
    ]).pr,
    null,
  );
  assert.equal(online([pr, { ...pr, url: `${url}/pull/8` }]).pr, null);
  assert.match(online([pr, { ...pr, url: `${url}/pull/8` }]).blockers.join(), /多个开放 PR/);
  git("remote", "set-url", "origin", `https://example.invalid/${repo}`);
  assert.equal(online().pr, null);
  git("remote", "set-url", "origin", url);
  git("switch", "--quiet", "--detach");
  assert.equal(online().valid, true);
});

test("SHA-256 repositories match 64-character PR heads", (t) => {
  const { git, head, online } = fixture(t, "sha256");
  git("remote", "add", "origin", url);
  assert.equal(head.length, 64);
  const pr = {
    headRefName: "rehearsal",
    headRefOid: head,
    baseRefOid: head,
    isCrossRepository: false,
    isDraft: false,
    url: `${url}/pull/7`,
    statusCheckRollup: ["changes", "quality", "unit-build", "e2e", "windows-gate"].map((name) => ({
      name,
      workflowName: "CI",
      status: "COMPLETED",
      conclusion: "SUCCESS",
    })),
  };
  const state = online([pr]);
  assert.deepEqual(state.pr, {
    url: pr.url,
    headRefOid: head,
    baseRefOid: pr.baseRefOid,
    isDraft: false,
  });
  assert.equal(state.ci, "success");
  assert.equal(online([{ ...pr, headRefOid: "c".repeat(64) }]).ci, "stale");
  assert.equal(online([{ ...pr, headRefOid: "c".repeat(63) }]).pr, null);
});

test("ready stage passes --ready and authorizes only a clean, matching, green PR", (t) => {
  const { write, commit, local, online, run, pr, jobs } = githubFixture(t);
  write(spec, release({ ...manifest, stage: "ready", blockers: [] }));
  const head = commit();
  const current = { ...pr, headRefOid: head };
  const state = online([current]);
  assert.equal(state.stage, "ready");
  assert.equal(state.valid, true);
  assert.equal(state.ci, "success");
  assert.deepEqual(state.blockers, []);
  assert.equal(state.ready, true);
  assert.match(run(["--require-ready"], { prs: [current], remote: null }), /可以开工/);
  assert.equal(local().ready, false);
  assert.equal(online([pr]).ready, false);
  assert.equal(online([{ ...current, statusCheckRollup: jobs.slice(1) }]).ready, false);
  assert.equal(online([current], undefined, "d".repeat(40)).ready, false);
  write("untracked", "dirty");
  const dirty = online([current]);
  assert.equal(dirty.ready, false);
  assert.match(dirty.blockers.join(), /未提交/);
});

test("a clean main in sync with origin/main reads push CI and keeps only the spec blockers", (t) => {
  const { git, write, commit, onMain } = githubFixture(t);
  const blockers = ["证据区预览待本人确认"];
  write(spec, release({ ...manifest, stage: "ready", blockers }));
  const head = commit();
  git("update-ref", "refs/remotes/origin/main", head);
  git("switch", "-q", "-c", "main");
  const pushRun = { headSha: head, status: "completed", conclusion: "success" };
  const state = onMain([pushRun]);
  assert.equal(state.in_sync, true);
  assert.equal(state.ci, "success");
  assert.equal(state.pr, null);
  assert.deepEqual(state.blockers, blockers);
  assert.equal(state.ready, false);

  const failed = onMain([{ ...pushRun, conclusion: "failure" }]);
  assert.equal(failed.ci, "failure");
  assert.deepEqual(failed.blockers, [...blockers, "main 当前提交的 push CI 须全部通过。"]);

  assert.equal(onMain({ CI: [pushRun], Quality: [pushRun] }).ci, "success");
  assert.equal(
    onMain({ CI: [pushRun], Quality: [{ ...pushRun, conclusion: "failure" }] }).ci,
    "failure",
  );
  assert.equal(
    onMain({ CI: [pushRun], Quality: [{ ...pushRun, status: "in_progress" }] }).ci,
    "pending",
  );
  assert.equal(onMain({ CI: [pushRun], Quality: [] }).ci, "unknown");
  assert.equal(
    onMain({
      CI: [{ ...pushRun, status: "in_progress" }],
      Quality: [{ ...pushRun, headSha: "a".repeat(40) }],
    }).ci,
    "stale",
  );
});

test("off main the PR head blocker still appears for a ready spec with blockers", (t) => {
  const { write, commit, online, pr } = githubFixture(t);
  const blockers = ["证据区预览待本人确认"];
  write(spec, release({ ...manifest, stage: "ready", blockers }));
  commit();
  const state = online([pr]);
  assert.equal(state.in_sync, false);
  assert.equal(state.ci, "stale");
  assert.deepEqual(state.blockers, [...blockers, "PR 头须与 HEAD 一致且 CI 全部通过。"]);
});

test("unverified D sources keep the spec valid, block W1 and clear once D_ROOT is inherited", (t) => {
  const { write, commit, online, run, pr } = githubFixture(t);
  write(spec, release({ ...manifest, stage: "ready", blockers: [] }));
  const head = commit();
  const current = { ...pr, headRefOid: head };
  const withSources = { FIXTURE_D_SOURCES: "3" };
  const unverified = online([current], undefined, null, withSources);
  assert.equal(unverified.valid, true);
  assert.equal(unverified.ready, false);
  assert.deepEqual(unverified.d_sources, {
    status: "unverified",
    total: 3,
    uncommitted: [],
    mismatch: [],
  });
  assert.match(unverified.blockers.join(), /D 来源 3 条未核验，请设置 D_ROOT/);
  assert.match(
    run(["--offline"], {}, 0, withSources),
    /D 来源 unverified 共 3 条 未提交 0 不一致 0/,
  );

  const verified = online([current], undefined, null, { ...withSources, D_ROOT: "d-root" });
  assert.deepEqual(verified.d_sources, {
    status: "verified",
    total: 3,
    uncommitted: [],
    mismatch: [],
  });
  assert.deepEqual(verified.blockers, []);
  assert.equal(verified.ready, true);
});

test("mismatched or uncommitted D sources are forwarded as is and block W1 with one blocker", (t) => {
  const { write, commit, online, pr } = githubFixture(t);
  write(spec, release({ ...manifest, stage: "ready", blockers: [] }));
  const head = commit();
  const current = { ...pr, headRefOid: head };
  const mismatchFile = "01-产品目标与需求〔大版改·小版读〕/01-需求分析/需求清单.md";
  const env = {
    FIXTURE_D_SOURCES: "3",
    D_ROOT: "d-root",
    FIXTURE_D_MISMATCH: mismatchFile,
    FIXTURE_D_UNCOMMITTED: "02/新增.md",
  };
  const state = online([current], undefined, null, env);
  assert.equal(state.valid, true);
  assert.equal(state.ready, false);
  assert.deepEqual(state.d_sources, {
    status: "uncommitted",
    total: 3,
    uncommitted: ["02/新增.md"],
    mismatch: [mismatchFile],
  });
  assert.deepEqual(state.blockers, [
    "D 来源 2 条与 D 的 origin/main 不一致或未提交，须先提交并推送到 D 的 main",
  ]);

  const mismatchOnly = online([current], undefined, null, { ...env, FIXTURE_D_UNCOMMITTED: "" });
  assert.equal(mismatchOnly.d_sources.status, "mismatch");
  assert.deepEqual(mismatchOnly.blockers, [
    "D 来源 1 条与 D 的 origin/main 不一致或未提交，须先提交并推送到 D 的 main",
  ]);

  // Absolute or escaping paths are never forwarded.
  const unsafe = online([current], undefined, null, {
    ...env,
    FIXTURE_D_MISMATCH: "../outside.md",
  });
  assert.equal(unsafe.d_sources, null);
  assert.match(unsafe.blockers.join(), /未给出有效的 D 来源状态/);
});

test("only verified PR links supply issue state, never arbitrary mentions or template fields", (t) => {
  const { online, pr } = githubFixture(t);
  const issue = { url: `${url}/issues/42`, state: "OPEN" };
  assert.equal(online([pr]).issue, null);
  assert.equal(
    online([{ ...pr, closingIssuesReferences: [{ url: "https://example.invalid/issues/42" }] }])
      .issue,
    null,
  );
  const linked = { ...pr, body: `${pr.body} #42` };
  const result = online([linked], issue);
  assert.deepEqual(result.issue, { url: issue.url });
  assert.deepEqual(result.pr, {
    url: pr.url,
    headRefOid: pr.headRefOid,
    baseRefOid: pr.baseRefOid,
    isDraft: false,
  });
  assert.equal(result.ci, "success");
  assert.equal(result.ready, false);
  const closed = online([{ ...pr, closingIssuesReferences: [issue] }], {
    ...issue,
    state: "CLOSED",
  });
  assert.match(closed.blockers.join(), /已关闭/);
  assert.equal(online([linked], null).issue, null);
  assert.match(online([linked], null).blockers.join(), /无法核实 PR 关联单/);
  assert.equal(online([linked], { ...issue, url: `${url}/issues/43` }).issue, null);
});

const MILESTONE = { number: 24, title: "3.7 证据复用最小闭环", state: "open" };
const WORK_PACKAGE = {
  url: `${url}/issues/168`,
  state: "OPEN",
  title: "[v3.7][M42][W1] 历史证据共享契约与协作库无损升级",
  labels: [{ name: "工作包" }],
  milestone: MILESTONE,
};

test("product PRs carry the open version milestone and a registered work package", (t) => {
  const { write, commit, online, run, pr } = githubFixture(t);
  write(spec, release({ ...manifest, stage: "ready", blockers: [] }));
  const head = commit();
  const linked = {
    ...pr,
    headRefOid: head,
    milestone: MILESTONE,
    body: `${pr.body}\n关联 Issue：#168`,
  };
  const env = { FIXTURE_PRODUCT: "1" };
  const ok = online([linked], WORK_PACKAGE, null, env, [MILESTONE]);
  assert.deepEqual(ok.milestone, { expected: "3.7", status: "ok", number: 24 });
  assert.deepEqual(ok.blockers, []);
  assert.equal(ok.ready, true);
  assert.match(
    run(
      [""],
      { prs: [linked], issue: WORK_PACKAGE, remote: null, milestones: [MILESTONE] },
      0,
      env,
    ),
    /里程碑 ok 3\.7 #24/,
  );

  const noMilestone = online([{ ...linked, milestone: null }], WORK_PACKAGE, null, env, [
    MILESTONE,
  ]);
  assert.equal(noMilestone.milestone.status, "pr-missing");
  assert.match(noMilestone.blockers.join(), /PR 未设置里程碑/);
  const wrong = online(
    [{ ...linked, milestone: { number: 22, title: "3.6 自然引用", state: "open" } }],
    WORK_PACKAGE,
    null,
    env,
    [MILESTONE],
  );
  assert.equal(wrong.milestone.status, "pr-wrong");
  assert.match(wrong.blockers.join(), /不是本版 3\.7/);
  const closedPr = online(
    [{ ...linked, milestone: { ...MILESTONE, number: 23, state: "closed" } }],
    WORK_PACKAGE,
    null,
    env,
    [MILESTONE],
  );
  assert.equal(closedPr.milestone.status, "pr-closed");
  const absent = online([linked], WORK_PACKAGE, null, env, []);
  assert.equal(absent.milestone.status, "missing");
  assert.match(absent.blockers.join(), /缺少题名以 3\.7 开头/);
  const ambiguous = online([linked], WORK_PACKAGE, null, env, [
    MILESTONE,
    { number: 25, title: "v3.7 重开" },
  ]);
  assert.equal(ambiguous.milestone.status, "ambiguous");
  const failed = online([linked], WORK_PACKAGE, null, env, null);
  assert.equal(failed.milestone.status, "unavailable");
  assert.match(failed.blockers.join(), /查询失败/);
  // 3.7.1, 3.70 and 3.6.1 never stand in for 3.7, and no v3.7.0 title is demanded.
  const decoys = online([linked], WORK_PACKAGE, null, env, [
    { number: 26, title: "3.7.1 后续修复" },
    { number: 27, title: "3.70 备注" },
    { number: 28, title: "v3.6.1 大文件与超长函数限范围治理" },
  ]);
  assert.equal(decoys.milestone.status, "missing");

  // A PR without a linked issue cannot bypass attribution.
  const unlinked = online([{ ...linked, body: "没有关联单" }], WORK_PACKAGE, null, env, [
    MILESTONE,
  ]);
  assert.equal(unlinked.milestone.status, "unlinked");
  assert.match(unlinked.blockers.join(), /关联单不能绕过归属核对/);

  // Incomplete work package registration blocks too.
  const unlabeled = online([linked], { ...WORK_PACKAGE, labels: [] }, null, env, [MILESTONE]);
  assert.match(unlabeled.blockers.join(), /「工作包」标签/);
  const titled = online([linked], { ...WORK_PACKAGE, title: "历史证据工作包" }, null, env, [
    MILESTONE,
  ]);
  assert.match(titled.blockers.join(), /题头/);
  const offMilestone = online([linked], { ...WORK_PACKAGE, milestone: { number: 22 } }, null, env, [
    MILESTONE,
  ]);
  assert.match(offMilestone.blockers.join(), /版本工作包未归属/);
  // A closed linked work package is blocked and never reads as attributed.
  const closedIssue = online([linked], { ...WORK_PACKAGE, state: "CLOSED" }, null, env, [
    MILESTONE,
  ]);
  assert.equal(closedIssue.milestone.status, "closed");
  assert.match(closedIssue.blockers.join(), /已关闭/);
  // A trailing note on the template field is parsed.
  const noted = online(
    [{ ...linked, body: `${pr.body}\n关联 Issue：#168 （W1）` }],
    WORK_PACKAGE,
    null,
    env,
    [MILESTONE],
  );
  assert.equal(noted.milestone.status, "ok");
  // A filled but malformed linkage blocks.
  const malformed = online(
    [{ ...linked, body: `${pr.body}\n关联 Issue：168 （W1）` }],
    WORK_PACKAGE,
    null,
    env,
    [MILESTONE],
  );
  assert.match(malformed.blockers.join(), /关联 Issue 填写格式有误/);
});

test("fix titles linking the work package are verified, plain patches stay exempt", (t) => {
  const { write, commit, online, pr } = githubFixture(t);
  write(spec, release({ ...manifest, stage: "ready", blockers: [] }));
  const head = commit();
  const linked = {
    ...pr,
    headRefOid: head,
    milestone: MILESTONE,
    body: `${pr.body}\n关联 Issue：#168`,
  };
  const env = { FIXTURE_PRODUCT: "1" };
  const patchEnv = { ...env, FIXTURE_EXPECTED_GATE: "--patch --base origin/main --json" };
  const verified = online(
    [{ ...linked, title: "fix: 修正证据记录" }],
    WORK_PACKAGE,
    null,
    patchEnv,
    [MILESTONE],
  );
  assert.equal(verified.milestone.status, "ok");
  const fixMissing = online(
    [{ ...linked, title: "fix: 修正证据记录", milestone: null }],
    WORK_PACKAGE,
    null,
    patchEnv,
    [MILESTONE],
  );
  assert.equal(fixMissing.milestone.status, "pr-missing");
  assert.match(fixMissing.blockers.join(), /PR 未设置里程碑/);
  const docs = online([{ ...linked, title: "docs(v3.7): 登记" }], WORK_PACKAGE, null, env, [
    MILESTONE,
  ]);
  assert.equal(docs.milestone.status, "ok");
  // A mis-versioned work package linked from a fix PR is verified and blocked, never bypassed.
  const stale = online(
    [{ ...linked, title: "fix: 修正证据记录" }],
    { ...WORK_PACKAGE, title: "[v3.6][M9][W2] 大文件治理", milestone: { number: 22 } },
    null,
    patchEnv,
    [MILESTONE],
  );
  assert.equal(stale.milestone.status, "title");
  assert.ok(stale.blockers.length > 0);

  // A plain patch without a work package link (label or full header) is not milestone-gated;
  // a bare [v3.7] title prefix on a normal issue does not trigger the gate either.
  const ordinary = {
    url: `${url}/issues/170`,
    state: "OPEN",
    title: "[v3.7] 普通问题单",
    labels: [],
  };
  const patch = online(
    [{ ...linked, title: "fix: 修正检索", body: "没有关联单", milestone: null }],
    undefined,
    null,
    patchEnv,
  );
  assert.equal(patch.milestone, null);
  assert.equal(patch.blockers.length, 0);
  const ordinaryIssue = online(
    [{ ...linked, title: "fix: 修正检索", milestone: null, body: `${pr.body}\n关联 Issue：#170` }],
    ordinary,
    null,
    patchEnv,
    [MILESTONE],
  );
  assert.equal(ordinaryIssue.milestone, null);
  assert.equal(ordinaryIssue.blockers.length, 0);
});

test("ordinary fix PRs use the patch route without reading the active specification", (t) => {
  const { online, run, pr, head } = githubFixture(t);
  const env = { FIXTURE_EXPECTED_GATE: "--patch --base origin/main --json" };
  for (const title of [
    "fix: 普通修复",
    "fix(web): 普通修复",
    "chore(deps): 升级依赖",
    "build(deps): 升级构建依赖",
  ]) {
    const state = online(
      [{ ...pr, headRefOid: head, title, body: "没有关联单", milestone: null }],
      undefined,
      null,
      env,
    );
    assert.equal(state.spec, null);
    assert.equal(state.version, null);
    assert.equal(state.route, "patch");
    assert.equal(state.stage, null);
    assert.equal(state.ready, false);
    assert.equal(state.valid, true);
    assert.deepEqual(state.blockers, []);
    assert.equal(state.milestone, null);
  }
  const failedGate = run(
    ["--json"],
    {
      prs: [
        { ...pr, headRefOid: head, title: "fix: 普通修复", body: "没有关联单", milestone: null },
      ],
      remote: null,
    },
    1,
    { ...env, FIXTURE_GATE_OK: "0" },
  );
  assert.match(failedGate.blockers.join(), /补丁路线校验失败/);
});

test("preview beats a fix title, inherited patch settings and work package attribution", (t) => {
  const { git, run, write, commit, pr } = githubFixture(t);
  const headRefName = "codex/v3.7-preview";
  git("switch", "-q", "-c", headRefName);
  write(spec, release({ ...manifest, blockers: [], preview: { required: true } }));
  const head = commit();
  const preview = {
    ...pr,
    headRefName,
    headRefOid: head,
    title: "fix: 样稿",
    body: "关联 Issue：#168",
  };
  const github = { prs: [preview], issue: WORK_PACKAGE, remote: pr.baseRefOid };
  const env = {
    REUSE_PATCH: "1",
    REUSE_SPEC: "docs/releases/v3.6.md",
    REUSE_BRANCH: "other",
    REUSE_PULL_REQUEST: "1",
    FIXTURE_DESIGN: '{"complete":true}',
    FIXTURE_PRODUCT: "1",
    FIXTURE_EXPECTED_GATE: "--base origin/main --json",
  };
  const state = run(["--json", "--require-handoff"], github, 1, env);
  assert.equal(state.route, "preview");
  assert.equal(state.recovery.phase, "preview");
  assert.match(state.recovery.next, /签收.*另开规格 PR/);
  assert.equal(state.stage, "preflight");
  assert.equal(state.spec, spec);
  assert.equal(state.milestone, null);
  assert.equal(state.ready, false);
  assert.equal(state.delivery.handoff, false);
  assert.match(state.delivery.blockers.join(), /样稿/);
  assert.equal(run(["--offline", "--json"], {}, 0, env).route, "preview");
});

test("only a branch's own fix commit selects patch before a PR, then the PR title wins", (t) => {
  const { write, commit, git, run, pr, head } = githubFixture(t);
  write("change.txt", "local");
  const current = commit("fix: 分支修复");
  const patch = run(["--json"], { prs: [], remote: head }, 0, {
    FIXTURE_EXPECTED_GATE: "--patch --base origin/main --json",
  });
  assert.equal(patch.route, "patch");
  assert.equal(patch.ready, false);
  assert.equal(patch.recovery.phase, "push");
  const landed = run(
    ["--json"],
    { prs: [], remote: head, merged: [{ isCrossRepository: false, headRefOid: current }] },
    0,
    {
      FIXTURE_EXPECTED_GATE: "--patch --base origin/main --json",
    },
  );
  assert.equal(landed.recovery.phase, "merged");
  const specPr = { ...pr, headRefOid: current };
  assert.equal(run(["--json"], { prs: [specPr], remote: head }).route, "spec");
  git("update-ref", "refs/remotes/origin/main", current);
  assert.equal(run(["--json"], { prs: [], remote: current }).route, "spec");
});

test("a PR overrides inherited local patch settings and reports the checker's route", (t) => {
  const { run, head, pr } = githubFixture(t);
  const local = run(["--json"], { prs: [], remote: head }, 0, {
    REUSE_PATCH: "1",
    FIXTURE_EXPECTED_GATE: "--patch --base origin/main --json",
  });
  assert.equal(local.route, "patch");
  assert.equal(local.recovery.phase, "no-pr");
  assert.match(local.recovery.next, /pnpm pr:open/);
  const checked = run(["--json"], { prs: [pr], remote: head }, 0, {
    REUSE_PATCH: "1",
    FIXTURE_ROUTE: "check",
  });
  assert.equal(checked.route, "check");
  assert.equal(checked.stage, "preflight");
  assert.equal(checked.recovery.phase, "blocked");
  assert.equal(checked.recovery.next, manifest.blockers[0]);
});

test("an identified work package fails closed when no unique version resolves", (t) => {
  const { git, write, commit, run, pr } = githubFixture(t);
  write("package.json", JSON.stringify({ version: "3.7.0" }));
  git("update-ref", "refs/remotes/origin/main", commit());
  const linked = { ...pr, body: `${pr.body}\n关联 Issue：#168` };
  const noSpec = run(["--json"], { prs: [linked], issue: WORK_PACKAGE, remote: null }, 1);
  assert.match(noSpec.blockers.join(), /无法解析唯一活跃版本规格/);
  // A patch PR that links no work package is not milestone-gated here.
  const patch = run(
    ["--json"],
    { prs: [{ ...linked, body: "没有关联单", title: "fix: 修补" }], remote: null },
    0,
    { FIXTURE_EXPECTED_GATE: "--patch --base origin/main --json" },
  );
  assert.equal(patch.milestone, null);
  assert.deepEqual(patch.blockers, []);
});

test("stale, incomplete, pending, failed and dirty checks cannot report current success", (t) => {
  const { online, pr, jobs, git, write } = githubFixture(t);
  const previous = "a".repeat(40);
  assert.equal(online([{ ...pr, headRefOid: previous }]).ci, "stale");
  const ci = (statusCheckRollup) => online([{ ...pr, statusCheckRollup }]).ci;
  assert.equal(ci([]), "unknown");
  assert.equal(ci(jobs.slice(1)), "partial");
  assert.equal(ci([...jobs, { ...jobs[0], headSha: previous }]), "stale");
  assert.equal(ci([...jobs, { ...jobs[0], status: "QUEUED" }]), "pending");
  assert.equal(ci([...jobs, { ...jobs[0], conclusion: "FAILURE" }]), "failure");
  assert.equal(ci([...jobs, { ...jobs[0], conclusion: "SKIPPED" }]), "partial");
  const quality = jobs.find((job) => job.name === "quality");
  assert.equal(
    ci([
      ...jobs.filter((job) => job.name !== "quality"),
      { ...quality, conclusion: "CANCELLED", completedAt: "2026-12-29T20:00:00Z" },
      { ...quality, conclusion: "SUCCESS", completedAt: "2026-12-29T21:00:00Z" },
    ]),
    "success",
  );
  assert.equal(
    ci([
      ...jobs.filter((job) => job.name !== "quality"),
      { ...quality, conclusion: "SUCCESS", completedAt: "2026-12-29T20:00:00Z" },
      { ...quality, conclusion: "CANCELLED", completedAt: "2026-12-29T21:00:00Z" },
    ]),
    "failure",
  );
  assert.equal(
    ci([
      ...jobs.filter((job) => job.name !== "quality"),
      {
        ...quality,
        conclusion: "SUCCESS",
        startedAt: "2026-12-29T20:00:00Z",
        completedAt: "2026-12-29T21:00:00Z",
      },
      {
        ...quality,
        status: "IN_PROGRESS",
        conclusion: null,
        startedAt: "2026-12-29T21:30:00Z",
        completedAt: "0001-01-01T00:00:00Z",
      },
    ]),
    "pending",
  );
  assert.equal(
    ci([
      ...jobs.filter((job) => job.name !== "quality"),
      {
        ...quality,
        conclusion: "SUCCESS",
        startedAt: "2026-12-29T20:00:00Z",
        completedAt: "2026-12-29T22:00:00Z",
      },
      {
        ...quality,
        conclusion: "CANCELLED",
        startedAt: "2026-12-29T21:30:00Z",
        completedAt: "2026-12-29T21:45:00Z",
      },
    ]),
    "failure",
  );
  const zeroTime = "0001-01-01T00:00:00Z";
  const timedSuccess = {
    ...quality,
    conclusion: "SUCCESS",
    startedAt: "2026-12-29T20:00:00Z",
    completedAt: "2026-12-29T21:00:00Z",
  };
  const zeroQueued = {
    ...quality,
    status: "QUEUED",
    conclusion: null,
    startedAt: zeroTime,
    completedAt: zeroTime,
  };
  const otherJobs = jobs.filter((job) => job.name !== "quality");
  assert.equal(ci([...otherJobs, timedSuccess, zeroQueued]), "pending");
  assert.equal(ci([...otherJobs, zeroQueued, timedSuccess]), "pending");
  assert.equal(
    ci([
      ...otherJobs,
      { ...quality, conclusion: "SUCCESS", completedAt: "2026-12-29T21:00:00Z" },
      zeroQueued,
    ]),
    "pending",
  );
  assert.equal(
    ci([
      ...otherJobs,
      { ...quality, conclusion: "SUCCESS", startedAt: "2026-12-29T20:00:00Z" },
      { ...quality, conclusion: "FAILURE" },
    ]),
    "failure",
  );
  assert.equal(
    ci([
      ...otherJobs,
      { ...quality, conclusion: "SUCCESS", startedAt: "2026-12-29T21:00:00Z" },
      { ...quality, status: "IN_PROGRESS", conclusion: null, startedAt: "2026-12-29T20:00:00Z" },
    ]),
    "pending",
  );
  assert.equal(
    ci([
      ...otherJobs,
      { ...quality, conclusion: "SUCCESS", startedAt: "2026-12-29T21:00:00Z" },
      { ...quality, conclusion: "FAILURE", startedAt: "2026-12-29T21:00:00Z" },
    ]),
    "failure",
  );
  // A third stale rerun without a usable start time must not mask a later failure.
  const lateFailure = {
    ...quality,
    conclusion: "FAILURE",
    startedAt: "2026-12-29T21:30:00Z",
    completedAt: "2026-12-29T21:45:00Z",
  };
  const earlySuccess = {
    ...quality,
    conclusion: "SUCCESS",
    startedAt: "2026-12-29T20:00:00Z",
    completedAt: "2026-12-29T22:00:00Z",
  };
  const zeroStartedSuccess = {
    ...quality,
    conclusion: "SUCCESS",
    startedAt: zeroTime,
    completedAt: "2026-12-29T19:00:00Z",
  };
  const missingStartedSuccess = {
    ...quality,
    conclusion: "SUCCESS",
    completedAt: "2026-12-29T19:00:00Z",
  };
  assert.equal(ci([...otherJobs, earlySuccess, lateFailure, zeroStartedSuccess]), "failure");
  assert.equal(ci([...otherJobs, earlySuccess, lateFailure, missingStartedSuccess]), "failure");
  assert.equal(ci([...otherJobs, zeroStartedSuccess, lateFailure, earlySuccess]), "failure");
  assert.equal(ci([...otherJobs, missingStartedSuccess, lateFailure, earlySuccess]), "failure");
  write("untracked", "PRIVATE_OUTPUT");
  assert.equal(ci(jobs), "dirty");
  git("add", "untracked");
  assert.equal(ci(jobs), "dirty");
});

test("mixed start-time rerun records cannot mask a later failure at admission", (t) => {
  const { write, commit, git, run, pr, jobs } = githubFixture(t);
  write(spec, release({ ...manifest, stage: "ready", blockers: [] }));
  const head = commit();
  git("update-ref", "refs/remotes/origin/main", head);
  const quality = jobs.find((job) => job.name === "quality");
  const rollup = [
    ...jobs.filter((job) => job.name !== "quality"),
    {
      ...quality,
      conclusion: "SUCCESS",
      startedAt: "2026-12-29T20:00:00Z",
      completedAt: "2026-12-29T22:00:00Z",
    },
    {
      ...quality,
      conclusion: "FAILURE",
      startedAt: "2026-12-29T21:30:00Z",
      completedAt: "2026-12-29T21:45:00Z",
    },
    {
      ...quality,
      conclusion: "SUCCESS",
      startedAt: "0001-01-01T00:00:00Z",
      completedAt: "2026-12-29T19:00:00Z",
    },
  ];
  const state = run(
    ["--json", "--require-reviewable"],
    {
      prs: [
        {
          ...pr,
          headRefOid: head,
          title: "fix: 普通补丁",
          body: "没有关联单",
          milestone: null,
          statusCheckRollup: rollup,
        },
      ],
      remote: head,
    },
    1,
    { FIXTURE_EXPECTED_GATE: "--patch --base origin/main --json" },
  );
  assert.equal(state.ci, "failure");
  assert.equal(state.recovery.phase, "ci-failed");
  assert.equal(state.delivery.reviewable, false);
  assert.match(state.delivery.blockers.join(), /CI 状态为 failure/);
});

test("unorderable live rerun checks block delivery admission", (t) => {
  const { write, commit, git, run, pr, jobs } = githubFixture(t);
  write(spec, release({ ...manifest, stage: "ready", blockers: [] }));
  const head = commit();
  git("update-ref", "refs/remotes/origin/main", head);
  const quality = jobs.find((job) => job.name === "quality");
  const rollup = [
    ...jobs.filter((job) => job.name !== "quality"),
    { ...quality, conclusion: "SUCCESS", startedAt: "2026-12-29T20:00:00Z" },
    {
      ...quality,
      status: "QUEUED",
      conclusion: null,
      startedAt: "0001-01-01T00:00:00Z",
      completedAt: "0001-01-01T00:00:00Z",
    },
  ];
  const state = run(
    ["--json", "--require-reviewable"],
    {
      prs: [
        {
          ...pr,
          headRefOid: head,
          title: "fix: 普通补丁",
          body: "没有关联单",
          milestone: null,
          statusCheckRollup: rollup,
        },
      ],
      remote: head,
    },
    1,
    { FIXTURE_EXPECTED_GATE: "--patch --base origin/main --json" },
  );
  assert.equal(state.ci, "pending");
  assert.equal(state.recovery.phase, "ci-pending");
  assert.equal(state.delivery.reviewable, false);
  assert.match(state.delivery.blockers.join(), /CI 状态为 pending/);
});

test("split Quality and CI rollup allows skipped e2e/windows-gate but fails on Quality failure", (t) => {
  const { online, pr } = githubFixture(t);
  const ci = (statusCheckRollup) => online([{ ...pr, statusCheckRollup }]).ci;
  const splitJobs = [
    { name: "quality", workflowName: "Quality", status: "COMPLETED", conclusion: "SUCCESS" },
    { name: "changes", workflowName: "CI", status: "COMPLETED", conclusion: "SUCCESS" },
    { name: "unit-build", workflowName: "CI", status: "COMPLETED", conclusion: "SUCCESS" },
    { name: "e2e", workflowName: "CI", status: "COMPLETED", conclusion: "SUCCESS" },
    { name: "windows-gate", workflowName: "CI", status: "COMPLETED", conclusion: "SKIPPED" },
  ];
  assert.equal(ci(splitJobs), "success");
  assert.equal(
    ci(splitJobs.map((job) => (job.name === "e2e" ? { ...job, conclusion: "SKIPPED" } : job))),
    "success",
  );
  assert.equal(
    ci(splitJobs.map((job) => (job.name === "quality" ? { ...job, conclusion: "FAILURE" } : job))),
    "failure",
  );
  assert.equal(
    ci([
      ...splitJobs.filter((job) => job.name !== "changes" && job.name !== "quality"),
      { ...splitJobs[1], status: "QUEUED", conclusion: null },
      { ...splitJobs[0], conclusion: "FAILURE" },
    ]),
    "failure",
  );
  assert.equal(
    ci([
      ...splitJobs.filter((job) => job.name !== "changes" && job.name !== "quality"),
      { ...splitJobs[1], conclusion: "SKIPPED" },
      { ...splitJobs[0], conclusion: "FAILURE" },
    ]),
    "failure",
  );
  assert.equal(
    ci(splitJobs.map((job) => (job.name === "quality" ? { ...job, conclusion: "SKIPPED" } : job))),
    "partial",
  );
});

test("recovery prioritizes missing design over the preview instruction and exposes a single lookup", (t) => {
  const { write, run, local } = fixture(t);
  write(
    spec,
    release({
      ...manifest,
      stage: "ready",
      preview: { required: true },
      blockers: [],
      next: "开始样稿",
    }),
  );
  const env = {
    FIXTURE_DESIGN: JSON.stringify({
      complete: false,
      requirement_rows: [],
      ac: [],
      ui: [],
      index: [],
      missing: ["docs/contracts/07.md:4 缺少 UI-R3-01", "ghp_private"],
    }),
  };
  const state = local(0, env);
  assert.equal(state.next, "设计不完整，先补01/07");
  assert.equal(state.valid, true);
  assert.equal(state.ready, false);
  assert.match(state.blockers.join(), /07.md:4 缺少 UI-R3-01/);
  assert.match(run(["--offline"], {}, 0, env), /node scripts\/workflow.mjs --design/);
});

test("GOV-001: clean main discovers a dirty sibling worktree with no open PR", (t) => {
  const { git, online } = githubFixture(t);
  const featureDir = mkdtempSync(join(tmpdir(), "gov001-feature-"));
  t.after(() => rmSync(featureDir, { recursive: true, force: true }));
  git("worktree", "add", featureDir, "-b", "gov001-feature");
  for (let index = 0; index < 35; index += 1) {
    writeFileSync(join(featureDir, `changed-${index}.txt`), `patch content ${index}\n`);
  }
  const state = online([]);
  assert.ok(Array.isArray(state.worktrees), "workflow --json must expose worktrees");
  const feature = state.worktrees.find((entry) => entry.branch === "gov001-feature");
  assert.ok(feature, "must discover the dirty sibling worktree");
  assert.equal(feature.dirty, true);
  assert.equal(feature.pr, null);
  assert.equal(state.in_sync, true);
  assert.equal(state.ci, "no-pr");
});

test("a clean main points to unfinished work in the sibling, with its matching PR", (t) => {
  const { git, head, pr, run } = githubFixture(t);
  git("switch", "-q", "-c", "main");
  const sibling = mkdtempSync(join(tmpdir(), "workflow sibling-"));
  t.after(() => rmSync(sibling, { recursive: true, force: true }));
  git("worktree", "add", sibling, "-b", "sibling");
  writeFileSync(join(sibling, "unfinished.txt"), "pending");
  const github = {
    remote: head,
    runs: [{ headSha: head, status: "completed", conclusion: "success" }],
    prs: [
      { ...pr, headRefName: "sibling", isCrossRepository: true, url: `${url}/pull/8` },
      { ...pr, headRefName: "sibling" },
    ],
  };
  const state = run(["--json"], github);
  assert.equal(state.in_sync, true);
  assert.equal(state.worktree_pr_status, "ok");
  assert.deepEqual(state.worktrees[0].pr, { url: pr.url, headRefOid: head });
  assert.equal(state.recovery.phase, "worktree");
  assert.match(state.recovery.next, /未提交.*授权/);
  assert.match(run([], github), /兄弟工作树 .*workflow sibling-.*未提交.*pull\/7/);
});

test("dozens of siblings share one bounded PR query and failures stay unknown", () => {
  const root = join(tmpdir(), "primary");
  const head = "a".repeat(40);
  const listing = Array.from({ length: 65 }, (_, i) =>
    [
      `worktree ${join(tmpdir(), `tree-${i}`)}`,
      `HEAD ${head}`,
      `branch refs/heads/topic-${i}`,
      "",
    ].join("\0"),
  ).join("\0");
  const pr = {
    headRefName: "topic-64",
    headRefOid: head,
    url: `${url}/pull/8`,
    isCrossRepository: false,
  };
  function inventory(prs, offline = false) {
    let requests = 0;
    function run(command, args) {
      if (command === "gh") {
        requests++;
        assert.equal(args.includes("--head"), false);
        assert.ok(args.includes("--limit"));
        return JSON.stringify(prs);
      }
      if (args[0] === "worktree") return listing;
      if (args[0] === "rev-list") return "2";
      assert.ok(args.includes("status"));
      return "";
    }
    const result = observeWorktrees({
      run,
      root,
      offline,
      sha: /^[a-f0-9]{40}$/,
      originMain: "b".repeat(40),
    });
    assert.equal(requests, offline ? 0 : 1);
    assert.equal(result.worktrees.length, 65);
    assert.equal(result.worktrees[64].aheadCount, 2);
    return result;
  }
  assert.equal(inventory([pr]).worktrees[64].pr.url, pr.url);
  assert.equal(inventory(null).worktree_pr_status, "unknown");
  assert.equal(inventory([pr, pr]).worktree_pr_status, "unknown");
  assert.equal(inventory([], true).worktree_pr_status, "offline");
});

test("review evidence leads to draft promotion, then handoff verification before manual merge", () => {
  const green = {
    valid: true,
    ci: "success",
    baseline: { local: "base", remote: "base" },
    reviewEvidence: { valid: true },
    deliveryGatePassed: true,
    pr: { isDraft: false },
  };
  const recover = (fields) =>
    recoveryStep(
      { ...green, ...fields },
      { branch: "topic", queryFailed: false, reviewable: true },
    );
  assert.equal(recover({ pr: { isDraft: true } }).phase, "draft");
  assert.equal(recover({ deliveryGatePassed: false }).phase, "delivery-check");
  assert.equal(recover({}).phase, "handoff-check");
  assert.match(recover({}).next, /--require-handoff/);
  const deliveryPending = recover({
    deliveryGatePassed: false,
    delivery: { handoff: false, blockers: ["当前 delivery-gate 尚未通过。"] },
  });
  assert.equal(deliveryPending.phase, "delivery-check");
  const blocked = recover({ delivery: { handoff: false, blockers: ["请核对范围来源。"] } });
  assert.equal(blocked.phase, "blocked");
  assert.match(blocked.next, /范围来源/);
  const passed = recover({ delivery: { handoff: true, blockers: [] } });
  assert.equal(passed.phase, "handoff");
  assert.match(passed.next, /人工 Squash/);
});

test("GOV-002: --require-reviewable passes on clean green PR and blocks dirty or missing PR", (t) => {
  const { write, commit, git, online, run, pr, jobs } = githubFixture(t);
  write(spec, release({ ...manifest, stage: "ready", blockers: [] }));
  const head = commit();
  git("update-ref", "refs/remotes/origin/main", head);
  const green = { ...pr, headRefOid: head, isDraft: false };
  const ok = run(["--json", "--require-reviewable"], { prs: [green], remote: head }, 0);
  assert.equal(ok.ci, "success");
  assert.equal(ok.delivery.reviewable, true);
  assert.equal(ok.delivery.exitCode, 0);
  assert.equal(ok.recovery.phase, "review");
  assert.match(ok.recovery.next, /--require-reviewable.*独立复核/);
  assert.equal(ok.stage, "ready");
  assert.equal(ok.next, manifest.next);
  const cli = run([], { prs: [green], remote: head });
  assert.match(cli, /恢复阶段 review\n下一步 .*独立复核/);
  const stale = run(["--json"], { prs: [pr], remote: head });
  assert.equal(stale.recovery.phase, "stale");
  assert.match(stale.recovery.next, /HEAD/);
  const failed = run(
    ["--json", "--require-reviewable"],
    {
      prs: [{ ...green, statusCheckRollup: jobs.map((j) => ({ ...j, conclusion: "FAILURE" })) }],
      remote: head,
    },
    1,
  );
  assert.equal(failed.delivery.reviewable, false);
  assert.match(failed.delivery.blockers.join(), /CI 状态为 failure/);
  write("stale.txt", "dirty");
  const dirty = run(["--json", "--require-reviewable"], { prs: [green], remote: head }, 1);
  assert.equal(dirty.delivery.reviewable, false);
  assert.equal(dirty.recovery.phase, "dirty");
  assert.match(dirty.delivery.blockers.join(), /未提交/);
  const noPr = run(["--json", "--require-reviewable"], { prs: [], remote: head }, 1);
  assert.equal(noPr.delivery.reviewable, false);
  assert.match(noPr.delivery.blockers.join(), /没有开放 PR/);

  const queryFailed = run(["--json", "--require-reviewable"], { prs: [green], remote: null }, 2);
  assert.equal(queryFailed.delivery.exitCode, 2);
  assert.equal(queryFailed.recovery.phase, "dirty");
  assert.match(queryFailed.delivery.blockers.join(), /查询失败/);

  git("update-ref", "refs/remotes/origin/main", head);
  git("clean", "-qfd");
  git("switch", "-q", "-c", "main");
  const pushRun = { headSha: head, status: "completed", conclusion: "success" };
  const mainNoPr = run(
    ["--json", "--require-reviewable"],
    { remote: head, runs: { CI: [pushRun], Quality: [pushRun] } },
    1,
  );
  assert.equal(mainNoPr.pr, null);
  assert.equal(mainNoPr.ci, "success");
  assert.equal(mainNoPr.delivery.reviewable, false);
  assert.match(mainNoPr.delivery.blockers.join(), /没有开放 PR/);
});

test("GOV-005: --require-handoff requires non-draft PR with review evidence link", (t) => {
  const { write, commit, git, run, pr } = githubFixture(t);
  write(spec, release({ ...manifest, stage: "ready", blockers: [] }));
  const head = commit();
  git("update-ref", "refs/remotes/origin/main", head);
  const reviewBody = [
    pr.body,
    "- 治理授权：AGENTS.md",
    `- 外部独立复核链接：${url}/issues/298#issuecomment-123`,
    "- 复核 PR：#7",
    `- 复核 head：${head}`,
    `- 复核 base：${head}`,
    "- 复核时序：复核晚于 PR 创建",
    "- 必改清零：0",
  ].join("\n");
  const draft = { ...pr, headRefOid: head, isDraft: true, body: reviewBody };
  const withoutReview = { ...pr, headRefOid: head, isDraft: false };
  const withReview = {
    ...pr,
    statusCheckRollup: [
      ...pr.statusCheckRollup,
      {
        workflowName: "Delivery",
        name: "delivery-gate",
        status: "COMPLETED",
        conclusion: "SUCCESS",
      },
    ],
    baseRefName: "main",
    baseRefOid: head,
    createdAt: "2026-12-29T20:00:00Z",
    headRefOid: head,
    isDraft: false,
    body: reviewBody,
  };
  const bareLink = {
    ...withReview,
    body: `${pr.body}\n- 外部独立复核链接：${url}/issues/298`,
  };
  const staleEvidence = {
    ...withReview,
    body: reviewBody.replace(head, "c".repeat(40)),
  };
  const earlyTimeline = {
    ...withReview,
    body: reviewBody.replace("复核晚于 PR 创建", "复核早于 PR 创建"),
  };
  const oversizedHead = {
    ...withReview,
    body: reviewBody.replace(`复核 head：${head}`, `复核 head：${head}a`),
  };
  const draftRun = run(["--json", "--require-handoff"], { prs: [draft], remote: head }, 1);
  assert.equal(draftRun.delivery.handoff, false);
  assert.match(draftRun.delivery.blockers.join(), /Draft/);
  const noReview = run(["--json", "--require-handoff"], { prs: [withoutReview], remote: head }, 1);
  assert.equal(noReview.delivery.handoff, false);
  assert.match(noReview.delivery.blockers.join(), /缺少独立复核/);
  const bare = run(["--json", "--require-handoff"], { prs: [bareLink], remote: head }, 1);
  assert.equal(bare.delivery.handoff, false);
  assert.match(bare.delivery.blockers.join(), /缺少独立复核/);
  const stale = run(["--json", "--require-handoff"], { prs: [staleEvidence], remote: head }, 1);
  assert.equal(stale.delivery.handoff, false);
  assert.match(stale.delivery.blockers.join(), /独立复核记录未绑定/);
  const early = run(["--json", "--require-handoff"], { prs: [earlyTimeline], remote: head }, 1);
  assert.equal(early.delivery.handoff, false);
  assert.match(early.delivery.blockers.join(), /独立复核记录未绑定/);
  const oversized = run(["--json", "--require-handoff"], { prs: [oversizedHead], remote: head }, 1);
  assert.equal(oversized.delivery.handoff, false);
  assert.match(oversized.delivery.blockers.join(), /独立复核记录未绑定/);
  const comment = {
    html_url: `${url}/issues/298#issuecomment-123`,
    created_at: "2026-12-29T21:00:00Z",
    author_association: "OWNER",
    body: reviewBody,
  };
  const unavailable = run(["--json", "--require-handoff"], { prs: [withReview], remote: head }, 2);
  assert.equal(unavailable.delivery.handoff, false);
  const missingGate = run(
    ["--json", "--require-handoff"],
    { prs: [{ ...withReview, statusCheckRollup: pr.statusCheckRollup }], remote: head, comment },
    1,
  );
  assert.equal(missingGate.delivery.handoff, false);
  assert.equal(missingGate.delivery.reviewable, true);
  assert.equal(missingGate.recovery.phase, "delivery-check");
  const ok = run(["--json", "--require-handoff"], { prs: [withReview], remote: head, comment }, 0);
  assert.equal(ok.delivery.handoff, true);
  assert.equal(ok.delivery.exitCode, 0);

  const missingFlag = run(
    ["--json", "--require-reviewable"],
    { prs: [{ ...withReview, isDraft: undefined }], remote: head },
    2,
  );
  assert.equal(missingFlag.delivery.exitCode, 2);
  const failedIssue = run(
    ["--json", "--require-reviewable"],
    { prs: [{ ...withReview, body: `${reviewBody}\n关联 Issue：#42` }], issue: null, remote: head },
    2,
  );
  assert.equal(failedIssue.delivery.exitCode, 2);
  assert.match(failedIssue.blockers.join(), /无法核实 PR 关联单/);

  git("update-ref", "-d", "refs/remotes/origin/main");
  const missingBaseline = run(
    ["--json", "--require-reviewable"],
    { prs: [withReview], remote: head },
    2,
  );
  assert.equal(missingBaseline.delivery.exitCode, 2);
  assert.match(missingBaseline.delivery.blockers.join(), /查询失败|未知/);
});

test("GOV-005: preflight governance can be reviewable without crossing W1", (t) => {
  const { write, commit, git, run, pr } = githubFixture(t);
  write(spec, release({ ...manifest, blockers: [] }));
  const head = commit();
  git("update-ref", "refs/remotes/origin/main", head);
  const state = run(
    ["--json", "--require-reviewable"],
    { prs: [{ ...pr, headRefOid: head }], remote: head },
    0,
  );
  assert.equal(state.stage, "preflight");
  assert.equal(state.ready, false);
  assert.equal(state.delivery.reviewable, true);
  assert.equal(state.delivery.exitCode, 0);
  const bothGates = run(
    ["--json", "--require-ready", "--require-reviewable"],
    { prs: [{ ...pr, headRefOid: head }], remote: head },
    1,
  );
  assert.equal(bothGates.ready, false);
  assert.equal(bothGates.delivery.reviewable, true);
  assert.equal(bothGates.delivery.exitCode, 0);
});

test("GOV-004/007: delivery admission honors route, source and milestone gates", (t) => {
  const { write, commit, git, run, pr } = githubFixture(t);
  write(spec, release({ ...manifest, stage: "ready", blockers: [] }));
  const head = commit();
  git("update-ref", "refs/remotes/origin/main", head);
  const linked = {
    ...pr,
    headRefOid: head,
    title: "feat: 产品施工",
    milestone: MILESTONE,
    body: `${pr.body}\n关联 Issue：#168`,
  };
  const env = { FIXTURE_PRODUCT: "1" };
  const patchEnv = { ...env, FIXTURE_EXPECTED_GATE: "--patch --base origin/main --json" };
  const wrongWorkPackage = run(
    ["--json", "--require-reviewable"],
    {
      prs: [linked],
      issue: { ...WORK_PACKAGE, milestone: { number: 22, title: "3.6 旧版" } },
      remote: head,
      milestones: [MILESTONE],
    },
    1,
    env,
  );
  assert.equal(wrongWorkPackage.delivery.reviewable, false);
  assert.match(wrongWorkPackage.blockers.join(), /版本工作包未归属/);
  assert.match(wrongWorkPackage.delivery.blockers.join(), /存在未清零/);

  const patch = run(
    ["--json", "--require-reviewable"],
    {
      prs: [{ ...pr, headRefOid: head, title: "fix: 普通补丁", milestone: null }],
      remote: head,
    },
    0,
    patchEnv,
  );
  assert.equal(patch.delivery.reviewable, true);
  assert.equal(patch.milestone, null);
  // A passing patch is delivery-admissible but never authorizes spec construction.
  assert.equal(patch.ready, false);

  git("switch", "-q", "-c", "codex/v3.7-preview");
  const preview = run(
    ["--json", "--require-reviewable"],
    {
      prs: [{ ...pr, headRefName: "codex/v3.7-preview", headRefOid: head, milestone: null }],
      remote: head,
    },
    0,
    env,
  );
  assert.equal(preview.delivery.reviewable, true);

  git("switch", "-q", "rehearsal");
  const docs = run(
    ["--json", "--require-reviewable"],
    {
      prs: [{ ...pr, headRefOid: head, title: "docs: 纯文档", milestone: null }],
      remote: head,
    },
    0,
  );
  assert.equal(docs.delivery.reviewable, true);
});

test("--design projects the checker report including signed locations, without dumping the JSON", (t) => {
  const { write, run } = fixture(t);
  write(spec, release({ ...manifest, preview: { required: true } }));
  const design = {
    complete: true,
    missing: [],
    requirements: ["R3"],
    requirement_rows: [{ id: "R3", text: "原段回查", file: "docs/contracts/01.md", line: 4 }],
    ac: [
      {
        id: "AC-R3-01",
        requirement: "R3",
        scenario: "搜索",
        expected: "出现证据",
        exception: "失效",
        file: "docs/contracts/01.md",
        line: 6,
      },
    ],
    ui: [
      {
        id: "UI-R3-01",
        ac: ["AC-R3-01"],
        entry: "右栏",
        action: "展开",
        feedback: "显示原段",
        file: "docs/contracts/07.md",
        line: 8,
      },
    ],
    index: [
      {
        ui: "UI-R3-01",
        scenario: "证据组",
        locator: "S1、S3",
        file: "docs/reviews/v3.7-确认包.md",
        line: 12,
        commit: "a".repeat(40),
      },
    ],
  };
  const env = { FIXTURE_DESIGN: JSON.stringify(design) };
  assert.doesNotMatch(run(["--offline"], {}, 0, env), /原段回查/);
  const output = run(["--offline", "--design"], {}, 0, env);
  assert.match(
    output,
    /需求 R3 原段回查 docs\/contracts\/01.md:4.*验收 AC-R3-01 搜索.*预期 出现证据 异常 失效.*交互 UI-R3-01 右栏 → 展开 → 显示原段 docs\/contracts\/07.md:8.*样稿场景 证据组 S1、S3 a{40}:docs\/reviews\/v3.7-确认包.md:12/s,
  );
});
