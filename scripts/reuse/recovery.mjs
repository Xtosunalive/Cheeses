export const DELIVERY_PENDING = "当前 delivery-gate 尚未通过。";

// Recovery describes the next action. Only the existing gates grant W1 or handoff.
function step(phase, next) {
  return { phase, next };
}

function mainStep(state) {
  if (state.worktree_pr_status === "unknown")
    return step("unknown", "兄弟工作树的 PR 归属未核实，请核对开放 PR 后重试。");
  if (state.worktrees.some((tree) => tree.pr))
    return step(
      "worktree",
      "核对开放 PR 与任务归属，在对应工作树运行 node scripts/workflow.mjs 复查交付进度。",
    );
  if (state.ready) return step("ready", state.next);
  if (state.stage === "preflight") return step("preflight", state.next);
  return step("blocked", state.blockers[0] ?? state.next);
}

export function recoveryStep(state, { branch, queryFailed, reviewable }) {
  if (state.merged && !state.dirty)
    return step("merged", "当前提交已经合入，核对 origin/main 和合并提交后收尾。");
  if (!state.valid) return step("blocked", state.blockers[0] ?? state.next);
  if (state.route === "preview")
    return step("preview", "核对样稿和确认包，待用户签收后另开规格 PR 登记 preview.signed。");
  if (state.dirty)
    return step("dirty", "先核对当前工作树的未提交改动和授权，完成本地验证后再同步分支。");
  if (!branch) return step("branch", "先定位任务分支及对应工作树，再重新运行恢复命令。");
  if (branch === "main" && !state.in_sync)
    return step("sync", "核对 main 与 origin/main 的差异，同步后重新运行恢复命令。");
  if (state.baseline.remote && state.baseline.remote !== state.baseline.local)
    return step(
      "sync",
      "先运行 git fetch origin main 更新基线，再运行 node scripts/workflow.mjs。",
    );
  if (branch === "main" && state.worktrees.some((tree) => tree.dirty))
    return step(
      "worktree",
      "先核对有未提交改动的兄弟工作树及其授权，在目标树重跑 node scripts/workflow.mjs。",
    );
  if (queryFailed || state.ci === "offline")
    return step("unknown", "核实 GitHub 访问和远端基线后，在线运行 node scripts/workflow.mjs。");
  if (state.ci === "no-pr" && state.unpublished)
    return step("push", "完成验证后推送当前分支，再用 pnpm pr:open 预检 Draft PR。");
  if (state.ci === "no-pr")
    return step("no-pr", "核对来源单或治理授权及远端分支，用 pnpm pr:open 预检 Draft PR。");
  if (state.ci === "stale")
    return step("stale", "核对本地 HEAD、远端分支和 CI 对应的提交，同步后重新检查。");
  if (state.ci === "failure")
    return step("ci-failed", "检查当前提交失败的 CI 作业，修复或重跑后复查。");
  if (state.ci === "pending")
    return step(
      "ci-pending",
      "等待当前提交的 CI 和重跑作业结束，再运行 node scripts/workflow.mjs。",
    );
  if (state.ci !== "success")
    return step("unknown", "核对开放 PR 和当前提交的 CI、Quality 检查是否齐全，再重试。");
  if (branch === "main") return mainStep(state);
  if (!reviewable) return step("blocked", state.blockers[0] ?? "核对交付门禁阻塞后复查。");
  if (state.reviewEvidence?.comment && !state.reviewEvidence.valid)
    return step(
      "review-stale",
      "复核证据与当前 PR、提交或基线不符，重新核实后用 pnpm pr:review-record 回填。",
    );
  if (!state.reviewEvidence?.valid)
    return step(
      "review",
      "运行 node scripts/workflow.mjs --require-reviewable，安排独立复核并回填当前 head/base 的清零记录。",
    );
  if (state.pr.isDraft)
    return step(
      "draft",
      "核实独立复核记录后，将 Draft PR 转为正式 PR，再运行 node scripts/workflow.mjs --require-handoff。",
    );
  const blocker = state.delivery?.blockers.find((item) => item !== DELIVERY_PENDING);
  if (blocker) return step("blocked", blocker);
  if (!state.deliveryGatePassed)
    return step(
      "delivery-check",
      "核对 delivery-gate 检查和当前复核记录，再运行 --require-handoff。",
    );
  if (state.delivery?.handoff)
    return step("handoff", "交付门禁已通过，等待用户在 GitHub 人工 Squash 合并。");
  return step("handoff-check", "运行 node scripts/workflow.mjs --require-handoff 核实交付条件。");
}
