import { execFileSync, spawnSync } from "node:child_process";
import { ensure } from "./catalog.mjs";

export function git(root, args) {
  try {
    return execFileSync("git", args, {
      cwd: root,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
      maxBuffer: 32 * 1024 * 1024,
    });
  } catch {
    throw new Error(`Git ${args[0]} 读取失败，请检查基线与完整提交历史`);
  }
}

function localTagCommit(root, tag) {
  const resolved = spawnSync(
    "git",
    ["rev-parse", "--verify", "--quiet", "--end-of-options", `refs/tags/${tag}^{commit}`],
    { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] },
  );
  return resolved.status === 0 ? resolved.stdout.trim() : null;
}

// The commit a tag names, from the local tag first and then the origin remote. An annotated
// tag resolves to the commit it peels to. Returns null when neither side has the tag.
export function tagCommit(root, tag) {
  const local = localTagCommit(root, tag);
  if (local) return local;
  const listing = spawnSync(
    "git",
    ["ls-remote", "--tags", "origin", `refs/tags/${tag}`, `refs/tags/${tag}^{}`],
    { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], timeout: 10000 },
  );
  if (listing.status !== 0) return null;
  const refs = listing.stdout
    .split("\n")
    .filter(Boolean)
    .map((line) => line.split("\t"));
  const peeled = refs.find(([, ref]) => ref === `refs/tags/${tag}^{}`);
  const direct = refs.find(([, ref]) => ref === `refs/tags/${tag}`);
  return (peeled ?? direct)?.[0] ?? null;
}

// A preview approval tag counts only when it names a commit of this branch: reachable from
// HEAD and not from the base. Tags on main or on other branches do not count.
export function tagOnBranch(root, base, tag) {
  const status = (args) => spawnSync("git", args, { cwd: root, stdio: "ignore" }).status;
  const commit = localTagCommit(root, tag);
  if (!commit) return false;
  return (
    status(["merge-base", "--is-ancestor", commit, "HEAD"]) === 0 &&
    status(["merge-base", "--is-ancestor", commit, base]) !== 0
  );
}

export function snapshot(root, ref) {
  ensure(ref && !ref.startsWith("-"), "Git 基线无效");
  const revision = git(root, [
    "rev-parse",
    "--verify",
    "--end-of-options",
    `${ref}^{commit}`,
  ]).trim();
  const base = git(root, ["merge-base", revision, "HEAD"]).trim();
  const paths = (args) => git(root, args).split("\0").filter(Boolean);
  // Compare the final working tree to the fork point. Keep both sides of renames.
  const tracked = new Set(paths(["ls-tree", "-rz", "--name-only", base]));
  const worktree = new Set(paths(["diff", "--no-renames", "--name-only", "-z", base, "--"]));
  const cached = paths(["diff", "--cached", "--no-renames", "--name-only", "-z", base, "--"]);
  const files = new Set([
    ...worktree,
    ...cached,
    ...paths(["ls-files", "--others", "--exclude-standard", "-z"]),
  ]);
  // A change that exists only in the index is read from the index, not the reverted working tree.
  const staged = new Set(cached.filter((file) => !worktree.has(file)));
  // A file staged against HEAD and edited again in the working tree is checked as the working
  // tree has it, so the committed content may differ. Edits on top of a commit are not partial.
  const stagedAtHead = paths([
    "diff",
    "--cached",
    "--no-renames",
    "--name-only",
    "-z",
    "HEAD",
    "--",
  ]);
  const unstaged = new Set(paths(["diff", "--no-renames", "--name-only", "-z", "--"]));
  const partial = new Set(stagedAtHead.filter((file) => unstaged.has(file)));
  const indexed = new Set(paths(["ls-files", "--cached", "-z"]));
  return { base, tracked, files: [...files], staged, partial, indexed };
}
