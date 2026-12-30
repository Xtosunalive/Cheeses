import path from "node:path";
import { REPO } from "./attribution.mjs";

const LIMIT = 1000;

function siblings(listing, root) {
  const entries = [];
  let current;
  for (const field of listing.split("\0")) {
    if (field.startsWith("worktree ")) {
      const directory = field.slice("worktree ".length);
      current = { path: path.relative(root, directory), branch: null, head: null };
      if (current.path && !path.isAbsolute(current.path)) entries.push(current);
    } else if (current && field.startsWith("HEAD ")) {
      current.head = field.slice("HEAD ".length);
    } else if (current && field.startsWith("branch refs/heads/")) {
      current.branch = field.slice("branch refs/heads/".length);
    }
  }
  return entries;
}

// This inventory is advisory. A failed or truncated batch cannot establish the
// absence of a PR and must never replace the current branch's exact query.
function openPullRequests(run, sha) {
  const byBranch = new Map();
  const output = run("gh", [
    "pr",
    "list",
    "--state",
    "open",
    "--limit",
    String(LIMIT),
    "--repo",
    REPO,
    "--json",
    "url,headRefName,headRefOid,isCrossRepository",
  ]);
  let prs;
  try {
    prs = JSON.parse(output);
  } catch {
    return null;
  }
  if (!Array.isArray(prs) || prs.length >= LIMIT) return null;
  for (const pr of prs) {
    if (pr?.isCrossRepository === true) continue;
    if (
      pr?.isCrossRepository !== false ||
      !pr.headRefName ||
      !/^https:\/\/github\.com\/Xtosunalive\/Cheeses\/pull\/[1-9]\d*$/i.test(pr.url) ||
      !sha.test(pr.headRefOid)
    )
      return null;
    const { headRefName, url, headRefOid } = pr;
    byBranch.set(headRefName, byBranch.has(headRefName) ? null : { url, headRefOid });
  }
  return byBranch;
}

export function observeWorktrees({ run, root, offline, sha, originMain }) {
  const listing = run("git", ["worktree", "list", "--porcelain", "-z"]);
  if (!listing) return { worktrees: [], worktree_pr_status: "unknown" };
  const entries = siblings(listing, root);
  const lookup = !offline && entries.some((entry) => entry.branch);
  const prs = lookup ? openPullRequests(run, sha) : new Map();
  const counts = new Map([[originMain, 0]]);
  const worktrees = entries.map((entry) => {
    const dirty = run("git", ["-C", entry.path, "status", "--porcelain"]) !== "";
    if (!counts.has(entry.head) && sha.test(entry.head)) {
      const count = run("git", ["rev-list", "--count", `origin/main..${entry.head}`]);
      counts.set(entry.head, Number.parseInt(count ?? "0", 10) || 0);
    }
    return {
      ...entry,
      dirty,
      aheadCount: counts.get(entry.head) ?? 0,
      pr: prs?.get(entry.branch) ?? null,
    };
  });
  const ambiguous = entries.some(({ branch }) => prs?.get(branch) === null);
  const status = offline ? "offline" : !prs || ambiguous ? "unknown" : "ok";
  return { worktrees, worktree_pr_status: status };
}
