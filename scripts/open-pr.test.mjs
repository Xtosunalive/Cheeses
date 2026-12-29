import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  chmodSync,
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

test("open-pr defaults to dry-run Draft, requires a source and rejects invalid input", (t) => {
  const cwd = mkdtempSync(join(tmpdir(), "open-pr-"));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  mkdirSync(join(cwd, "scripts"), { recursive: true });
  mkdirSync(join(cwd, "docs/releases"), { recursive: true });
  copyFileSync(new URL("./open-pr.mjs", import.meta.url), join(cwd, "scripts/open-pr.mjs"));
  writeFileSync(join(cwd, "governance.md"), "治理授权记录");
  writeFileSync(join(cwd, "docs/releases/v3.15.md"), "版本规格");
  symlinkSync("governance.md", join(cwd, "auth-link.md"));
  const run = (args) =>
    spawnSync(process.execPath, [join(cwd, "scripts/open-pr.mjs"), ...args], {
      cwd,
      encoding: "utf8",
    });

  const dryRun = run(["--title", "test", "--issue", "42"]);
  assert.equal(dryRun.status, 0);
  const body = JSON.parse(dryRun.stdout);
  assert.equal(body.source, "issue");
  assert.equal(body.draft, true);
  assert.equal(body.execute, false);
  assert.match(body.body, /- 关联 Issue：#42/);

  const governance = run(["--title", "test", "--body-file", "governance.md", "--dry-run"]);
  assert.equal(governance.status, 0);
  const governanceBody = JSON.parse(governance.stdout);
  assert.equal(governanceBody.source, "authorization");
  assert.match(governanceBody.body, /- 治理授权：governance\.md/);
  assert.ok(!governanceBody.body.includes(cwd));

  assert.equal(run(["--title", "test", "--spec", "governance.md"]).status, 1);
  assert.equal(run(["--title", "test", "--body-file", "auth-link.md"]).status, 1);

  assert.equal(run(["--title", "test", "--drfat"]).status, 1);
  assert.equal(run(["--title", "test", "--issue"]).status, 1);
  assert.equal(run(["--title", "test", "--issue", "--dry-run"]).status, 1);
  assert.equal(run(["--title", "test", "--issue", "abc"]).status, 1);
  assert.equal(run(["--title", "test", "--body-file", join(tmpdir(), "outside.md")]).status, 1);
  writeFileSync(join(cwd, "empty.md"), "");
  assert.equal(run(["--title", "test", "--body-file", "empty.md"]).status, 1);
  assert.equal(run(["--title", "test"]).status, 1);
  assert.equal(run([]).status, 1);
});

test("open-pr --execute always creates Draft with complete evidence placeholders", (t) => {
  const cwd = mkdtempSync(join(tmpdir(), "open-pr-execute-"));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  mkdirSync(join(cwd, "scripts"), { recursive: true });
  mkdirSync(join(cwd, "bin"), { recursive: true });
  copyFileSync(new URL("./open-pr.mjs", import.meta.url), join(cwd, "scripts/open-pr.mjs"));

  const gh = join(cwd, "bin/gh");
  writeFileSync(gh, `#!/bin/sh\nprintf '%s\\0' "$@" > "$OPEN_PR_CAPTURE"\n`);
  chmodSync(gh, 0o755);
  const node = join(cwd, "bin/node");
  writeFileSync(node, "#!/bin/sh\nexit 0\n");
  chmodSync(node, 0o755);

  const env = {
    ...process.env,
    PATH: `${join(cwd, "bin")}:${process.env.PATH}`,
    OPEN_PR_CAPTURE: join(cwd, "gh-args.txt"),
  };
  const execute = (args) =>
    spawnSync(process.execPath, [join(cwd, "scripts/open-pr.mjs"), ...args], {
      cwd,
      encoding: "utf8",
      env,
    });

  assert.equal(execute(["--title", "test", "--issue", "42", "--execute"]).status, 0);
  assert.deepEqual(readArgs(join(cwd, "gh-args.txt")), [
    "pr",
    "create",
    "--title",
    "test",
    "--body",
    "## 唯一范围来源\n\n- 关联 Issue：#42\n\n## 自动证据\n\n见 CI `quality` 检查结果。\n\n- 真入口冒烟：\n- 外部独立复核链接（合入前；须注明 PR、完整 head/base SHA、复核时序和必改清零）：\n- 复核 PR：\n- 复核 head：\n- 复核 base：\n- 复核时序（晚于 PR 创建）：\n- 必改清零：\n- 浅/深 + 1024px 截图（改 web 必填）：\n\n## 本次未验什么\n\n- 无额外说明（待 CI 与人工复核）。\n",
    "--draft",
  ]);

  assert.equal(execute(["--title", "test", "--issue", "42", "--execute", "--no-draft"]).status, 1);
});

function readArgs(file) {
  return readFileSync(file, "utf8").split("\0").slice(0, -1);
}
