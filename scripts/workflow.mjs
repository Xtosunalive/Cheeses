import { spawnSync } from "node:child_process";
import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  PREVIEW_BRANCH,
  REPO,
  attribute,
  fetchOpenMilestones,
  isPatchTitle,
  looksLikeWorkPackage,
  parseLinkedIssues,
  requiresAttribution,
} from "./reuse/attribution.mjs";
import { designNext, showDesign } from "./reuse/design-report.mjs";

const root = fileURLToPath(new URL("../", import.meta.url));
const repo = REPO;
const flags = process.argv.slice(2);
const offline = flags.includes("--offline");
const SHA = /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/;
const RELEASE = /^v(\d+)\.(\d+)\.md$/;
const state = {
  spec: null,
  version: null,
  head: null,
  baseline: { local: null, remote: null },
  stage: null,
  track: null,
  next: "核对 docs/releases 下唯一活跃规格的 reuse-check.stage。",
  blockers: [],
  ready: false,
  dirty: true,
  pr: null,
  ci: offline ? "offline" : "unknown",
  issue: null,
  valid: false,
  d_sources: null,
  // Added fields only. in_sync is true when HEAD equals local origin/main and the tree is clean.
  origin_main: null,
  in_sync: false,
  // GOV-001: sibling worktrees so a clean main can discover unreported local work.
  worktrees: [],
  // Milestone attribution of the linked PR, only observed for product construction on the slice.
  milestone: null,
};

// True on a main checkout that equals origin/main and is clean. There is no PR there, so CI comes
// from the push run on main.
let onMain = false;
let queryFailed = false;
let design;
let gateReport;
let observedPr;
let observedBranch;
let observedLinked;
let observedPreRecoverBlockers = [];

// Never forward diagnostics, paths, branch names or raw GitHub responses to the dashboard.
function run(command, argv, allowFailure = false) {
  const result = spawnSync(command, argv, {
    cwd: root,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "ignore"],
    env: {
      ...process.env,
      GIT_OPTIONAL_LOCKS: "0",
      GH_HOST: "github.com",
      GH_PROMPT_DISABLED: "1",
    },
    timeout: command === "gh" || argv[0] === "ls-remote" ? 10000 : 30000,
  });
  if (result.status === 0) return result.stdout.trim();
  if (allowFailure && result.status === 1 && JSON.parse(result.stdout)?.ok === false)
    return result.stdout.trim();
  return null;
}

function block(source, name) {
  const parts = source.split(`<!-- ${name}:start -->`);
  const end = `<!-- ${name}:end -->`;
  if (parts.length !== 2 || source.split(end).length !== 2 || !parts[1].includes(end)) return null;
  const match = parts[1]
    .split(end)[0]
    .trim()
    .match(/^\x60{3}json\s+([\s\S]+?)\s*\x60{3}$/);
  return match && JSON.parse(match[1]);
}

// Mirror check-reuse: only releases above the fork point's package.json major.minor are active,
// so patch releases on main never freeze the next minor's spec.
function activeSpecs() {
  const base = run("git", ["merge-base", "origin/main", "HEAD"]);
  const { version } = JSON.parse(run("git", ["show", `${base}:package.json`]));
  const [major, minor] = /^(\d+)\.(\d+)\.\d+$/.exec(version).slice(1).map(Number);
  const active = [];
  for (const name of readdirSync(`${root}docs/releases`)) {
    const match = RELEASE.exec(name);
    if (!match) continue;
    const [specMajor, specMinor] = match.slice(1).map(Number);
    if (specMajor < major || (specMajor === major && specMinor <= minor)) continue;
    active.push({ spec: `docs/releases/${name}`, version: `${specMajor}.${specMinor}` });
  }
  return active;
}

function safeText(value) {
  const privateText =
    /file:\/\/|(?:^|[^\w.])(?:[a-z]:)?[\\/]|gh[pousr]_|github_pat_|sk-|bearer\s|(?:key|token|password|secret)\s*[:=]/i;
  const hasControlCharacter = [...String(value)].some((character) => {
    const code = character.charCodeAt(0);
    return code <= 31 || code === 127;
  });
  return (
    typeof value === "string" && value.trim() && !hasControlCharacter && !privateText.test(value)
  );
}

const D_STATUSES = ["verified", "unverified", "uncommitted", "mismatch"];

// D paths are relative to the D root. Anything absolute, escaping or token-like is rejected.
function dPath(file) {
  const hasControlCharacter = [...String(file)].some((character) => {
    const code = character.charCodeAt(0);
    return code <= 31 || code === 127;
  });
  return (
    typeof file === "string" &&
    file.trim() !== "" &&
    !file.startsWith("/") &&
    !file.split("/").includes("..") &&
    !/[\\:]|gh[pousr]_|github_pat_|sk-/i.test(file) &&
    !hasControlCharacter
  );
}

function validDSources(d) {
  return (
    D_STATUSES.includes(d?.status) &&
    Number.isInteger(d.total) &&
    d.total >= 0 &&
    Array.isArray(d.uncommitted) &&
    d.uncommitted.every(dPath) &&
    Array.isArray(d.mismatch) &&
    d.mismatch.every(dPath)
  );
}

function recover() {
  const patchRoute = isPatchTitle(observedPr?.title);
  const workPackagePatch =
    patchRoute && looksLikeWorkPackage(observedLinked?.resolved ? observedLinked.issue : null);
  if (patchRoute) {
    if (workPackagePatch) {
      const active = activeSpecs();
      if (active.length === 1) {
        state.spec = active[0].spec;
        state.version = active[0].version;
      }
    }
    const gate = ["scripts/check-reuse.mjs", "--patch", "--base", "origin/main", "--json"];
    let report;
    try {
      report = JSON.parse(run(process.execPath, gate, true));
    } catch {
      report = null;
    }
    gateReport = report;
    if (report?.ok === true) {
      state.valid = true;
      state.next = "普通补丁通过 patch 路线校验，可继续进行 PR、CI 和复核检查。";
    } else {
      state.blockers.push("check-reuse 补丁路线校验失败，请用 --patch 和 origin/main 复查。");
    }
    return;
  }
  const active = activeSpecs();
  if (active.length !== 1) {
    state.blockers.push(
      active.length ? "多个活跃规格冲突，请确认唯一 stage。" : "未找到活跃规格。",
    );
    return;
  }
  const [{ spec, version }] = active;
  const source = readFileSync(root + spec, "utf8");
  const manifest = block(source, "reuse-check");
  state.spec = spec;
  state.version = version;
  const derivation = block(source, "derivation-check");
  if (derivation?.schema_version === 2 && ["A", "B"].includes(derivation.track)) {
    state.track = derivation.track;
  }
  if (["preflight", "ready"].includes(manifest?.stage)) state.stage = manifest.stage;
  if (
    manifest?.schema_version !== 2 ||
    !state.stage ||
    !state.track ||
    !safeText(manifest.next) ||
    !Array.isArray(manifest.blockers) ||
    !manifest.blockers.every(safeText)
  ) {
    state.blockers.push("请核对 v2 规格的阶段、轨道、阻塞和下一步，并移除敏感内容。");
    return;
  }
  state.next = "先修复规格校验错误，再运行 node scripts/workflow.mjs 复查。";
  state.blockers = [...manifest.blockers];
  // The checker inherits D_ROOT and reports D verification separately from structure.
  const gate = ["scripts/check-reuse.mjs", "--spec", spec, "--base", "origin/main", "--json"];
  let report;
  try {
    report = JSON.parse(run(process.execPath, gate, true));
  } catch {
    report = null;
  }
  // The checker report tells recovery whether this change is product construction at all.
  gateReport = report;
  if (report?.ok === true) state.next = manifest.next;
  if (manifest.preview?.required === true) {
    design = report?.design;
    const next = designNext(report, version);
    if (next) {
      state.next = next;
      state.blockers.unshift(state.next);
      if (Array.isArray(design?.missing)) state.blockers.push(...design.missing.filter(safeText));
    }
  }
  if (report?.ok !== true) {
    state.blockers.push("check-reuse 校验失败，请用当前规格和 origin/main 复查。");
  } else {
    state.valid = true;
    // d_sources is forwarded from the checker as is, once its shape and paths check out.
    const d = report.d_sources;
    if (!validDSources(d)) {
      state.blockers.push("check-reuse 未给出有效的 D 来源状态，请复查。");
    } else {
      state.d_sources = {
        status: d.status,
        total: d.total,
        uncommitted: d.uncommitted,
        mismatch: d.mismatch,
      };
      if (d.status === "unverified")
        state.blockers.push(`D 来源 ${d.total} 条未核验，请设置 D_ROOT 指向 D 根目录后复查。`);
      else if (d.status !== "verified")
        state.blockers.push(
          `D 来源 ${d.uncommitted.length + d.mismatch.length} 条与 D 的 origin/main 不一致或未提交，须先提交并推送到 D 的 main`,
        );
      // A failed ready gate whose only cause is the spec's own blockers adds nothing new.
      else if (state.stage === "ready" && report.ready !== true && !manifest.blockers.length)
        state.blockers.push("check-reuse 开工条件未通过，请用 --ready 复查。");
    }
  }
  if (state.stage === "preflight")
    state.blockers.push("preflight 演练停在 W1 前，W1/F1 尚未授权。");
}

function observeBaseline() {
  const listing = run("git", ["ls-remote", "origin", "refs/heads/main"]) ?? "";
  const remote = /^([a-f0-9]{40}|[a-f0-9]{64})\trefs\/heads\/main$/.exec(listing)?.[1];
  if (!remote) {
    queryFailed = true;
    return;
  }
  state.baseline.remote = remote;
  if (remote !== state.baseline.local) state.blockers.push("本地基线落后，请 fetch。");
}

// GOV-001: list sibling worktrees so a clean main checkout cannot hide unreported local work.
// Paths are reported relative to the current root; absolute paths never reach stdout.
function observeWorktrees() {
  const listing = run("git", ["worktree", "list", "--porcelain"]);
  if (!listing) return;
  const entries = [];
  let current = null;
  for (const line of listing.split("\n")) {
    if (line.startsWith("worktree ")) {
      if (current) entries.push(current);
      current = { path: line.slice("worktree ".length), branch: null, head: null };
    } else if (current && line.startsWith("HEAD ")) {
      current.head = line.slice("HEAD ".length);
    } else if (current && line.startsWith("branch refs/heads/")) {
      current.branch = line.slice("branch refs/heads/".length);
    }
  }
  if (current) entries.push(current);
  for (const entry of entries) {
    if (path.resolve(entry.path) === path.resolve(root)) continue;
    const relative = path.relative(root, entry.path);
    const dirty = run("git", ["-C", entry.path, "status", "--porcelain"]) !== "";
    const aheadOutput = run("git", ["-C", entry.path, "rev-list", "--count", "origin/main..HEAD"]);
    const aheadCount = Number.parseInt(aheadOutput ?? "0", 10) || 0;
    let pr = null;
    if (!offline && entry.branch) {
      try {
        const prs = gh(
          ["pr", "list", "--state", "open", "--head", entry.branch],
          "url,headRefName,headRefOid",
        );
        const match = prs.find(
          (item) =>
            item.headRefName === entry.branch &&
            /^https:\/\/github\.com\/Xtosunalive\/Cheeses\/pull\/[1-9]\d*$/i.test(item.url ?? "") &&
            SHA.test(item.headRefOid ?? ""),
        );
        if (match) pr = { url: match.url, headRefOid: match.headRefOid };
      } catch {
        pr = null;
      }
    }
    state.worktrees.push({
      path: relative,
      branch: entry.branch,
      head: entry.head,
      dirty,
      aheadCount,
      pr,
    });
  }
}

// Only a passing --ready gate on a clean HEAD that matches the PR head with green CI may authorize W1.
function decideReady() {
  if (state.stage !== "ready" || !state.valid) return;
  if (state.dirty) state.blockers.push("工作树有未提交改动，请提交并推送后复查。");
  if (onMain) {
    if (state.ci !== "success") state.blockers.push("main 当前提交的 push CI 须全部通过。");
  } else if (state.ci !== "success" || state.pr?.headRefOid !== state.head) {
    state.blockers.push("PR 头须与 HEAD 一致且 CI 全部通过。");
  }
  state.ready = state.blockers.length === 0;
}

// GOV-002/005: separate delivery admission from W1 authorization. --require-reviewable checks
// that a clean, same-head, green PR exists for formal review. --require-handoff additionally
// requires a non-draft PR with a linked review record. Exit 0 = allowed, 1 = missing item, 2 =
// query failure or untrusted evidence.
function decideReviewAdmission() {
  const requireReviewable = flags.includes("--require-reviewable");
  const requireHandoff = flags.includes("--require-handoff");
  if (!requireReviewable && !requireHandoff) return;
  state.delivery = { reviewable: false, handoff: false, blockers: [], exitCode: 1 };
  const deliveryBlockers = state.delivery.blockers;
  if (queryFailed) {
    deliveryBlockers.push("GitHub 或基线查询失败，交付判定未知。");
    state.delivery.exitCode = 2;
    return;
  }
  if (state.ci === "unknown" || state.ci === "offline") {
    deliveryBlockers.push("无法核实 CI 状态，交付判定未知。");
    state.delivery.exitCode = 2;
    return;
  }
  if (state.dirty) deliveryBlockers.push("工作树有未提交改动。");
  if (!state.pr) deliveryBlockers.push("当前提交没有开放 PR。");
  if (state.ci !== "success") deliveryBlockers.push(`CI 状态为 ${state.ci}。`);
  if (state.pr && state.pr.headRefOid !== state.head)
    deliveryBlockers.push("PR 头与当前 HEAD 不一致。");
  if (!state.valid) deliveryBlockers.push("规格校验未通过。");
  const routeBlockers = state.blockers.filter(
    (blocker) =>
      blocker !== "preflight 演练停在 W1 前，W1/F1 尚未授权。" && !blocker.startsWith("D 来源 "),
  );
  if (routeBlockers.length) deliveryBlockers.push("存在未清零的范围或门禁阻塞。");
  state.delivery.reviewable = deliveryBlockers.length === 0;
  if (state.delivery.reviewable) state.delivery.exitCode = 0;
  if (requireHandoff) {
    const reviewableCount = deliveryBlockers.length;
    if (state.pr?.isDraft) deliveryBlockers.push("PR 仍为 Draft。");
    if (!state.reviewEvidence?.comment) deliveryBlockers.push("缺少独立复核记录。");
    else if (!state.reviewEvidence.valid)
      deliveryBlockers.push("独立复核记录未绑定当前 PR、完整 head/base、时序或必改清零。");
    state.delivery.handoff =
      state.delivery.reviewable && deliveryBlockers.length === reviewableCount;
    if (state.delivery.handoff) state.delivery.exitCode = 0;
    else state.delivery.exitCode = 1;
  }
}

function gh(argv, fields) {
  const output = run("gh", [...argv, "--repo", repo, "--json", fields]);
  if (!output) {
    queryFailed = true;
    return null;
  }
  try {
    return JSON.parse(output);
  } catch {
    queryFailed = true;
    throw new Error("invalid GitHub response");
  }
}

// Formal review evidence is structured so a bare same-repo page link cannot stand in for a
// comment. The machine checks the current PR, exact head/base and a zero-required-changes verdict;
// the human still verifies reviewer identity and comment provenance before merge.
function parseReviewEvidence(body, pr) {
  const comment =
    /外部独立复核链接(?:（[^）]+）)?[:：]\s*(https:\/\/github\.com\/Xtosunalive\/Cheeses\/(?:issues|pull)\/[1-9]\d+#(?:issuecomment-|pullrequestreview-|discussion_r)\d+)/i.exec(
      body ?? "",
    )?.[1] ?? null;
  const targetPr = /复核 PR(?:（[^）]+）)?[:：]\s*#?([1-9]\d*)/i.exec(body ?? "")?.[1] ?? null;
  const head =
    /复核 head(?:（[^）]+）)?[:：]\s*(?<![a-f0-9])([a-f0-9]{64}|[a-f0-9]{40})(?![a-f0-9])/i.exec(
      body ?? "",
    )?.[1] ?? null;
  const base =
    /复核 base(?:（[^）]+）)?[:：]\s*(?<![a-f0-9])([a-f0-9]{64}|[a-f0-9]{40})(?![a-f0-9])/i.exec(
      body ?? "",
    )?.[1] ?? null;
  const timeline =
    /复核时序(?:（[^）]+）)?[:：]\s*(?:复核)?晚于 PR 创建/i.exec(body ?? "")?.[0] ?? null;
  const requiredChanges = /必改清零(?:（[^）]+）)?[:：]\s*0(?![1-9])/i.test(body ?? "");
  const prNumber = /\/pull\/([1-9]\d*)$/i.exec(pr.url ?? "")?.[1] ?? null;
  const valid = Boolean(
    comment &&
      prNumber &&
      targetPr === prNumber &&
      pr.headRefOid &&
      pr.baseRefOid &&
      head?.toLowerCase() === pr.headRefOid?.toLowerCase() &&
      base?.toLowerCase() === pr.baseRefOid?.toLowerCase() &&
      timeline &&
      requiredChanges,
  );
  return { comment, head, base, timeline, requiredChanges, valid };
}

// Same parsing as check-reuse: verified closing references plus the template's plain #N field,
// allowing trailing notes, blocking filled-but-malformed fields and passing the empty placeholder.
// Returns how the link resolved so milestone attribution can tell "no link" from "unresolvable".
function linkedIssue(pr) {
  const { numbers, malformed } = parseLinkedIssues(pr);
  if (malformed) {
    state.blockers.push(
      "关联 Issue 填写格式有误，请按模板只填一个 #编号（可带注记，如 #168 （W1））。",
    );
    return { linked: true, resolved: false, issue: null };
  }
  if (numbers.length === 0) return { linked: false, resolved: false, issue: null };
  if (numbers.length > 1) {
    state.blockers.push("PR 关联多张单，请核对接续目标。");
    return { linked: true, resolved: false, issue: null };
  }
  const [number] = numbers;
  const issue = gh(["issue", "view", number], "url,state,title,labels,milestone");
  if (!issue) queryFailed = true;
  const url = `https://github.com/${repo}/issues/${number}`;
  if (
    issue?.url?.toLowerCase() !== url.toLowerCase() ||
    !["OPEN", "CLOSED"].includes(issue.state)
  ) {
    state.blockers.push("无法核实 PR 关联单。");
    return { linked: true, resolved: false, issue: null };
  }
  state.issue = { url };
  if (issue.state === "CLOSED") state.blockers.push("PR 关联单已关闭，请核对接续目标。");
  return { linked: true, resolved: true, issue };
}

// The same milestone rule CI quality enforces, fed from local GitHub reads. Two triggers behind one
// rule: product construction on the active slice, or a link to the registered work package (label
// or full header, whatever its version, fix and docs included), so titles and routes cannot bypass
// it. A PR without a linked issue cannot bypass it either. Preview sketches stay exempt.
function observeMilestone(pr, branch, linked) {
  const linksWorkPackage =
    linked.resolved && !PREVIEW_BRANCH.test(branch) && looksLikeWorkPackage(linked.issue);
  if (!state.version) {
    // Zero or several active slices can never name the version's milestone: an identified work
    // package must fail closed here instead of passing silently.
    if (linksWorkPackage)
      state.blockers.push(
        "无法解析唯一活跃版本规格，已识别的工作包无法核对里程碑归属，请先唯一登记或冻结规格。",
      );
    return;
  }
  if (
    !(
      linksWorkPackage ||
      requiresAttribution({
        productCode: gateReport?.product_code === true,
        prTitle: pr.title,
        branch,
      })
    )
  )
    return;
  const verdict = attribute({
    version: state.version,
    open: fetchOpenMilestones(),
    prMilestone: pr.milestone,
    // Multi-issue and unresolvable links are already blocked above; a missing link is not.
    workPackage:
      linked.linked && !linked.resolved
        ? null
        : {
            linked: linked.linked,
            issue: linked.resolved ? linked.issue : undefined,
            skipState: true,
          },
  });
  state.blockers.push(...verdict.errors);
  state.milestone = {
    expected: verdict.expected,
    // A closed linked issue is blocked above; it must not read as attributed anyway.
    status:
      verdict.status === "ok" && linked.resolved && linked.issue?.state !== "OPEN"
        ? "closed"
        : verdict.status,
    number: verdict.number,
  };
}

// Read the rollup and headRefOid together so a later push cannot mix two PR snapshots.
// Go zero timestamps and absent fields cannot identify rerun order. Prefer valid start times;
// when any run lacks one or ordering remains ambiguous, keep the protective outcome instead of
// trusting rollup order.
function validRunTime(value) {
  const time = Date.parse(value ?? "");
  return Number.isFinite(time) && time > 0 ? time : null;
}

function newestRun(runs) {
  const starts = runs.map((job) => validRunTime(job.startedAt));
  if (starts.some((time) => time !== null)) {
    // A run without a usable start time could be older or newer than the timed
    // runs, so completion times cannot rescue the ordering either.
    if (!starts.every((time) => time !== null)) return null;
    const latestStart = Math.max(...starts);
    const candidates = runs.filter((job, index) => starts[index] === latestStart);
    return candidates.length === 1 ? candidates[0] : null;
  }
  const ends = runs.map((job) => validRunTime(job.completedAt));
  const validEnds = ends.filter((time) => time !== null);
  if (validEnds.length !== runs.length) return null;
  const latestEnd = Math.max(...validEnds);
  const candidates = runs.filter((job, index) => ends[index] === latestEnd);
  return candidates.length === 1 ? candidates[0] : null;
}

function ciStatus(pr) {
  if (pr.headRefOid !== state.head) return "stale";
  if (state.dirty) return "dirty";
  const jobs = (pr.statusCheckRollup ?? []).filter(
    (job) => job.workflowName === "CI" || job.workflowName === "Quality",
  );
  if (!jobs.length) return "unknown";
  if (jobs.some((job) => job.headSha && job.headSha !== state.head)) return "stale";
  const failed = (job) =>
    ["FAILURE", "TIMED_OUT", "CANCELLED", "ACTION_REQUIRED"].includes(job.conclusion);
  const incomplete = (job) => job.status !== "COMPLETED" || !job.conclusion;
  const skippable = new Set(["e2e", "windows-gate"]);
  const jobOk = (job) =>
    job.conclusion === "SUCCESS" || (skippable.has(job.name) && job.conclusion === "SKIPPED");
  const runsByName = new Map();
  for (const job of jobs) {
    const runs = runsByName.get(job.name) ?? [];
    runs.push(job);
    runsByName.set(job.name, runs);
  }
  const groupResults = [];
  for (const runs of runsByName.values()) {
    // A live rerun blocks delivery regardless of which rollup entry is newest.
    if (runs.some(incomplete)) {
      groupResults.push("pending");
      continue;
    }
    const latest = newestRun(runs);
    if (!latest) {
      if (runs.some(failed)) groupResults.push("failure");
      else if (!runs.every(jobOk)) groupResults.push("partial");
      else groupResults.push("success");
      continue;
    }
    if (failed(latest)) groupResults.push("failure");
    else if (!jobOk(latest)) groupResults.push("partial");
    else groupResults.push("success");
  }
  const required = ["changes", "quality", "unit-build", "e2e", "windows-gate"];
  for (const status of ["failure", "pending", "partial"]) {
    if (groupResults.includes(status)) return status;
  }
  return required.every((name) => runsByName.has(name)) ? "success" : "partial";
}

function workflowPushStatus(workflow) {
  const runs = gh(
    [
      "run",
      "list",
      "--workflow",
      workflow,
      "--branch",
      "main",
      "--event",
      "push",
      "--commit",
      state.head,
      "--limit",
      "1",
    ],
    "headSha,status,conclusion",
  );
  const [latest] = runs;
  if (!latest) return "unknown";
  if (latest.headSha !== state.head) return "stale";
  if (latest.status !== "completed") return "pending";
  return latest.conclusion === "success" ? "success" : "failure";
}

// The latest push runs of CI and Quality for HEAD on main, combined fail-closed.
function mainCiStatus() {
  const statuses = ["CI", "Quality"].map(workflowPushStatus);
  for (const rank of ["failure", "stale", "pending", "unknown"]) {
    if (statuses.includes(rank)) return rank;
  }
  return "success";
}

function observeGitHub({ deferMilestone = false } = {}) {
  const branch = run("git", ["branch", "--show-current"]);
  const origin = run("git", ["remote", "get-url", "origin"]);
  if (
    !branch ||
    !/^(?:https:\/\/github\.com\/|(?:ssh:\/\/)?git@github\.com[:/])Xtosunalive\/Cheeses(?:\.git)?$/i.test(
      origin,
    )
  )
    return;
  if (onMain) {
    state.ci = mainCiStatus();
    return;
  }
  const prs = gh(
    ["pr", "list", "--state", "open", "--head", branch],
    "url,headRefName,headRefOid,baseRefOid,isCrossRepository,isDraft,statusCheckRollup,closingIssuesReferences,body,title,milestone",
  );
  if (prs?.some((pr) => typeof pr.isDraft !== "boolean")) queryFailed = true;
  const matches = prs.filter(
    (pr) =>
      pr.headRefName === branch &&
      pr.isCrossRepository === false &&
      typeof pr.isDraft === "boolean" &&
      SHA.test(pr.baseRefOid ?? "") &&
      /^https:\/\/github\.com\/Xtosunalive\/Cheeses\/pull\/[1-9]\d*$/i.test(pr.url) &&
      SHA.test(pr.headRefOid),
  );
  if (matches.length !== 1) {
    if (!matches.length) state.ci = "no-pr";
    else state.blockers.push("当前分支有多个开放 PR，请核对接续目标。");
    return;
  }
  const [pr] = matches;
  observedPr = pr;
  observedBranch = branch;
  observedLinked = linkedIssue(pr);
  state.pr = {
    url: pr.url,
    headRefOid: pr.headRefOid,
    baseRefOid: pr.baseRefOid,
    isDraft: pr.isDraft,
  };
  state.ci = ciStatus(pr);
  state.reviewEvidence = parseReviewEvidence(pr.body, pr);
  if (!deferMilestone) observeMilestone(pr, branch, observedLinked);
}

state.head = run("git", ["rev-parse", "--verify", "HEAD"]);
state.baseline.local = run("git", ["rev-parse", "--verify", "origin/main^{commit}"]);
const status = run("git", ["status", "--porcelain", "--untracked-files=normal"]);
if (!state.head || status === null || !state.baseline.local) queryFailed = true;
state.dirty = status !== "";
state.origin_main = state.baseline.local;
state.in_sync = Boolean(state.head && state.head === state.origin_main && status === "");
onMain = state.in_sync && run("git", ["branch", "--show-current"]) === "main";
if (!state.head || status === null) {
  state.blockers.push("无法核实 Git 提交和工作树状态。");
}
if (!offline) {
  try {
    observeGitHub({ deferMilestone: true });
  } catch {
    state.blockers.push("GitHub 查询失败，仅供本地接续。");
  }
  observedPreRecoverBlockers = [...state.blockers];
}
if (state.head && status !== null && state.baseline.local) {
  try {
    recover();
  } catch {
    state.blockers.push("无法读取版本规格或基线版本，请检查 JSON 区块及 package.json。");
  }
} else if (state.head && status !== null) {
  state.blockers.push("本地缺少可读的 origin/main，无法核对基线。");
}
for (const blocker of observedPreRecoverBlockers) {
  if (!state.blockers.includes(blocker)) state.blockers.push(blocker);
}
if (!offline) observeBaseline();
if (observedPr && observedLinked) observeMilestone(observedPr, observedBranch, observedLinked);
observeWorktrees();
decideReady();
decideReviewAdmission();

if (flags.includes("--json")) {
  console.log(JSON.stringify(state));
} else {
  console.log(state.spec ?? "无唯一活跃规格", state.stage ?? "", state.track ?? "");
  console.log("HEAD", state.head, state.dirty ? "工作树有变动" : "工作树干净");
  console.log("origin/main", state.baseline.local ?? "—", "远端", state.baseline.remote ?? "—");
  console.log("与 origin/main 一致且干净", state.in_sync ? "是" : "否");
  console.log("PR", state.pr?.url ?? "—", state.pr?.headRefOid ?? "", "CI", state.ci);
  console.log("Issue", state.issue?.url ?? "—");
  console.log(
    "里程碑",
    state.milestone
      ? `${state.milestone.status} ${state.milestone.expected} #${state.milestone.number ?? "—"}`
      : "—",
  );
  console.log(state.valid ? "规格校验通过" : "规格校验失败", state.ready ? "可以开工" : "禁止开工");
  if (state.d_sources)
    console.log(
      "D 来源",
      state.d_sources.status,
      `共 ${state.d_sources.total} 条`,
      `未提交 ${state.d_sources.uncommitted.length}`,
      `不一致 ${state.d_sources.mismatch.length}`,
    );
  if (design && flags.includes("--design")) showDesign(design);
  else if (design) console.log("查看设计明细 node scripts/workflow.mjs --design");
  for (const reason of state.blockers) console.log("-", reason);
  console.log("下一步", state.next);
}
if (!state.valid || (flags.includes("--require-ready") && !state.ready)) process.exitCode = 1;
if (state.delivery)
  process.exitCode = Math.max(Number(process.exitCode ?? 0), state.delivery.exitCode);
