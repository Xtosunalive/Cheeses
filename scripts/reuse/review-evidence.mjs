import { REPO, parseLinkedIssues } from "./attribution.mjs";

function field(body, label) {
  const pattern = new RegExp(
    `^[ \\t]*[-*]?[ \\t]*${label}(?:（[^）\\n]*）)?[ \\t]*[:：][ \\t]*(.*)$`,
    "gm",
  );
  const matches = [...(body ?? "").matchAll(pattern)];
  return matches.length === 1 ? matches[0][1].trim() : "";
}

function binding(body) {
  return {
    pr: field(body, "复核 PR").replace(/^#/, ""),
    head: field(body, "复核 head").toLowerCase(),
    base: field(body, "复核 base").toLowerCase(),
    requiredChanges: field(body, "必改清零") === "0",
  };
}

function matchesPr(fields, pr) {
  const sha = /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/;
  return (
    fields.requiredChanges &&
    /^[1-9]\d*$/.test(fields.pr) &&
    pr.url === `https://github.com/${REPO}/pull/${fields.pr}` &&
    sha.test(fields.head) &&
    sha.test(fields.base) &&
    fields.head === pr.headRefOid &&
    fields.base === pr.baseRefOid
  );
}

// Resolve only canonical, same-repository GitHub URLs. No part of the body becomes a shell command.
function commentEndpoint(link, pr) {
  const match =
    /^https:\/\/github\.com\/Xtosunalive\/Cheeses\/(issues|pull)\/([1-9]\d*)#(issuecomment-|pullrequestreview-|discussion_r)([1-9]\d*)$/.exec(
      link,
    );
  if (!match) return null;
  const [, kind, number, type, id] = match;
  if (kind === "pull" && !link.startsWith(`${pr.url}#`)) return null;
  if (type === "issuecomment-") return `issues/comments/${id}`;
  if (kind !== "pull") return null;
  return type === "discussion_r" ? `pulls/comments/${id}` : `pulls/${number}/reviews/${id}`;
}

export function reviewEvidence(pr, read) {
  const fields = binding(pr.body);
  const link = field(pr.body, "外部独立复核链接");
  const endpoint = commentEndpoint(link, pr);
  const timeline = field(pr.body, "复核时序");
  const result = {
    comment: endpoint ? link : null,
    head: fields.head || null,
    base: fields.base || null,
    timeline: /^(复核)?晚于 PR 创建$/.test(timeline) ? "晚于 PR 创建" : null,
    requiredChanges: fields.requiredChanges,
    valid: false,
  };
  if (!endpoint || !result.timeline || !matchesPr(fields, pr)) return result;
  const record = read(`repos/${REPO}/${endpoint}`);
  result.valid = Boolean(
    record?.html_url === link &&
      ["OWNER", "MEMBER", "COLLABORATOR"].includes(record.author_association) &&
      (!record.state || ["APPROVED", "COMMENTED"].includes(record.state)) &&
      Date.parse(record.submitted_at ?? record.created_at) > Date.parse(pr.createdAt) &&
      matchesPr(binding(record.body), pr),
  );
  return result;
}

function releaseAutomation(pr) {
  const paths = new Set(["package.json", ".release-please-manifest.json", "CHANGELOG.md"]);
  return (
    pr.isCrossRepository === false &&
    pr.author?.login === "app/github-actions" &&
    pr.headRefName === "release-please--branches--main--components--cheeses" &&
    /^chore\(main\): release \d+\.\d+\.\d+$/.test(pr.title) &&
    pr.changedFiles > 0 &&
    pr.files?.length === pr.changedFiles &&
    pr.files.every((file) => paths.has(file.path))
  );
}

export function checkDelivery(pr, read) {
  if (pr.isCrossRepository !== false) throw Error("只允许同仓库 PR 交付。");
  if (pr.state !== "OPEN" || pr.baseRefName !== "main" || pr.isDraft !== false)
    throw Error("等待开放的非草稿 main PR。");
  if (releaseAutomation(pr)) return "自动发版范围核验通过";
  if (!hasScope(pr)) throw Error("须有唯一有效范围来源。");
  if (!reviewEvidence(pr, read).valid) throw Error("缺少可核实的本轮独立复核证据。");
  return "当前 PR、提交、基线、时序及复核结论核验通过";
}

export function hasScope(pr) {
  const { numbers, malformed } = parseLinkedIssues(pr);
  const sources = [...numbers, field(pr.body, "版本规格"), field(pr.body, "治理授权")].filter(
    Boolean,
  );
  return !malformed && sources.length === 1;
}
