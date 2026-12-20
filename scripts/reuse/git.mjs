import { execFileSync } from "node:child_process";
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
