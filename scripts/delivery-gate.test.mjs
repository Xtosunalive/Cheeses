import assert from "node:assert/strict";
import test from "node:test";
import { checkDelivery, reviewEvidence } from "./reuse/review-evidence.mjs";

const url = "https://github.com/Xtosunalive/Cheeses/pull/302";
const link = `${url}#issuecomment-8200116973`;
const head = "2".repeat(64);
const base = "5".repeat(64);
const binding = ["复核 PR：#302", `复核 head：${head}`, `复核 base：${base}`, "必改清零：0"];
const scope = "- 关联 Issue：#301";
const body = [scope, `- 外部独立复核链接：${link}`, ...binding, "- 复核时序：晚于 PR 创建"].join(
  "\n",
);
const pr = {
  url,
  body,
  headRefOid: head,
  baseRefOid: base,
  isDraft: false,
  createdAt: "2026-12-29T20:31:35Z",
  state: "OPEN",
  isCrossRepository: false,
  baseRefName: "main",
};
const record = {
  html_url: link,
  body: ["## 外部独立复核", ...binding, "备份恢复回归通过"].join("\n"),
  author_association: "OWNER",
  created_at: "2026-12-29T21:15:33Z",
};
const check = (changes, comment = record) => checkDelivery({ ...pr, ...changes }, () => comment);

test("#302 comment alone and #305 pre-PR self-check cannot authorize handoff", () => {
  assert.throws(() => check({ body: scope }));
  assert.throws(() => check({ body: "- 关联 Issue：#297\n建 PR 前已复核通过" }));
  assert.throws(() => check({ isDraft: true }));
  assert.throws(() => check({ body: body.replace(scope, "") }));
  assert.throws(() => check({ isCrossRepository: true }), /同仓库/);
  assert.doesNotThrow(() => check({}));
  assert.doesNotThrow(() => check({ body: `${body}\n补充说明` }));
});

test("live evidence must match timing, comment, PR, both revisions and verdict", () => {
  for (const changes of [
    { created_at: pr.createdAt },
    { created_at: "invalid" },
    { author_association: "NONE" },
    { html_url: link.replace("302", "305") },
    { body: record.body.replace("#302", "#305") },
    { body: record.body.replace("清零：0", "清零：1") },
    { body: `${record.body}\n必改清零：2` },
    { body: record.body.replace(head, base) },
    { body: record.body.replace(base, head) },
  ])
    assert.throws(() => check({}, { ...record, ...changes }));
  for (const changes of [
    { headRefOid: base },
    { baseRefOid: head },
    { body: body.replace("清零：0", "清零：00") },
    { body: body.replace(link, `${link}abc`) },
    { body: body.replace("/302#", "/303#") },
    { body: body.replace("晚于", "早于") },
    { body: `${body}\n复核 PR：#305` },
  ])
    assert.throws(() => check(changes));
  assert.throws(
    () =>
      reviewEvidence(pr, () => {
        throw Error("offline");
      }),
    /offline/,
  );
});

test("only trusted release automation with the expected files can use the release route", () => {
  const release = {
    body: "",
    title: "chore(main): release 3.14.2",
    author: { login: "app/github-actions" },
    headRefName: "release-please--branches--main--components--cheeses",
    isCrossRepository: false,
    files: [
      { path: "package.json" },
      { path: "CHANGELOG.md" },
      { path: ".release-please-manifest.json" },
    ],
    changedFiles: 3,
  };
  assert.doesNotThrow(() => check(release));
  assert.throws(() => check({ ...release, author: { login: "someone" } }));
  assert.throws(() => check({ ...release, changedFiles: 4 }));
  assert.throws(() =>
    check({ ...release, files: [{ path: "apps/web/src/main.tsx" }], changedFiles: 1 }),
  );
});
