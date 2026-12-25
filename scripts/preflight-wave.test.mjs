import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

function runNode(script, args) {
  return spawnSync(process.execPath, [script, ...args], {
    cwd: process.cwd(),
    encoding: "utf8",
  });
}

test("preflight-wave checks existing and missing files", () => {
  const okRes = runNode("scripts/preflight-wave.mjs", ["--json", "package.json"]);
  assert.equal(okRes.status, 0);
  const okData = JSON.parse(okRes.stdout);
  assert.equal(okData.ok, true);
  assert.deepEqual(okData.results[0].flags, ["OK"]);

  const missRes = runNode("scripts/preflight-wave.mjs", ["--json", "does-not-exist-xyz.ts"]);
  assert.notEqual(missRes.status, 0);
  assert.deepEqual(JSON.parse(missRes.stdout).results[0].flags, ["MISSING"]);

  const newRes = runNode("scripts/preflight-wave.mjs", [
    "--json",
    "--allow-new",
    "does-not-exist-xyz.ts",
  ]);
  assert.equal(newRes.status, 0);
  assert.deepEqual(JSON.parse(newRes.stdout).results[0].flags, ["NEW"]);
});

test("preflight-wave flags WARN_FILE/WARN_FN and OVER_FILE/OVER_FN", () => {
  const dir = mkdtempSync(join(tmpdir(), "preflight-wave-"));
  try {
    const warnFile = join(dir, "warn.ts");
    const warnBody = Array.from({ length: 155 }, (_, i) => `  const v${i} = ${i};`).join("\n");
    const padLines = Array.from({ length: 170 }, (_, i) => `export const p${i} = ${i};`).join("\n");
    writeFileSync(warnFile, `export function bigWarn() {\n${warnBody}\n}\n${padLines}\n`, "utf8");

    const warnRes = runNode("scripts/preflight-wave.mjs", ["--json", warnFile]);
    assert.equal(warnRes.status, 0);
    const warnFlags = JSON.parse(warnRes.stdout).results[0].flags;
    assert.ok(warnFlags.includes("WARN_FILE"));
    assert.ok(warnFlags.includes("WARN_FN"));

    const overFile = join(dir, "over.ts");
    const overBody = Array.from({ length: 205 }, (_, i) => `  const x${i} = ${i};`).join("\n");
    const overPad = Array.from({ length: 185 }, (_, i) => `export const q${i} = ${i};`).join("\n");
    writeFileSync(overFile, `export function bigOver() {\n${overBody}\n}\n${overPad}\n`, "utf8");

    const overRes = runNode("scripts/preflight-wave.mjs", ["--json", overFile]);
    assert.notEqual(overRes.status, 0);
    const overFlags = JSON.parse(overRes.stdout).results[0].flags;
    assert.ok(overFlags.includes("OVER_FILE"));
    assert.ok(overFlags.includes("OVER_FN"));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("open-pr --dry-run formats issue vs internal governance scope", () => {
  const issueRes = runNode("scripts/open-pr.mjs", [
    "--title",
    "fix: test",
    "--issue",
    "200",
    "--dry-run",
  ]);
  assert.equal(issueRes.status, 0);
  const issueData = JSON.parse(issueRes.stdout);
  assert.match(issueData.body, /- 关联 Issue：#200/);

  const govRes = runNode("scripts/open-pr.mjs", ["--title", "chore: gov", "--dry-run"]);
  assert.equal(govRes.status, 0);
  const govData = JSON.parse(govRes.stdout);
  assert.match(govData.body, /- 治理授权：内部开发体系治理/);
});
