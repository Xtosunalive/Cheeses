import { execFileSync } from "node:child_process";
import { REPO } from "./reuse/attribution.mjs";
import { checkDelivery } from "./reuse/review-evidence.mjs";

function github(...args) {
  try {
    return JSON.parse(
      execFileSync("gh", args, {
        encoding: "utf8",
        timeout: 20000,
        stdio: ["ignore", "pipe", "pipe"],
      }),
    );
  } catch {
    throw Error("无法核实 GitHub 记录，请检查权限、评论及网络后重试。");
  }
}

try {
  const [number, head, base] = process.argv.slice(2);
  if (!/^[1-9]\d*$/.test(number)) throw Error("缺少 PR 编号。");
  const pr = github(
    "pr",
    "view",
    number,
    "--repo",
    REPO,
    "--json",
    "url,body,author,title,state,isDraft,createdAt,headRefOid,baseRefOid,headRefName,baseRefName,isCrossRepository,files,changedFiles",
  );
  if (head !== pr.headRefOid || base !== pr.baseRefOid)
    throw Error("提交或基线已变化，需重新核验。");
  console.log(checkDelivery(pr, (endpoint) => github("api", endpoint)));
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
