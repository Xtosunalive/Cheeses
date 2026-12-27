import { spawnSync } from "node:child_process";

// GitHub Milestone attribution (流程治理): product construction on the active slice must carry the
// open milestone of its version and link the registered work package issue. The same rule is
// enforced by CI quality (check-reuse) and local recovery (workflow.mjs); only GitHub metadata is
// read, never written, and untrusted text stays inside JSON, never inside a shell string.
export const REPO = "Xtosunalive/Cheeses";
export const WORK_PACKAGE_LABEL = "工作包";
// A registered version work package carries the full header 「[v3.7][M42][W1] …」; a plain issue
// that only starts with [vX.Y] is not one, so version prefixes alone never trigger the gate.
export const WORK_PACKAGE_HEADER = /^\s*\[v\d+\.\d+\]\[M\d+\]\[W\d+\]/;
// Must stay identical to PATCH_TITLE in .github/workflows/quality.yml; check-reuse.test.mjs compares them.
export const PATCH_TITLE =
  /^((fix(\([^)]+\))?|chore\(deps\)|build\(deps\)): |chore\(main\): release )/;
export const PREVIEW_BRANCH = /^codex\/v(\d+\.\d+)-preview$/;
const ISSUE_URL = new RegExp(`^https://github\\.com/${REPO}/issues/([1-9]\\d*)$`, "i");
const ISSUE_FIELD =
  /^\s*[-*]?\s*关联[ \t]*(?:Issue|单号)(?:（[^）\n]*）)?[ \t]*[:：][ \t]*(.*)$/gim;
const PLACEHOLDER = /^#?n$/i;

// The template links issues with a plain #N line; closing keywords are forbidden by board rules.
// A trailing note (「关联 Issue：#168 （W1）」) is allowed, a filled but malformed field blocks,
// and the untouched #N placeholder stays an unlinked governance pass.
export function parseLinkedIssues({ body, closingIssuesReferences } = {}) {
  const numbers = new Set();
  let malformed = false;
  for (const issue of closingIssuesReferences ?? []) {
    const id = ISSUE_URL.exec(issue?.url ?? "")?.[1];
    if (id) numbers.add(id);
  }
  for (const match of String(body ?? "").matchAll(ISSUE_FIELD)) {
    const content = (match[1] ?? "").trim();
    if (!content || PLACEHOLDER.test(content)) continue;
    // The number must end at a boundary: 「#168garbage」 is a filled but malformed field, while a
    // trailing note (「#168 （W1）」) is fine. Content on the next line never belongs to the field.
    const head = /^#([1-9]\d*)(?![\w-])/.exec(content);
    if (!head || /#\d/.test(content.slice(head[0].length))) {
      malformed = true;
      continue;
    }
    numbers.add(head[1]);
  }
  return { numbers: [...numbers], malformed };
}

// The attribution trigger for a linked issue: the work package label or the full header, whatever
// its version, so a mis-versioned work package is verified instead of bypassing the gate.
export function looksLikeWorkPackage(issue) {
  if (!issue || typeof issue !== "object") return false;
  const named = (Array.isArray(issue.labels) ? issue.labels : []).map((label) =>
    typeof label === "string" ? label : label?.name,
  );
  return named.includes(WORK_PACKAGE_LABEL) || WORK_PACKAGE_HEADER.test(String(issue.title ?? ""));
}

export function isPatchTitle(title) {
  return typeof title === "string" && PATCH_TITLE.test(title);
}

// The active slice vX.Y is attributed by its plain version (3.7), never a demanded v3.7.0.
export function expectedVersion(version) {
  const match = /^(\d+)\.(\d+)$/.exec(String(version ?? ""));
  return match ? `${match[1]}.${match[2]}` : null;
}

// Milestone titles are recognized by the full version token at the start, optional v, followed by
// whitespace or the end (「3.7 证据复用最小闭环」). The token is compared in full, so 3.7.1, 3.70
// or 3.6.1 never stand in for 3.7.
const MILESTONE_VERSION = /^\s*[vV]?(\d+\.\d+(?:\.\d+)*)(?=\s|$)/;

export function milestoneTitleVersion(title) {
  return MILESTONE_VERSION.exec(String(title ?? ""))?.[1] ?? null;
}

export function titleVersion(title) {
  const match = /^\s*\[v(\d+)\.(\d+)\]/.exec(String(title ?? ""));
  return match ? `${match[1]}.${match[2]}` : null;
}

// Patch fixes, preview sketches, release-please bumps and main pushes stay out of the milestone
// gate; product construction on a registered slice is exactly what must be attributed.
export function requiresAttribution({ productCode, prTitle, branch }) {
  return (
    productCode === true && !isPatchTitle(prTitle) && !PREVIEW_BRANCH.test(String(branch ?? ""))
  );
}

// One open milestone must carry the expected version at the start of its title. Repo metadata is
// compared as parsed JSON values only, so hostile titles can never reach a command line.
export function resolveOpenMilestone(open, expected) {
  if (!Array.isArray(open))
    return {
      status: "unavailable",
      number: null,
      errors: [`GitHub 开放里程碑查询失败，无法核对 ${expected}，请复查后重试。`],
    };
  const matches = open.filter(
    (item) =>
      item && Number.isInteger(item.number) && milestoneTitleVersion(item.title) === expected,
  );
  if (matches.length === 1) return { status: "ok", number: matches[0].number, errors: [] };
  if (!matches.length)
    return {
      status: "missing",
      number: null,
      errors: [`缺少题名以 ${expected} 开头的开放里程碑，请核对里程碑是否开放、题名版本是否正确。`],
    };
  return {
    status: "ambiguous",
    number: null,
    errors: [
      `题名以 ${expected} 开头的开放里程碑命中 ${matches.length} 个，归属歧义，请只保留一个。`,
    ],
  };
}

export function evaluatePrMilestone(prMilestone, expected, number) {
  if (!prMilestone || typeof prMilestone !== "object")
    return {
      status: "pr-missing",
      errors: [`PR 未设置里程碑，请归属到题名以 ${expected} 开头的开放里程碑（#${number}）。`],
    };
  if (Number(prMilestone.number) === number) return { status: "ok", errors: [] };
  const title =
    typeof prMilestone.title === "string" && prMilestone.title.trim()
      ? prMilestone.title.trim()
      : "未知";
  if (milestoneTitleVersion(title) === expected)
    return {
      status: "pr-closed",
      errors: [`PR 里程碑「${title}」已关闭，请改归 ${expected} 的开放里程碑（#${number}）。`],
    };
  return {
    status: "pr-wrong",
    errors: [`PR 里程碑「${title}」不是本版 ${expected}，请改归开放里程碑（#${number}）。`],
  };
}

// skipState lets workflow.mjs keep its own closed/unresolvable blockers without doubling them.
export function evaluateWorkPackage({
  linked,
  issue,
  skipState = false,
  version,
  expected,
  number,
}) {
  if (!linked)
    return {
      status: "unlinked",
      errors: [
        `产品施工 PR 未关联版本工作包 Issue，关联单不能绕过归属核对，请按模板登记并关联 ${expected} 的工作包单。`,
      ],
    };
  if (!issue || typeof issue !== "object")
    return {
      status: "unavailable",
      errors: ["无法核实版本工作包 Issue，请复查关联单与只读查询。"],
    };
  const failures = [];
  if (!skipState && issue.state !== "OPEN")
    failures.push(["closed", "版本工作包 Issue 已关闭，请核对接续目标。"]);
  if (!WORK_PACKAGE_HEADER.test(String(issue.title ?? "")) || titleVersion(issue.title) !== version)
    failures.push([
      "title",
      `版本工作包标题须为完整 [v${version}][M数字][W数字] 题头且版本一致，请登记后重试。`,
    ]);
  const named = (Array.isArray(issue.labels) ? issue.labels : []).map((label) =>
    typeof label === "string" ? label : label?.name,
  );
  if (!named.includes(WORK_PACKAGE_LABEL))
    failures.push(["label", `版本工作包缺少「${WORK_PACKAGE_LABEL}」标签，请登记后重试。`]);
  if (Number(issue.milestone?.number) !== number)
    failures.push([
      "milestone",
      `版本工作包未归属 ${expected} 的开放里程碑（#${number}），请改归属。`,
    ]);
  return failures.length
    ? { status: failures[0][0], errors: failures.map(([, text]) => text) }
    : { status: "ok", errors: [] };
}

// The one rule both surfaces enforce: resolve the open version milestone, then require the PR and
// the linked work package to sit on it. checkPr=false verifies a standalone work package only.
export function attribute({ version, open, prMilestone, workPackage, checkPr = true }) {
  const expected = expectedVersion(version);
  if (!expected) return { expected: null, status: "unavailable", number: null, errors: [] };
  const resolved = resolveOpenMilestone(open, expected);
  const errors = [...resolved.errors];
  let status = resolved.status;
  if (resolved.status === "ok") {
    if (checkPr) {
      const pr = evaluatePrMilestone(prMilestone, expected, resolved.number);
      if (pr.status !== "ok") status = pr.status;
      errors.push(...pr.errors);
    }
    if (workPackage) {
      const wp = evaluateWorkPackage({
        ...workPackage,
        version,
        expected,
        number: resolved.number,
      });
      if (wp.status !== "ok" && status === "ok") status = wp.status;
      errors.push(...wp.errors);
    }
  }
  return { expected, status, number: resolved.number ?? null, errors };
}

// Read-only GitHub metadata. Failures return null so every caller fails closed.
function gh(argv) {
  const result = spawnSync("gh", argv, {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "ignore"],
    env: { ...process.env, GH_HOST: "github.com", GH_PROMPT_DISABLED: "1" },
    timeout: 10000,
  });
  if (result.status !== 0) return null;
  try {
    return JSON.parse(result.stdout);
  } catch {
    return null;
  }
}

// gh issue view also answers pull requests (「…/pull/169」), so the response is only a verifiable
// issue of this repo when the URL names /issues/<number> and the state is readable.
export function issueReadable(issue, number) {
  if (!issue || typeof issue !== "object") return false;
  const url = `https://github.com/${REPO}/issues/${number}`.toLowerCase();
  return (
    typeof issue.url === "string" &&
    issue.url.toLowerCase() === url &&
    ["OPEN", "CLOSED"].includes(issue.state)
  );
}

export function fetchIssue(number) {
  const issue = gh([
    "issue",
    "view",
    String(number),
    "--repo",
    REPO,
    "--json",
    "url,state,title,labels,milestone",
  ]);
  return issueReadable(issue, number) ? issue : null;
}

export function fetchOpenMilestones() {
  const list = [];
  for (let page = 1; page <= 5; page++) {
    const batch = gh(["api", `repos/${REPO}/milestones?state=open&per_page=100&page=${page}`]);
    if (!Array.isArray(batch)) return null;
    list.push(...batch);
    if (batch.length < 100) return list;
  }
  // More open milestones than any sane repository: refuse to truncate silently.
  return null;
}
