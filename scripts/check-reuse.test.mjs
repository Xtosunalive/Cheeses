import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { checkReuse } from "./check-reuse.mjs";

// Fixtures select their own CI route, including child processes launched outside runCli.
for (const key of ["REUSE_PATCH", "REUSE_SPEC", "REUSE_BRANCH", "REUSE_PULL_REQUEST"]) {
  delete process.env[key];
}

// Git hooks export GIT_DIR, GIT_WORK_TREE, GIT_INDEX_FILE and similar variables. Drop them so
// fixture commands, the CLI and the in-process gate only touch their throwaway repos.
for (const key of Object.keys(process.env)) {
  if (key.startsWith("GIT_")) delete process.env[key];
}
process.env.GIT_CONFIG_NOSYSTEM = "1";

const SCRIPT = fileURLToPath(new URL("./check-reuse.mjs", import.meta.url));
const CI_WORKFLOW = fileURLToPath(new URL("../.github/workflows/ci.yml", import.meta.url));
const FENCE = "`".repeat(3);
const D_LAYER_IDS = ["00", "01", "02", "02.5", "03", "04", "05", "06", "07"];
const SUMMARY_IDS = ["goal", "capabilities", "domain", "flow", "contract", "slice"];
const SOURCE = "docs/d-source.md";
const SPEC = "docs/releases/v3.7.md";
const IDENTITY_FILE = "apps/server/src/domains/documents/identity.ts";
const WATCHER_FILE = "apps/server/src/domains/documents/watcher.ts";
const RETRIEVAL_FILE = "apps/server/src/domains/passages/retrieval.ts";
const PLAIN_FILE = "apps/server/src/util/format.ts";
const F1_FILE = "apps/server/src/domains/evidence/history.ts";
const SHARED_FILE = "packages/shared/src/evidence-record.ts";
const HISTORY_FILE = "apps/server/src/domains/history/store.ts";
const UNOWNED = "未归属能力目录，先登记能力或扩展 protected_paths";

// source.sync depends on source.identity, passage.retrieval asks for a co-review of source.sync.
const CAPABILITIES = [
  {
    id: "source.identity",
    requirement: "R1",
    domain: "documents",
    file: IDENTITY_FILE,
    anchor: "randomUUID()",
    test: "apps/server/test/identity.test.ts",
    depends_on: [],
  },
  {
    id: "source.sync",
    requirement: "R2",
    domain: "documents",
    file: WATCHER_FILE,
    anchor: "chokidar.watch",
    test: "apps/server/test/watcher.test.ts",
    depends_on: ["source.identity"],
  },
  {
    id: "passage.retrieval",
    requirement: "R3",
    domain: "passages",
    file: RETRIEVAL_FILE,
    anchor: "searchPassages",
    test: "apps/server/test/retrieval.test.ts",
    protected_paths: ["apps/server/src/domains/passages"],
    depends_on: [],
    co_review: ["source.sync"],
  },
  {
    id: "command.audit",
    requirement: "R4",
    domain: "governance",
    file: "apps/server/src/core/audit.ts",
    anchor: "appendAudit",
    test: "apps/server/test/audit.test.ts",
    depends_on: [],
  },
  {
    id: "server.util",
    requirement: "R5",
    domain: "governance",
    file: PLAIN_FILE,
    anchor: "format",
    test: "apps/server/test/format.test.ts",
    protected_paths: ["apps/server/src/util"],
    depends_on: [],
  },
];

const SOURCE_FILES = {
  [IDENTITY_FILE]:
    'import { randomUUID } from "node:crypto";\nexport const createDocumentId = () => randomUUID();\n',
  [WATCHER_FILE]:
    'import chokidar from "chokidar";\nexport const watch = (root) => chokidar.watch(root);\n',
  [RETRIEVAL_FILE]: "export const searchPassages = (query) => [query];\n",
  "apps/server/src/core/audit.ts": "export const appendAudit = () => true;\n",
  [PLAIN_FILE]: "export const format = (value) => String(value);\n",
};

function buildCatalog() {
  return {
    schema_version: 2,
    baseline_id: "cheeses.v3.6.2",
    d_layers: D_LAYER_IDS,
    domains: ["documents", "passages", "governance"].map((id) => ({ id, role: id })),
    capabilities: CAPABILITIES.map((item) => ({
      id: item.id,
      name: item.id,
      status: "implemented",
      domain: item.domain,
      d_elements: ["01", "06"],
      requirements: [item.requirement],
      anchors: [{ file: item.file, text: item.anchor }],
      protected_paths: [...(item.protected_paths ?? [item.file])],
      tests: [item.test],
      contracts: ["docs/contracts/06-数据结构与存储.md"],
      invariants: [`${item.id} 保持既有行为`],
      depends_on: item.depends_on,
      ...(item.co_review ? { co_review: item.co_review } : {}),
    })),
  };
}

function buildDerivation(overrides = {}) {
  return {
    schema_version: 2,
    track: "A",
    d_layers: D_LAYER_IDS.map((id, index) => ({
      id,
      sources: [SOURCE],
      inherits: index ? [D_LAYER_IDS[index - 1]] : [],
      delta: `${id} 层变化`,
    })),
    layers: SUMMARY_IDS.map((id) => ({ id, sources: [SOURCE], conclusion: `${id} 结论` })),
    ...overrides,
  };
}

function buildReuse(overrides = {}) {
  return {
    schema_version: 2,
    baseline: "v3.6.2",
    requirements: ["R3"],
    affected_capabilities: [
      { id: "passage.retrieval", mode: "extend", reason: "检索增加证据回查" },
      { id: "source.sync", mode: "regression", reason: "共同复核同步生命周期" },
      { id: "source.identity", mode: "reuse", reason: "同步依赖既有文档身份" },
    ],
    new_capabilities: [],
    declared_tables: [],
    declared_schemas: [],
    stage: "preflight",
    blockers: [],
    next: "负责人确认范围",
    ...overrides,
  };
}

const DEFAULT_ACCEPTANCE = [
  "- [ ] 检索回归通过 `apps/server/test/retrieval.test.ts`",
  "- [ ] 人工打开搜索页，确认结果仍能回到原文",
];

function jsonBlock(name, data) {
  return [
    `<!-- ${name}:start -->`,
    `${FENCE}json`,
    JSON.stringify(data),
    FENCE,
    `<!-- ${name}:end -->`,
  ].join("\n");
}

function specMarkdown({
  derivation = buildDerivation(),
  reuse = buildReuse(),
  acceptance = DEFAULT_ACCEPTANCE,
  extra = [],
} = {}) {
  return [
    "# fixture 版本规格",
    "",
    "## 逐层推导",
    "",
    jsonBlock("derivation-check", derivation),
    "",
    "## 既有能力复用",
    "",
    jsonBlock("reuse-check", reuse),
    ...extra,
    "",
    "## 验收标准",
    "",
    ...acceptance,
    "",
  ].join("\n");
}

function git(cwd, ...args) {
  return execFileSync(
    "git",
    [
      "-c",
      "user.name=fixture",
      "-c",
      "user.email=fixture@example.invalid",
      "-c",
      "commit.gpgsign=false",
      "-c",
      "tag.gpgsign=false",
      ...args,
    ],
    { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] },
  );
}

function writeFile(root, file, body) {
  fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
  fs.writeFileSync(path.join(root, file), body);
}

function commitAll(root, message) {
  git(root, "add", "-A");
  git(root, "commit", "--no-verify", "-q", "-m", message);
}

// Throwaway repo under os.tmpdir(). Tag "empty" has no package.json, tag "base" holds the fixture.
function createRepo(
  t,
  { version = "3.6.2", catalog = buildCatalog(), specFile = SPEC, spec } = {},
) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "cheeses-reuse-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  git(root, "init", "-q", "-b", "main");
  git(root, "commit", "--no-verify", "-q", "--allow-empty", "-m", "empty");
  git(root, "tag", "empty");
  writeFile(root, "package.json", JSON.stringify({ name: "fixture", version }, null, 2));
  writeFile(
    root,
    "docs/contracts/01-需求与黄金剧本.md",
    `|编号|需求|\n|---|---|\n${CAPABILITIES.map((item) => `| \`${item.requirement}\` | ${item.id} |`).join("\n")}\n`,
  );
  writeFile(root, "docs/contracts/06-数据结构与存储.md", "# 06 数据结构\n");
  writeFile(root, SOURCE, "# D 设计来源\n");
  writeFile(root, "docs/capability-catalog.json", JSON.stringify(catalog, null, 2));
  writeFile(root, specFile, specMarkdown(spec));
  for (const [file, body] of Object.entries(SOURCE_FILES)) writeFile(root, file, body);
  for (const item of CAPABILITIES) writeFile(root, item.test, "export {};\n");
  commitAll(root, "fixture");
  git(root, "tag", "base");
  return root;
}

function check(root, options = {}) {
  return checkReuse({ repoRoot: root, base: "base", ...options });
}

function assertError(result, fragment) {
  assert.equal(result.ok, false, `expected failure containing ${fragment}`);
  assert.ok(
    result.errors.some((error) => error.includes(fragment)),
    `missing error ${fragment}\n${result.errors.join("\n")}`,
  );
}

function assertOk(result) {
  assert.equal(result.ok, true, result.errors.join("\n"));
}

function runCli(root, args, extraEnv = {}) {
  const env = { ...process.env, D_ROOT: undefined, ...extraEnv };
  const child = spawnSync(process.execPath, [SCRIPT, "--base", "base", "--json", ...args], {
    cwd: root,
    env,
    encoding: "utf8",
  });
  return { status: child.status, result: JSON.parse(child.stdout) };
}

// Classify a PR title or commit subject with the regex CI actually uses.
const PATCH_TITLE = fs.readFileSync(CI_WORKFLOW, "utf8").match(/PATCH_TITLE='([^']+)'/)[1];

function ciRoute(title) {
  const match = spawnSync("bash", ["-c", '[[ "$1" =~ $2 ]]', "route", title, PATCH_TITLE]);
  return { REUSE_PATCH: match.status === 0 ? "1" : "0" };
}

function assertCliError(run, fragment) {
  assert.equal(run.status, 1, `expected failure containing ${fragment}`);
  assert.ok(
    run.result.errors.some((error) => error.includes(fragment)),
    `missing error ${fragment}\n${run.result.errors.join("\n")}`,
  );
}

function runCliText(root) {
  return spawnSync(process.execPath, [SCRIPT, "--base", "base"], { cwd: root, encoding: "utf8" })
    .stdout;
}

function assertCliOk(run) {
  assert.equal(run.status, 0, run.result.errors.join("\n"));
}

function sha256(body) {
  return createHash("sha256").update(body).digest("hex");
}

// D root as a Git repo whose origin/main holds the committed files.
function createDRoot(t, files) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "cheeses-d-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  git(root, "init", "-q", "-b", "main");
  for (const [file, body] of Object.entries(files)) writeFile(root, file, body);
  commitAll(root, "d fixture");
  git(root, "update-ref", "refs/remotes/origin/main", "HEAD");
  return root;
}

function derivationWithSource(source) {
  return buildDerivation({
    d_layers: buildDerivation().d_layers.map((layer) =>
      layer.id === "06" ? { ...layer, sources: [SOURCE, source] } : layer,
    ),
  });
}

// Extra protected paths for one capability. The default spec decides passage.retrieval as extend.
function catalogWith(id, ...paths) {
  const catalog = buildCatalog();
  catalog.capabilities.find((item) => item.id === id).protected_paths.push(...paths);
  return catalog;
}

test("preflight spec passes the structure check but fails --ready", (t) => {
  const root = createRepo(t);
  const result = check(root);
  assertOk(result);
  assert.equal(result.ready, false);
  assert.deepEqual(result.active_specs, [SPEC]);
  assert.equal(result.catalog_size, CAPABILITIES.length);
  assert.deepEqual([...result.required_capabilities].sort(), [
    "passage.retrieval",
    "source.identity",
    "source.sync",
  ]);
  const retrieval = result.resolved_capabilities.find((item) => item.id === "passage.retrieval");
  assert.deepEqual(retrieval.tests, ["apps/server/test/retrieval.test.ts"]);

  const ready = check(root, { ready: true });
  assertError(ready, "stage=preflight");
  assertError(ready, "下一步");
});

// Simulates a pre-push hook. The hook repo must keep its refs, HEAD, index and working tree.
test("fixtures stay in their own repos when GIT_DIR points at another repo", (t) => {
  const hook = fs.mkdtempSync(path.join(os.tmpdir(), "cheeses-hook-"));
  t.after(() => fs.rmSync(hook, { recursive: true, force: true }));
  git(hook, "init", "-q", "-b", "main");
  writeFile(hook, "README.md", "# hook repo\n");
  commitAll(hook, "hook base");
  writeFile(hook, "README.md", "# hook repo, unstaged edit\n");
  const state = () => ({
    refs: git(hook, "for-each-ref", "--format=%(refname) %(objectname)"),
    head: git(hook, "rev-parse", "HEAD"),
    status: git(hook, "status", "--porcelain=v1", "-uall"),
  });
  const before = state();
  // NODE_TEST_CONTEXT would make the nested runner report to this runner instead of stdout.
  const inherited = Object.fromEntries(
    Object.entries(process.env).filter(([key]) => key !== "NODE_TEST_CONTEXT"),
  );
  const child = spawnSync(
    process.execPath,
    [
      "--test",
      "--test-reporter=tap",
      "--test-name-pattern=^(preflight spec passes|unstaged, staged, committed)",
      fileURLToPath(import.meta.url),
    ],
    {
      cwd: hook,
      encoding: "utf8",
      env: {
        ...inherited,
        GIT_DIR: path.join(hook, ".git"),
        GIT_WORK_TREE: hook,
        GIT_INDEX_FILE: path.join(hook, ".git", "index"),
      },
    },
  );
  assert.equal(child.status, 0, child.stdout + child.stderr);
  assert.match(child.stdout, /# pass 2\b/);
  assert.deepEqual(state(), before);
});

test("ready spec without blockers passes --ready, blockers keep it closed", (t) => {
  const root = createRepo(t, { spec: { reuse: buildReuse({ stage: "ready" }) } });
  const result = check(root, { ready: true });
  assertOk(result);
  assert.equal(result.ready, true);

  writeFile(
    root,
    SPEC,
    specMarkdown({ reuse: buildReuse({ stage: "ready", blockers: ["等待用户确认范围"] }) }),
  );
  assertError(check(root, { ready: true }), "等待用户确认范围");
});

test("requirement mapping and depends_on/co_review closure must all be decided", (t) => {
  const root = createRepo(t);
  const withoutDecision = (id) =>
    buildReuse().affected_capabilities.filter((item) => item.id !== id);

  writeFile(root, SPEC, specMarkdown({ reuse: buildReuse({ requirements: ["R3", "R4"] }) }));
  assertError(check(root), "必核能力缺少裁决 command.audit");

  writeFile(
    root,
    SPEC,
    specMarkdown({ reuse: buildReuse({ affected_capabilities: withoutDecision("source.sync") }) }),
  );
  assertError(check(root), "必核能力缺少裁决 source.sync");

  writeFile(
    root,
    SPEC,
    specMarkdown({
      reuse: buildReuse({ affected_capabilities: withoutDecision("source.identity") }),
    }),
  );
  assertError(check(root), "必核能力缺少裁决 source.identity");

  writeFile(root, SPEC, specMarkdown({ reuse: buildReuse({ requirements: ["R9"] }) }));
  assertError(check(root), "未知 01 需求 R9");
});

test("a dependency cannot be excluded, a co-review target can", (t) => {
  const root = createRepo(t);
  const decisions = buildReuse().affected_capabilities.map((item) =>
    item.id === "source.identity" ? { ...item, mode: "exclude" } : item,
  );
  writeFile(root, SPEC, specMarkdown({ reuse: buildReuse({ affected_capabilities: decisions }) }));
  assertError(check(root), "依赖不能排除 source.identity");

  const excludedReview = [
    { id: "passage.retrieval", mode: "extend", reason: "检索增加证据回查" },
    { id: "source.sync", mode: "exclude", reason: "本版不改变同步生命周期" },
  ];
  writeFile(
    root,
    SPEC,
    specMarkdown({ reuse: buildReuse({ affected_capabilities: excludedReview }) }),
  );
  assertOk(check(root));
});

test("swapping a required capability for another of the same count fails", (t) => {
  const root = createRepo(t);
  const swapped = buildReuse().affected_capabilities.map((item) =>
    item.id === "source.identity"
      ? { id: "command.audit", mode: "reuse", reason: "换错能力" }
      : item,
  );
  assert.equal(swapped.length, buildReuse().affected_capabilities.length);
  writeFile(root, SPEC, specMarkdown({ reuse: buildReuse({ affected_capabilities: swapped }) }));
  assertError(check(root), "必核能力缺少裁决 source.identity");
});

test("spec rejects capability-baseline and extra per-capability fields", (t) => {
  const root = createRepo(t);
  const baselineBlock = [
    "",
    "<!-- capability-baseline:start -->",
    "<!-- capability-baseline:end -->",
  ];
  writeFile(root, SPEC, specMarkdown({ extra: baselineBlock }));
  assertError(check(root), "capability-baseline");

  const decisions = buildReuse().affected_capabilities.map((item) => ({
    ...item,
    regression_tests: ["手抄测试"],
  }));
  writeFile(root, SPEC, specMarkdown({ reuse: buildReuse({ affected_capabilities: decisions }) }));
  assertError(check(root), "多余字段 regression_tests");
});

test("derivation layers need real sources, the direct parent and a complete order", (t) => {
  const root = createRepo(t);
  const withLayer = (id, patch) =>
    buildDerivation({
      d_layers: buildDerivation().d_layers.map((layer) =>
        layer.id === id ? { ...layer, ...patch } : layer,
      ),
    });
  const withoutCharter = buildDerivation().d_layers.filter((layer) => layer.id !== "00");
  const cases = [
    [withLayer("03", { sources: ["docs/missing.md"] }), "仓内文件不存在 docs/missing.md"],
    [withLayer("04", { inherits: ["03", "08"] }), "04 inherits 包含非上游层"],
    [withLayer("04", { inherits: ["02"] }), "04 必须继承 03"],
    [withLayer("00", { inherits: ["07"] }), "00 inherits 包含非上游层"],
    [buildDerivation({ d_layers: withoutCharter }), "d_layers 顺序必须为"],
    [buildDerivation({ layers: buildDerivation().layers.slice(1) }), "layers 顺序必须为"],
    [buildDerivation({ track: "B", unchanged_layers: ["02"] }), "B 轨 blueprint"],
    [
      buildDerivation({ track: "B", blueprint: "docs/no-blueprint.md", unchanged_layers: ["02"] }),
      "仓内文件不存在 docs/no-blueprint.md",
    ],
  ];
  for (const [derivation, fragment] of cases) {
    writeFile(root, SPEC, specMarkdown({ derivation }));
    assertError(check(root), fragment);
  }

  const trackB = buildDerivation({ track: "B", blueprint: SOURCE, unchanged_layers: ["02"] });
  writeFile(root, SPEC, specMarkdown({ derivation: trackB }));
  assertOk(check(root));
});

test("tests referenced by the catalog and acceptance must exist", (t) => {
  const catalog = buildCatalog();
  catalog.capabilities[0].tests = ["apps/server/test/missing.test.ts"];
  assertError(check(createRepo(t, { catalog })), "仓内文件不存在 apps/server/test/missing.test.ts");

  const root = createRepo(t);
  writeFile(
    root,
    SPEC,
    specMarkdown({ acceptance: ["- [ ] 缺失的回归 `apps/server/test/missing.test.ts`"] }),
  );
  assertError(check(root), "仓内文件不存在 apps/server/test/missing.test.ts");
});

test("acceptance needs checkbox items bound to a test or a manual step", (t) => {
  const root = createRepo(t);
  const cases = [
    [["- 检索回归通过 `apps/server/test/retrieval.test.ts`"], "必须使用 - [ ] 勾选行"],
    [["检索回归通过，人工确认即可。"], "至少需要一条 - [ ] 勾选项"],
    [["- [ ] 检索结果保持一致"], "缺少测试路径或人工说明"],
    [["- [ ] 人工"], "缺少测试路径或人工说明"],
  ];
  for (const [acceptance, fragment] of cases) {
    writeFile(root, SPEC, specMarkdown({ acceptance }));
    assertError(check(root), fragment);
  }
});

test("new tables and shared schemas must be declared in the spec", (t) => {
  const root = createRepo(t, {
    catalog: catalogWith("passage.retrieval", "apps/server/src/core", "packages/shared/src"),
    spec: { reuse: buildReuse({ stage: "ready" }) },
  });
  writeFile(
    root,
    "apps/server/src/core/evidence-schema.ts",
    'export const ddl = "CREATE TABLE IF NOT EXISTS evidence_records (id TEXT)";\n',
  );
  writeFile(
    root,
    "packages/shared/src/evidence.ts",
    "export const EvidenceRecordSchema = {};\nconst Hidden = {};\nexport { Hidden as EvidenceGroupSchema };\n",
  );
  const undeclared = check(root, { specPath: SPEC });
  assertError(undeclared, "evidence_records 未在 D 06 declared_tables");
  assertError(undeclared, "EvidenceRecordSchema 未在 D 06 declared_schemas");
  assertError(undeclared, "EvidenceGroupSchema 未在 D 06 declared_schemas");
  assertError(check(root, { patch: true }), "evidence_records 未在 D 06 declared_tables");

  const declaredReuse = buildReuse({
    stage: "ready",
    declared_tables: ["evidence_records"],
    declared_schemas: ["EvidenceRecordSchema", "EvidenceGroupSchema"],
  });
  writeFile(root, SPEC, specMarkdown({ reuse: declaredReuse }));
  const declared = check(root, { specPath: SPEC });
  assertOk(declared);
  assert.deepEqual(
    declared.changes.tables.map((item) => item.name),
    ["evidence_records"],
  );
});

test("imported randomUUID and single-quoted chokidar are caught", (t) => {
  const root = createRepo(t);
  writeFile(
    root,
    "apps/server/src/domains/documents/extra-id.ts",
    'import { randomUUID } from "node:crypto";\nexport const entry = () => ({ document_id: randomUUID() });\n',
  );
  writeFile(
    root,
    "apps/server/src/core/alias-id.ts",
    'import { randomUUID as uuid } from "node:crypto";\nexport const documentId = uuid();\n',
  );
  writeFile(
    root,
    "apps/server/src/core/second-watcher.ts",
    "import chokidar from 'chokidar';\nexport const watch = (root) => chokidar.watch(root);\n",
  );
  const result = check(root, { patch: true });
  assertError(result, "新的文档 ID 生成位置 apps/server/src/domains/documents/extra-id.ts");
  assertError(result, "新的文档 ID 生成位置 apps/server/src/core/alias-id.ts");
  assertError(result, "第二个 watcher apps/server/src/core/second-watcher.ts");
});

test("request_id generation is not reported as a document ID", (t) => {
  const root = createRepo(t, {
    catalog: catalogWith("source.identity", "apps/server/src/domains/documents/request-meta.ts"),
    spec: { reuse: buildReuse({ stage: "ready" }) },
  });
  writeFile(
    root,
    "apps/server/src/domains/documents/request-meta.ts",
    [
      'import { randomUUID } from "node:crypto";',
      "export const meta = () => ({ request_id: randomUUID() });",
      "export const requestId = randomUUID();",
      "",
    ].join("\n"),
  );
  assertOk(check(root, { patch: true }));
});

test("fs.watch in every import form counts as a second watcher", (t) => {
  const root = createRepo(t);
  const variants = {
    "apps/server/src/domains/documents/scan.ts":
      "import fs from 'node:fs';\nfs.watch('.', () => {});\n",
    "apps/server/src/core/watch-file.ts":
      'import * as nodeFs from "fs";\nnodeFs.watchFile("a.md", () => {});\n',
    "apps/server/src/core/watch-promises.ts":
      'import fs from "node:fs";\nexport const run = () => fs.promises.watch(".");\n',
    "apps/server/src/core/watch-named.ts":
      'import { watch as observe } from "node:fs/promises";\nexport const run = () => observe(".");\n',
    "apps/server/src/core/watch-destructured.ts":
      'const fs = require("fs");\nconst { watchFile: poll } = fs;\npoll("a.md", () => {});\n',
    "apps/server/src/core/watch-alias.ts":
      'import { promises as fsp } from "node:fs";\nexport const run = () => fsp.watch(".");\n',
  };
  for (const [file, body] of Object.entries(variants)) writeFile(root, file, body);
  const result = check(root, { patch: true });
  for (const file of Object.keys(variants)) assertError(result, `第二个 watcher ${file}`);
});

test("other fs calls and unrelated watch members are not watchers", (t) => {
  const root = createRepo(t, { spec: { reuse: buildReuse({ stage: "ready" }) } });
  writeFile(
    root,
    "apps/server/src/util/read-config.ts",
    [
      'import fs from "node:fs";',
      "export const read = (file) => fs.readFileSync(file, 'utf8');",
      "export const exists = (file) => fs.promises.stat(file);",
      "export const refresh = (store) => store.watch('.');",
      "export const watchers = [];",
      "",
    ].join("\n"),
  );
  writeFile(root, WATCHER_FILE, `${SOURCE_FILES[WATCHER_FILE]}export const extra = 1;\n`);
  assertOk(check(root, { patch: true }));
});

test("uuid and nanoid imports and crypto.randomUUID count as document ID generators", (t) => {
  const root = createRepo(t);
  const variants = {
    "apps/server/src/domains/passages/scan-id.ts":
      "import { v4 } from 'uuid';\nconst documentId = v4();\nexport { documentId };\n",
    "apps/server/src/core/alias-uuid.ts":
      'import { v7 as makeId } from "uuid";\nexport const entry = () => ({ document_id: makeId() });\n',
    "apps/server/src/core/namespace-uuid.ts":
      'import * as uuid from "uuid";\nexport const nextDocId = uuid.v4();\n',
    "apps/server/src/domains/documents/short-id.ts":
      'import { nanoid } from "nanoid";\nexport const next = () => nanoid();\n',
    "apps/server/src/core/crypto-member.ts":
      'import crypto from "node:crypto";\nexport const docId = crypto.randomUUID();\n',
  };
  for (const [file, body] of Object.entries(variants)) writeFile(root, file, body);
  const result = check(root, { patch: true });
  for (const file of Object.keys(variants)) assertError(result, `新的文档 ID 生成位置 ${file}`);
});

test("uuid and nanoid outside documentId targets and the documents domain are not reported", (t) => {
  const root = createRepo(t, {
    catalog: catalogWith("source.identity", "apps/server/src/domains/documents/request-meta.ts"),
    spec: { reuse: buildReuse({ stage: "ready" }) },
  });
  writeFile(
    root,
    "apps/server/src/util/request-ids.ts",
    [
      'import { v4 as uuidv4 } from "uuid";',
      'import { nanoid } from "nanoid";',
      'import crypto from "node:crypto";',
      "export const requestId = uuidv4();",
      "export const meta = () => ({ trace_id: nanoid(), run_id: crypto.randomUUID() });",
      "",
    ].join("\n"),
  );
  writeFile(
    root,
    "apps/server/src/domains/documents/request-meta.ts",
    'import { v4 } from "uuid";\nexport const meta = () => ({ request_id: v4() });\n',
  );
  assertOk(check(root, { patch: true }));
});

test("every route rejects product files outside the capability catalog", (t) => {
  const root = createRepo(t, { spec: { reuse: buildReuse({ stage: "ready" }) } });
  writeFile(root, HISTORY_FILE, "export const recordSourceVersion = () => true;\n");
  writeFile(root, PLAIN_FILE, `${SOURCE_FILES[PLAIN_FILE]}export const feature = 1;\n`);
  const spec = check(root, { specPath: SPEC });
  assertError(spec, `${HISTORY_FILE} ${UNOWNED}`);
  assert.ok(!spec.errors.some((error) => error.includes(`${PLAIN_FILE} ${UNOWNED}`)));
  const checkRoute = runCli(root, [], ciRoute("feat: 证据记录"));
  assert.equal(checkRoute.result.route, "spec");
  assert.equal(checkRoute.result.selected_by, "baseline-ready");
  assertCliError(checkRoute, `${HISTORY_FILE} ${UNOWNED}`);
  const patch = runCli(root, [], ciRoute("fix: 记录源版本"));
  assert.equal(patch.result.route, "patch");
  assertCliError(patch, `${HISTORY_FILE} ${UNOWNED}`);
});

test("the patch route lists touched capabilities and the residual risk for human review", (t) => {
  const root = createRepo(t, { spec: { reuse: buildReuse({ stage: "ready" }) } });
  writeFile(root, PLAIN_FILE, `${SOURCE_FILES[PLAIN_FILE]}export const fixed = 1;\n`);
  writeFile(root, RETRIEVAL_FILE, `${SOURCE_FILES[RETRIEVAL_FILE]}export const fixed = 1;\n`);
  const patch = runCli(root, [], ciRoute("fix: 修复检索分页"));
  assertCliOk(patch);
  assert.deepEqual(patch.result.touched_capabilities.sort(), ["passage.retrieval", "server.util"]);
  assert.match(patch.result.residual_risks.join(), /人工核对 touched_capabilities/);
  const text = spawnSync(process.execPath, [SCRIPT, "--base", "base", "--patch"], {
    cwd: root,
    encoding: "utf8",
  });
  assert.match(text.stdout, /触及能力 .*passage\.retrieval/);
  assert.match(text.stdout, /残余风险 /);
  assert.deepEqual(check(root, { specPath: SPEC }).residual_risks, []);
  assert.match(fs.readFileSync(CI_WORKFLOW, "utf8"), /types: \[[^\]]*\bedited\b[^\]]*\]/);
  assert.match(
    fs.readFileSync(CI_WORKFLOW, "utf8"),
    /touched_capabilities[\s\S]*GITHUB_STEP_SUMMARY/,
  );
});

test("a product file under a registered protected path passes the spec route", (t) => {
  const root = createRepo(t, {
    catalog: catalogWith("passage.retrieval", "apps/server/src/domains/history"),
    spec: { reuse: buildReuse({ stage: "ready" }) },
  });
  writeFile(root, HISTORY_FILE, "export const recordSourceVersion = () => true;\n");
  const result = check(root, { specPath: SPEC });
  assertOk(result);
  assert.deepEqual(result.changes.protected, [{ file: HISTORY_FILE, id: "passage.retrieval" }]);
});

test("unstaged, staged, committed and untracked changes are all inspected", (t) => {
  const root = createRepo(t);
  writeFile(root, RETRIEVAL_FILE, `${SOURCE_FILES[RETRIEVAL_FILE]}export const committed = 1;\n`);
  commitAll(root, "committed change");
  writeFile(root, WATCHER_FILE, `${SOURCE_FILES[WATCHER_FILE]}export const staged = 1;\n`);
  git(root, "add", WATCHER_FILE);
  writeFile(root, IDENTITY_FILE, `${SOURCE_FILES[IDENTITY_FILE]}export const unstaged = 1;\n`);
  const untracked = "apps/server/src/domains/passages/untracked.ts";
  writeFile(root, untracked, "export const untracked = 1;\n");

  const result = check(root);
  for (const file of [RETRIEVAL_FILE, WATCHER_FILE, IDENTITY_FILE, untracked]) {
    assertError(result, `${file} 受 `);
  }
  assert.deepEqual(
    result.changes.protected.map((item) => item.file).sort(),
    [IDENTITY_FILE, RETRIEVAL_FILE, untracked, WATCHER_FILE].sort(),
  );
});

test("an unreadable baseline fails closed", (t) => {
  const root = createRepo(t);
  assertError(check(root, { base: "origin/main" }), "Git rev-parse 读取失败");
  assertError(check(root, { base: "empty" }), "Git show 读取失败");
  assertError(check(root, { base: "--all" }), "Git 基线无效");
});

test("REUSE_PATCH=1 passes an ordinary patch, a preflight spec blocks protected code", (t) => {
  const root = createRepo(t);
  writeFile(root, PLAIN_FILE, `${SOURCE_FILES[PLAIN_FILE]}export const fixed = 1;\n`);
  writeFile(root, RETRIEVAL_FILE, `${SOURCE_FILES[RETRIEVAL_FILE]}export const fixed = 1;\n`);

  const unrouted = runCli(root, []);
  assert.equal(unrouted.status, 1);
  assert.ok(unrouted.result.errors.some((error) => error.includes("受 passage.retrieval 保护")));

  const viaEnv = runCli(root, [], { REUSE_PATCH: "1" });
  assert.equal(viaEnv.status, 0, viaEnv.result.errors.join("\n"));
  assert.equal(viaEnv.result.route, "patch");
  assert.equal(runCli(root, ["--patch"]).status, 0);

  const conflict = runCli(root, [], { REUSE_PATCH: "1", REUSE_SPEC: SPEC });
  assert.equal(conflict.status, 1);
  assert.ok(conflict.result.errors.some((error) => error.includes("--patch 与")));

  const preflight = runCli(root, [], { REUSE_SPEC: SPEC });
  assert.equal(preflight.status, 1);
  assert.ok(
    preflight.result.errors.includes(`${RETRIEVAL_FILE} 切片尚未获准开工，禁止产品代码变更`),
    preflight.result.errors.join("\n"),
  );

  const ready = runCli(root, ["--spec", SPEC, "--ready"]);
  assert.equal(ready.status, 1);
  assert.equal(ready.result.ready, false);
});

test("a release-please patch bump keeps the same major.minor spec usable", (t) => {
  const root = createRepo(t);
  writeFile(root, "package.json", JSON.stringify({ name: "fixture", version: "3.6.3" }, null, 2));
  writeFile(root, "CHANGELOG.md", "## 3.6.3\n");
  assertOk(check(root));

  commitAll(root, "chore: release 3.6.3");
  git(root, "tag", "-f", "base");
  writeFile(root, PLAIN_FILE, `${SOURCE_FILES[PLAIN_FILE]}export const later = 1;\n`);
  const afterRelease = check(root, { patch: true });
  assertOk(afterRelease);
  assert.deepEqual(afterRelease.active_specs, [SPEC]);
});

test("the catalog must be refreshed once the base moves to a new minor line", (t) => {
  const root = createRepo(t, { version: "3.7.0", specFile: "docs/releases/v3.8.md" });
  assertError(check(root), "同属一个 major.minor");

  const frozen = createRepo(t, { version: "3.7.0" });
  const result = check(frozen);
  assertOk(result);
  assert.deepEqual(result.active_specs, []);
});

test("CI routes fix, dependency and release-please titles to patch, the rest to spec/check", (t) => {
  const titles = {
    "fix: 修复检索分页": "1",
    "fix(server): 修复检索分页 (#160)": "1",
    "chore(deps): bump vite from 6.1.0 to 6.2.0": "1",
    "build(deps): bump chokidar from 4.0.1 to 4.0.3": "1",
    "chore(main): release 3.6.3": "1",
    "feat: 证据记录": "0",
    "fix!: 改变检索语义": "0",
    "chore: 整理脚本": "0",
    "docs: 更新说明": "0",
  };
  for (const [title, patch] of Object.entries(titles)) {
    assert.equal(ciRoute(title).REUSE_PATCH, patch, title);
  }

  const root = createRepo(t);
  writeFile(root, PLAIN_FILE, `${SOURCE_FILES[PLAIN_FILE]}export const fixed = 1;\n`);
  writeFile(root, RETRIEVAL_FILE, `${SOURCE_FILES[RETRIEVAL_FILE]}export const fixed = 1;\n`);
  const patch = runCli(root, [], ciRoute("fix(server): 修复检索分页"));
  assertCliOk(patch);
  assert.equal(patch.result.route, "patch");
  assert.deepEqual(patch.result.active_specs, [SPEC]);
});

test("a release-please bump of package.json, CHANGELOG and manifest passes the patch route", (t) => {
  const catalog = buildCatalog();
  catalog.capabilities
    .find((item) => item.id === "command.audit")
    .protected_paths.push("package.json");
  const root = createRepo(t, { catalog });
  writeFile(root, "package.json", JSON.stringify({ name: "fixture", version: "3.6.3" }, null, 2));
  writeFile(root, "CHANGELOG.md", "## 3.6.3\n\n### Bug Fixes\n");
  writeFile(root, ".release-please-manifest.json", JSON.stringify({ ".": "3.6.3" }, null, 2));

  const release = runCli(root, [], ciRoute("chore(main): release 3.6.3"));
  assertCliOk(release);
  assert.equal(release.result.route, "patch");
  assert.deepEqual(
    release.result.changes.protected.map((item) => item.file),
    ["package.json"],
  );
  assertCliError(runCli(root, [], ciRoute("chore: release 3.6.3")), "受 command.audit 保护");
});

test("a gated spec stops the patch route from adding product files", (t) => {
  const root = createRepo(t);
  writeFile(root, F1_FILE, "export const recordSourceVersion = () => true;\n");
  writeFile(root, SHARED_FILE, "export const evidenceFields = [];\n");
  writeFile(root, RETRIEVAL_FILE, `${SOURCE_FILES[RETRIEVAL_FILE]}export const fixed = 1;\n`);
  const preflight = runCli(root, [], ciRoute("fix: 记录源版本"));
  assertCliError(preflight, `${F1_FILE} 是新增产品文件，${SPEC} 尚未获准开工`);
  assertCliError(preflight, `${SHARED_FILE} 是新增产品文件`);
  assert.ok(!preflight.result.errors.some((error) => error.includes(RETRIEVAL_FILE)));

  const blocked = createRepo(t, {
    spec: { reuse: buildReuse({ stage: "ready", blockers: ["存储权威待裁决"] }) },
  });
  writeFile(blocked, F1_FILE, "export const recordSourceVersion = () => true;\n");
  assertCliError(runCli(blocked, [], ciRoute("fix: 记录源版本")), `${F1_FILE} 是新增产品文件`);

  const ready = createRepo(t, {
    catalog: catalogWith("passage.retrieval", "apps/server/src/domains/evidence"),
    spec: { reuse: buildReuse({ stage: "ready" }) },
  });
  writeFile(ready, F1_FILE, "export const recordSourceVersion = () => true;\n");
  assertCliOk(runCli(ready, [], ciRoute("fix: 记录源版本")));
});

test("the check route cannot change product code while a spec is gated", (t) => {
  const root = createRepo(t);
  writeFile(root, PLAIN_FILE, `${SOURCE_FILES[PLAIN_FILE]}export const feature = 1;\n`);
  writeFile(root, "docs/notes.md", "# 说明\n");
  const blocked = runCli(root, [], ciRoute("feat: 证据记录"));
  assertCliError(blocked, `${PLAIN_FILE} 是产品代码，${SPEC} 尚未获准开工，请选择补丁路线`);
  assert.equal(blocked.result.route, "check");

  git(root, "checkout", "--", PLAIN_FILE);
  assertCliOk(runCli(root, [], ciRoute("docs: 更新说明")));

  const ready = createRepo(t, { spec: { reuse: buildReuse({ stage: "ready" }) } });
  writeFile(
    ready,
    "docs/releases/v3.8.md",
    specMarkdown({ reuse: buildReuse({ stage: "ready" }) }),
  );
  commitAll(ready, "authorize v3.8");
  git(ready, "tag", "-f", "base");
  writeFile(ready, PLAIN_FILE, `${SOURCE_FILES[PLAIN_FILE]}export const feature = 1;\n`);
  const unrouted = runCli(ready, [], ciRoute("feat: 证据记录"));
  assert.equal(unrouted.result.route, "check");
  assertCliError(unrouted, `${PLAIN_FILE} 受 server.util 保护，请用 --spec 选择切片`);
  assert.ok(!unrouted.result.errors.some((error) => error.includes("尚未获准开工")));
});

test("a single spec authorized at the base is selected when the change has no spec edits", (t) => {
  const root = createRepo(t, { spec: { reuse: buildReuse({ stage: "ready" }) } });
  writeFile(root, RETRIEVAL_FILE, `${SOURCE_FILES[RETRIEVAL_FILE]}export const feature = 1;\n`);
  const feature = runCli(root, [], ciRoute("feat: 检索证据回查"));
  assertCliOk(feature);
  assert.equal(feature.result.route, "spec");
  assert.equal(feature.result.spec, SPEC);
  assert.equal(feature.result.selected_by, "baseline-ready");
  assert.match(runCliText(root), /route=spec selected_by=baseline-ready/);

  // Editing the spec in the same change keeps the existing route selection.
  writeFile(root, SPEC, specMarkdown({ reuse: buildReuse({ stage: "ready", next: "补说明" }) }));
  const edited = check(root);
  assert.equal(edited.selected_by, undefined);

  const gated = createRepo(t, { spec: { reuse: buildReuse({ stage: "ready" }) } });
  writeFile(gated, "docs/releases/v3.8.md", specMarkdown());
  commitAll(gated, "draft v3.8");
  git(gated, "tag", "-f", "base");
  writeFile(gated, RETRIEVAL_FILE, `${SOURCE_FILES[RETRIEVAL_FILE]}export const feature = 1;\n`);
  const withGated = check(gated);
  assert.equal(withGated.route, "check");
  assert.equal(withGated.selected_by, undefined);
  assertError(withGated, "尚未获准开工");
});

test("product code needs the spec authorized at the base commit, not in the same change", (t) => {
  const root = createRepo(t);
  writeFile(root, SPEC, specMarkdown({ reuse: buildReuse({ stage: "ready" }) }));
  writeFile(root, RETRIEVAL_FILE, `${SOURCE_FILES[RETRIEVAL_FILE]}export const feature = 1;\n`);
  assertError(
    check(root, { specPath: SPEC }),
    `${RETRIEVAL_FILE} 切片 ${SPEC} 在基线提交中尚未获准开工，开工授权须先单独合入 main`,
  );
  assertCliError(runCli(root, [], ciRoute("feat: 证据记录")), "在基线提交中尚未获准开工");

  commitAll(root, "docs: 授权 v3.7");
  git(root, "tag", "-f", "base");
  writeFile(root, RETRIEVAL_FILE, `${SOURCE_FILES[RETRIEVAL_FILE]}export const feature = 2;\n`);
  assertOk(check(root, { specPath: SPEC }));
});

test("the same change cannot reopen stage or blockers of an authorized spec", (t) => {
  const root = createRepo(t, { spec: { reuse: buildReuse({ stage: "ready" }) } });
  writeFile(root, RETRIEVAL_FILE, `${SOURCE_FILES[RETRIEVAL_FILE]}export const feature = 1;\n`);
  const blocked = buildReuse({ stage: "ready", blockers: ["存储权威待裁决"] });
  for (const reuse of [blocked, buildReuse()]) {
    writeFile(root, SPEC, specMarkdown({ reuse }));
    assertError(check(root, { specPath: SPEC }), `${RETRIEVAL_FILE} 切片尚未获准开工`);
  }
  writeFile(
    root,
    SPEC,
    specMarkdown({ reuse: buildReuse({ stage: "ready", next: "只改说明文字" }) }),
  );
  assertOk(check(root, { specPath: SPEC }));
});

test("a new ready spec cannot land beside a gated spec in one change", (t) => {
  const next = "docs/releases/v3.8.md";
  const root = createRepo(t);
  writeFile(root, next, specMarkdown({ reuse: buildReuse({ stage: "ready" }) }));
  const docsOnly = check(root);
  assertError(docsOnly, `新增 ready 切片 ${next} 与尚未获准开工的 ${SPEC} 同在一次改动`);
  writeFile(root, RETRIEVAL_FILE, `${SOURCE_FILES[RETRIEVAL_FILE]}export const feature = 1;\n`);
  const withCode = check(root);
  assert.equal(withCode.route, "spec");
  assertError(withCode, `${RETRIEVAL_FILE} 切片 ${next} 不在基线提交中`);

  const authorized = createRepo(t, { spec: { reuse: buildReuse({ stage: "ready" }) } });
  writeFile(authorized, next, specMarkdown({ reuse: buildReuse({ stage: "ready" }) }));
  assertOk(check(authorized));
});

test("staged-only changes are read from the index", (t) => {
  const root = createRepo(t, { spec: { reuse: buildReuse({ stage: "ready" }) } });
  writeFile(root, PLAIN_FILE, 'import fs from "node:fs";\nfs.watch(".", () => {});\n');
  git(root, "add", PLAIN_FILE);
  writeFile(root, PLAIN_FILE, SOURCE_FILES[PLAIN_FILE]);
  writeFile(root, HISTORY_FILE, "export const store = () => true;\n");
  git(root, "add", HISTORY_FILE);
  fs.unlinkSync(path.join(root, HISTORY_FILE));
  const result = check(root, { patch: true });
  assertError(result, `第二个 watcher ${PLAIN_FILE}`);
  assertError(result, `${HISTORY_FILE} ${UNOWNED}`);

  const clean = createRepo(t, { spec: { reuse: buildReuse({ stage: "ready" }) } });
  writeFile(clean, PLAIN_FILE, `${SOURCE_FILES[PLAIN_FILE]}export const fixed = 1;\n`);
  git(clean, "add", PLAIN_FILE);
  writeFile(clean, PLAIN_FILE, 'import fs from "node:fs";\nfs.watch(".", () => {});\n');
  git(clean, "add", PLAIN_FILE);
  writeFile(clean, PLAIN_FILE, SOURCE_FILES[PLAIN_FILE]);
  assertError(check(clean, { patch: true }), `第二个 watcher ${PLAIN_FILE}`);
  git(clean, "add", PLAIN_FILE);
  assertOk(check(clean, { patch: true }));
});

test("partially staged files are checked from the working tree and listed as a residual risk", (t) => {
  const root = createRepo(t, { spec: { reuse: buildReuse({ stage: "ready" }) } });
  writeFile(root, PLAIN_FILE, 'import fs from "node:fs";\nfs.watch(".", () => {});\n');
  git(root, "add", PLAIN_FILE);
  writeFile(root, PLAIN_FILE, `${SOURCE_FILES[PLAIN_FILE]}export const fixed = 1;\n`);
  const partial = check(root, { patch: true });
  assertOk(partial);
  assert.ok(
    partial.residual_risks.some((risk) => risk.startsWith(`${PLAIN_FILE} 在索引与工作区都有改动`)),
  );
  assert.ok(check(root).residual_risks.some((risk) => risk.includes("实际提交内容可能不同")));

  git(root, "add", PLAIN_FILE);
  assert.ok(!check(root, { patch: true }).residual_risks.some((risk) => risk.includes(PLAIN_FILE)));

  // Committed on the branch and edited again in the working tree: the index matches HEAD.
  commitAll(root, "branch fix");
  writeFile(root, PLAIN_FILE, `${SOURCE_FILES[PLAIN_FILE]}export const again = 1;\n`);
  const edited = check(root, { patch: true });
  assert.ok(edited.changes.protected.some((item) => item.file === PLAIN_FILE));
  assert.ok(!edited.residual_risks.some((risk) => risk.includes(PLAIN_FILE)));

  // Staged on top of that commit and edited once more is partial again.
  git(root, "add", PLAIN_FILE);
  writeFile(root, PLAIN_FILE, `${SOURCE_FILES[PLAIN_FILE]}export const third = 1;\n`);
  assert.ok(
    check(root, { patch: true }).residual_risks.some((risk) =>
      risk.startsWith(`${PLAIN_FILE} 在索引与工作区都有改动`),
    ),
  );
});

test("acceptance catalog regressions expand capability tests and counts come from the gate", (t) => {
  const regression = "目录回归：检索与同步 \x60passage.retrieval\x60 \x60source.sync\x60";
  const root = createRepo(t, { spec: { acceptance: [regression, "", ...DEFAULT_ACCEPTANCE] } });
  const result = check(root);
  assertOk(result);
  assert.deepEqual(result.acceptance_capabilities, ["passage.retrieval", "source.sync"]);
  assert.deepEqual(result.acceptance_tests.sort(), [
    "apps/server/test/retrieval.test.ts",
    "apps/server/test/watcher.test.ts",
  ]);
  assert.equal(result.acceptance_count, DEFAULT_ACCEPTANCE.length);
  assert.deepEqual(result.capability_counts, {
    catalog: CAPABILITIES.length,
    required: 3,
    closure: 3,
    declared_only: 0,
  });
  assert.match(runCliText(root), /能力目录 5 项，必核 3 项（需求映射与闭包 3 项，主动声明 0 项）/);

  for (const [line, fragment] of [
    ["目录回归：\x60passage.missing\x60", "验收目录回归引用未知能力 passage.missing"],
    ["目录回归：\x60source.sync\x60 \x60source.sync\x60", "验收目录回归含重复能力"],
  ]) {
    writeFile(root, SPEC, specMarkdown({ acceptance: [line, "", ...DEFAULT_ACCEPTANCE] }));
    assertError(check(root), fragment);
  }

  const excluded = buildReuse({
    affected_capabilities: [
      ...buildReuse().affected_capabilities,
      { id: "command.audit", mode: "exclude", reason: "本版不触及审计" },
    ],
  });
  const acceptance = ["目录回归：\x60command.audit\x60", "", ...DEFAULT_ACCEPTANCE];
  writeFile(root, SPEC, specMarkdown({ reuse: excluded, acceptance }));
  assertError(check(root), "验收目录回归引用已排除能力 command.audit");
  writeFile(
    root,
    SPEC,
    specMarkdown({ reuse: excluded, acceptance: [regression, "", ...DEFAULT_ACCEPTANCE] }),
  );
  assertOk(check(root));
});

test("documents-domain IDs with an explicit non-document target are not reported", (t) => {
  const file = "apps/server/src/domains/documents/jobs.ts";
  const root = createRepo(t, {
    catalog: catalogWith("source.identity", file),
    spec: { reuse: buildReuse({ stage: "ready" }) },
  });
  writeFile(
    root,
    file,
    [
      'import { randomUUID } from "node:crypto";',
      'import { v4 } from "uuid";',
      "export const jobId = randomUUID();",
      "export const meta = () => ({ runId: v4(), session_id: v4(), tokenId: randomUUID() });",
      "export const correlationId = v4();",
      "",
    ].join("\n"),
  );
  assertOk(check(root, { patch: true }));

  writeFile(
    root,
    file,
    'import { v4 } from "uuid";\nexport const id = v4();\nexport const next = () => v4();\n',
  );
  assertError(check(root, { patch: true }), `新的文档 ID 生成位置 ${file}`);
});

test("D sources are hash-checked with D_ROOT and stay unverified without it", (t) => {
  const dFile = "06-数据结构/存储 边界.md";
  const body = "# 06 存储边界\n";
  const source = `D:${dFile}@sha256:${sha256(body)}`;
  const dRoot = createDRoot(t, { [dFile]: body });
  const root = createRepo(t, {
    spec: { derivation: derivationWithSource(source), reuse: buildReuse({ stage: "ready" }) },
  });

  const unverified = check(root);
  assertOk(unverified);
  assert.deepEqual(unverified.unverified_external_sources, [source]);
  assert.deepEqual(unverified.d_sources, {
    status: "unverified",
    total: 1,
    uncommitted: [],
    mismatch: [],
  });
  assert.equal(unverified.ready, false);
  assertError(check(root, { ready: true }), `未核验 D 来源 ${source}`);

  const verified = check(root, { dRoot, ready: true });
  assertOk(verified);
  assert.equal(verified.ready, true);
  assert.deepEqual(verified.d_sources, {
    status: "verified",
    total: 1,
    uncommitted: [],
    mismatch: [],
  });
  const viaEnv = runCli(root, ["--spec", SPEC, "--ready"], { D_ROOT: dRoot });
  assertCliOk(viaEnv);
  assert.equal(viaEnv.result.ready, true);

  // The D working tree does not count, only the committed file on D's origin/main.
  writeFile(dRoot, dFile, "# 06 存储边界（已改）\n");
  assert.equal(check(root, { dRoot, ready: true }).ready, true);

  const hash = sha256(body);
  const cases = [
    [`D:../outside.md@sha256:${hash}`, "非法D 来源相对路径 ../outside.md"],
    [`D:/etc/passwd@sha256:${hash}`, "非法D 来源相对路径 /etc/passwd"],
    [`D:${dFile}`, "D 来源格式必须为"],
    [`D:${dFile}@sha256:${hash.toUpperCase()}`, "D 来源格式必须为"],
  ];
  for (const [badSource, fragment] of cases) {
    writeFile(root, SPEC, specMarkdown({ derivation: derivationWithSource(badSource) }));
    assertError(check(root), fragment);
  }
});

test("D sources are hashed from D's origin/main and reported as status, never as errors", (t) => {
  const dFile = "01-需求/需求清单.md";
  const committed = "# 需求清单\n";
  const edited = "# 需求清单（本地未提交）\n";
  const dRoot = createDRoot(t, { [dFile]: committed });
  const sourceOf = (body) => `D:${dFile}@sha256:${sha256(body)}`;
  const specWith = (source) =>
    specMarkdown({
      derivation: derivationWithSource(source),
      reuse: buildReuse({ stage: "ready" }),
    });
  const root = createRepo(t, {
    spec: {
      derivation: derivationWithSource(sourceOf(committed)),
      reuse: buildReuse({ stage: "ready" }),
    },
  });
  const ok = check(root, { dRoot, ready: true });
  assertOk(ok);
  assert.equal(ok.ready, true);
  assert.deepEqual(ok.d_sources, { status: "verified", total: 1, uncommitted: [], mismatch: [] });

  // The hash matches only an uncommitted edit, origin/main still holds the old content.
  writeFile(dRoot, dFile, edited);
  writeFile(root, SPEC, specWith(sourceOf(edited)));
  const worktreeOnly = check(root, { dRoot });
  assertOk(worktreeOnly);
  assert.equal(worktreeOnly.ready, false);
  assert.deepEqual(worktreeOnly.d_sources, {
    status: "mismatch",
    total: 1,
    uncommitted: [],
    mismatch: [dFile],
  });
  assertError(
    check(root, { dRoot, ready: true }),
    `D 来源与 D 的 origin/main 不一致 ${dFile}，须先提交并推送到 D 的 main`,
  );

  // Committed locally but not on origin/main yet.
  const newFile = "01-需求/新增.md";
  writeFile(dRoot, newFile, committed);
  commitAll(dRoot, "local only");
  writeFile(root, SPEC, specWith(`D:${newFile}@sha256:${sha256(committed)}`));
  const missing = check(root, { dRoot });
  assertOk(missing);
  assert.deepEqual(missing.d_sources, {
    status: "uncommitted",
    total: 1,
    uncommitted: [newFile],
    mismatch: [],
  });
  assertError(
    check(root, { dRoot, ready: true }),
    `D 来源未提交 ${newFile}，须先提交并推送到 D 的 main`,
  );

  // A D_ROOT that is not a Git repo cannot supply committed content.
  const plain = fs.mkdtempSync(path.join(os.tmpdir(), "cheeses-d-plain-"));
  t.after(() => fs.rmSync(plain, { recursive: true, force: true }));
  writeFile(plain, dFile, committed);
  writeFile(root, SPEC, specWith(sourceOf(committed)));
  const notGit = check(root, { dRoot: plain });
  assertOk(notGit);
  assert.deepEqual(notGit.d_sources.uncommitted, [dFile]);
});

const WEB_FILE = "apps/web/src/features/search/evidence.ts";
const PREVIEW = { required: true, tag: "preview/v3.7-approved" };
const AC_FILE = "docs/contracts/01-需求与黄金剧本.md";
const UI_FILE = "docs/contracts/07-交互动作与接口视觉.md";
const AC_ROW = "| AC-R3-01 | 检索原段 | 显示证据 | 失效时提示重查 |\n";
const UI_ROW = "| UI-R3-01 | AC-R3-01 | 搜索右栏 | 展开 | 显示证据组 |\n";
const INDEX_ROW = "| UI-R3-01 | 展开证据 | 浅深两图 |\n";
const CONFIRMATION = "docs/reviews/v3.7-确认包.md";
const PREVIEW_BLOCKER = "证据区预览待本人确认";
const CONFIRMATIONS = [{ blocker: PREVIEW_BLOCKER, package: CONFIRMATION }];
const CONFIRMATION_HEADINGS = [
  "这一版解决什么",
  "交付的能力",
  "你会在哪里看到",
  "预览元素对照",
  "你需要判断的内容",
  "流程位置",
];

function confirmationPackage(headings = CONFIRMATION_HEADINGS, empty = "") {
  const section = (heading) => `\n## ${heading}\n\n${heading === empty ? "" : "核对原段证据"}`;
  return ["# v3.7 本人确认包", ...headings.map(section), ""].join("\n");
}

function indexedPackage(index = INDEX_ROW) {
  return confirmationPackage().replace("## 预览元素对照", `## 预览元素对照\n${index}`);
}

function unsignedRepo(t) {
  const root = createRepo(t, {
    catalog: catalogWith("passage.retrieval", "apps/web/src/features/search"),
    spec: {
      reuse: buildReuse({
        stage: "ready",
        blockers: [PREVIEW_BLOCKER],
        preview: PREVIEW,
        design_requirements: ["R3"],
        confirmations: CONFIRMATIONS,
      }),
    },
  });
  fs.appendFileSync(path.join(root, AC_FILE), AC_ROW);
  writeFile(root, UI_FILE, UI_ROW);
  writeFile(root, CONFIRMATION, indexedPackage());
  writeFile(root, WEB_FILE, "export const evidence = [];\n");
  commitAll(root, "web fixture");
  git(root, "tag", "-f", "base");
  return root;
}

test("an unsigned preview blocks apps/web/src on every route, even with a branch tag", (t) => {
  const root = unsignedRepo(t);
  writeFile(root, WEB_FILE, "export const evidence = [1];\n");
  commitAll(root, "web change");
  git(root, "tag", PREVIEW.tag, "HEAD");
  const blocked =
    "preview/v3.7-approved 未签收，预览签收并写入 preview.signed 前不能改动 apps/web/src";
  const specRoute = check(root);
  assertError(specRoute, blocked);
  assert.equal(specRoute.preview.tag_on_branch, true);
  assert.equal(specRoute.preview.signed_verified, false);
  assertCliError(runCli(root, [], ciRoute("fix: 修正证据区文案")), blocked);
  assertCliError(runCli(root, [], ciRoute("feat: x")), blocked);

  // Server code is outside the preview hold, the gated spec still stops it on the check route.
  git(root, "reset", "-q", "--hard", "base");
  writeFile(root, RETRIEVAL_FILE, `${SOURCE_FILES[RETRIEVAL_FILE]}export const fix = 1;\n`);
  const server = runCli(root, [], ciRoute("fix: 修正检索"));
  assertCliOk(server);
});

test("deleting the preview blocker without a signature fails on every route", (t) => {
  const root = unsignedRepo(t);
  // Blocker and package both removed: the unsigned preview still needs a package.
  writeFile(root, SPEC, specMarkdown({ reuse: buildReuse({ stage: "ready", preview: PREVIEW }) }));
  const noPackage = "preview.required=true 且未签收，须在 confirmations 登记确认包";
  assertCliError(runCli(root, [], ciRoute("docs(v3.7): 签收预览")), noPackage);
  assertCliError(runCli(root, []), noPackage);

  // Only the blocker removed: the package now points at a blocker that is gone.
  const reuse = buildReuse({ stage: "ready", preview: PREVIEW, confirmations: CONFIRMATIONS });
  writeFile(root, SPEC, specMarkdown({ reuse }));
  const stale = `confirmations.blocker 不在 blockers 中 ${PREVIEW_BLOCKER}`;
  assertCliError(runCli(root, [], ciRoute("docs(v3.7): 签收预览")), stale);
  assertCliError(runCli(root, []), stale);

  // With the blocker kept, --ready names the missing signature.
  git(root, "checkout", "--", SPEC);
  const ready = check(root, { ready: true });
  assertError(ready, "预览未签收，缺少核对通过的 preview.signed（preview/v3.7-approved）");
  assert.equal(ready.ready, false);
});

test("preview.tag must follow the spec file version", (t) => {
  const root = createRepo(t);
  writeFile(
    root,
    SPEC,
    specMarkdown({
      reuse: buildReuse({ preview: { required: true, tag: "preview/m25r2-approved" } }),
    }),
  );
  assertError(check(root), "reuse-check preview.tag 必须为 preview/v3.7-approved");
  writeFile(
    root,
    SPEC,
    specMarkdown({ reuse: buildReuse({ preview: { required: "yes", tag: PREVIEW.tag } }) }),
  );
  assertError(check(root), "reuse-check preview.required 必须为布尔值");
  writeFile(root, SPEC, specMarkdown());
  assert.deepEqual(check(root).preview, {
    required: false,
    tag: PREVIEW.tag,
    signed_verified: false,
    tag_on_branch: false,
  });
});

test("confirmation packages are required by an unsigned preview and by wording, with full sections", (t) => {
  const root = createRepo(t);
  const reuseWith = (fields) => specMarkdown({ reuse: buildReuse(fields) });

  // An unsigned required preview needs a package whatever the blocker says.
  writeFile(root, SPEC, reuseWith({ blockers: ["等待排期"], preview: PREVIEW }));
  assertError(check(root), "preview.required=true 且未签收，须在 confirmations 登记确认包");

  for (const word of ["本人", "用户", "确认", "签收"]) {
    const blocker = `截图待${word}后放行`;
    writeFile(root, SPEC, reuseWith({ blockers: [blocker] }));
    assertError(check(root), `需要本人确认的 blocker 缺少确认包 ${blocker}`);
  }

  writeFile(root, SPEC, reuseWith({ blockers: [PREVIEW_BLOCKER], confirmations: CONFIRMATIONS }));
  assertError(check(root), CONFIRMATION);
  writeFile(
    root,
    CONFIRMATION,
    confirmationPackage(CONFIRMATION_HEADINGS.filter((h) => h !== "预览元素对照")),
  );
  assertError(check(root), `确认包 ${CONFIRMATION} 缺少二级标题 预览元素对照`);
  writeFile(root, CONFIRMATION, confirmationPackage(CONFIRMATION_HEADINGS, "流程位置"));
  assertError(check(root), `确认包 ${CONFIRMATION} 二级标题 流程位置 下没有正文`);

  writeFile(root, CONFIRMATION, confirmationPackage());
  const complete = check(root);
  assertOk(complete);
  assert.deepEqual(complete.confirmations, CONFIRMATIONS);

  const stale = [{ blocker: "已删除的 blocker", package: CONFIRMATION }];
  writeFile(
    root,
    SPEC,
    reuseWith({ blockers: [PREVIEW_BLOCKER], confirmations: [...CONFIRMATIONS, ...stale] }),
  );
  assertError(check(root), "confirmations.blocker 不在 blockers 中 已删除的 blocker");

  const misplaced = [{ blocker: PREVIEW_BLOCKER, package: "docs/reviews/v3.6-确认包.md" }];
  writeFile(root, SPEC, reuseWith({ blockers: [PREVIEW_BLOCKER], confirmations: misplaced }));
  assertError(check(root), "确认包路径必须为 docs/reviews/v3.7-确认包.md");

  writeFile(root, SPEC, reuseWith({ blockers: ["等待负责人排期"] }));
  assertOk(check(root));
});

test("CI checks preview signing only through the gate, with no PR label", () => {
  const ci = fs.readFileSync(CI_WORKFLOW, "utf8");
  for (const removed of [
    "preview-approved",
    "HAS_PREVIEW_LABEL",
    "label_required",
    "REUSE_PREVIEW_GATE",
  ]) {
    assert.equal(ci.includes(removed), false, `ci.yml still mentions ${removed}`);
  }
  assert.match(ci, /\.preview\.signed_verified/);
});

// Sign the preview on a branch commit, then land the spec with preview.signed on main, as the
// approval PR would after a squash merge. The tagged commit stays off main.
function signedRepo(t) {
  const root = unsignedRepo(t);
  git(root, "switch", "-q", "-c", "approval");
  writeFile(root, "docs/reviews/preview.md", "签收截图\n");
  commitAll(root, "preview");
  git(root, "tag", PREVIEW.tag);
  const signed = git(root, "rev-parse", "HEAD").trim();
  git(root, "switch", "-q", "main");
  fs.unlinkSync(path.join(root, CONFIRMATION));
  const reuse = buildReuse({
    stage: "ready",
    design_requirements: ["R3"],
    preview: { ...PREVIEW, signed },
  });
  writeFile(root, SPEC, specMarkdown({ reuse }));
  commitAll(root, "sign preview");
  git(root, "tag", "-f", "base");
  return { root, signed, reuse };
}

test("a signed preview lets any later branch change apps/web/src without its own tag", (t) => {
  const { root, signed } = signedRepo(t);
  git(root, "switch", "-q", "-c", "w1");
  writeFile(root, WEB_FILE, "export const evidence = [1];\n");
  commitAll(root, "w1 web change");
  const w1 = check(root, { ready: true });
  assertOk(w1);
  assert.equal(w1.ready, true);
  assert.deepEqual(w1.preview, {
    ...PREVIEW,
    signed,
    signed_verified: true,
    tag_on_branch: false,
  });
  assert.match(runCliText(root), new RegExp(`预览签收 preview/v3\\.7-approved 已签收 ${signed}`));
});

test("preview.signed fails when the tag is missing or names another commit", (t) => {
  const { root, signed, reuse } = signedRepo(t);
  git(root, "tag", "-d", PREVIEW.tag);
  const missing = check(root);
  assertError(
    missing,
    `预览签收标签 ${PREVIEW.tag} 在本地和 origin 都不存在，preview.signed ${signed} 无法核对`,
  );
  assert.equal(missing.preview.signed_verified, false);

  git(root, "tag", PREVIEW.tag, "empty");
  const other = git(root, "rev-parse", "empty").trim();
  assertError(
    check(root),
    `预览签收标签 ${PREVIEW.tag} 指向 ${other}，与 preview.signed ${signed} 不符`,
  );

  writeFile(
    root,
    SPEC,
    specMarkdown({ reuse: { ...reuse, preview: { ...PREVIEW, signed: "abc" } } }),
  );
  assertError(check(root), "reuse-check preview.signed 必须为标签指向的完整小写提交号");
});

const PAGE_FILE = "apps/web/src/features/search/EvidencePanel.tsx";
const PAGE_BODY = "export const EvidencePanel = () => null;\n";

test("a new page needs an active spec with a required and signed preview", (t) => {
  const catalog = catalogWith("passage.retrieval", "apps/web/src/features/search");
  const noSpec = createRepo(t, { version: "3.7.0", catalog });
  writeFile(noSpec, PAGE_FILE, PAGE_BODY);
  const missing = check(noSpec);
  assert.deepEqual(missing.active_specs, []);
  assertError(missing, `新增页面组件 ${PAGE_FILE} 缺少活跃规格，须先登记规格并完成预览签收`);
  assert.deepEqual(missing.pages.added, [PAGE_FILE]);

  const notRequired = createRepo(t, { catalog });
  writeFile(notRequired, PAGE_FILE, PAGE_BODY);
  assertError(
    check(notRequired),
    `新增页面组件 ${PAGE_FILE} 所属规格 ${SPEC} 未要求预览签收，须设 preview.required=true 并签收`,
  );

  const unsigned = unsignedRepo(t);
  writeFile(unsigned, PAGE_FILE, PAGE_BODY);
  const pending = runCli(unsigned, [], ciRoute("fix: 加证据面板"));
  assertCliError(
    pending,
    `新增页面组件 ${PAGE_FILE} 所属规格 ${SPEC} 的预览 ${PREVIEW.tag} 未签收`,
  );
  assert.equal(pending.result.pages.errors.length, 1);

  // Editing a page that already exists is not a new page.
  writeFile(unsigned, PAGE_FILE, PAGE_BODY);
  commitAll(unsigned, "page at base");
  git(unsigned, "tag", "-f", "base");
  writeFile(unsigned, PAGE_FILE, `${PAGE_BODY}export const more = 1;\n`);
  assert.deepEqual(check(unsigned).pages, { added: [], errors: [] });
});

test("a signed preview lets a W1 branch add a page", (t) => {
  const { root } = signedRepo(t);
  git(root, "switch", "-q", "-c", "w1");
  writeFile(root, PAGE_FILE, PAGE_BODY);
  const w1 = check(root);
  assertOk(w1);
  assert.deepEqual(w1.pages, { added: [PAGE_FILE], errors: [] });
});

test("a codex/vX.Y-preview branch may change apps/web/src only, and its PR never merges", (t) => {
  const root = unsignedRepo(t);
  git(root, "switch", "-q", "-c", "codex/v3.7-preview");
  writeFile(root, WEB_FILE, "export const evidence = [1];\n");
  writeFile(root, PAGE_FILE, PAGE_BODY);
  const preview = check(root);
  assertOk(preview);
  assert.equal(preview.route, "preview");
  assert.equal(preview.ready, false);
  assert.deepEqual(preview.pages, { added: [PAGE_FILE], errors: [] });
  // A fix: title does not turn the preview branch into the patch route.
  assertCliOk(runCli(root, [], ciRoute("fix: 证据区样稿")));

  const pullRequest =
    "样稿分支 codex/v3.7-preview 不可合入 main，签收后另开规格 PR 写入 preview.signed";
  assertCliError(runCli(root, [], { REUSE_PULL_REQUEST: "1" }), pullRequest);
  assertCliError(
    runCli(root, [], { ...ciRoute("fix: 证据区样稿"), REUSE_PULL_REQUEST: "1" }),
    pullRequest,
  );

  writeFile(root, RETRIEVAL_FILE, `${SOURCE_FILES[RETRIEVAL_FILE]}export const extra = 1;\n`);
  assertError(
    check(root),
    `${RETRIEVAL_FILE} 不在 apps/web/src，样稿分支只能改动前端，后端与共享包须在签收后施工`,
  );
  git(root, "checkout", "--", RETRIEVAL_FILE);
  writeFile(root, SHARED_FILE, "export const EvidenceRecordSchema = {};\n");
  assertError(check(root), `${SHARED_FILE} 新增 EvidenceRecordSchema，样稿分支不能新增表或 Schema`);
  fs.rmSync(path.join(root, SHARED_FILE));
  writeFile(root, WEB_FILE, 'export const evidence = "CREATE TABLE evidence_drafts (id TEXT)";\n');
  assertError(check(root), `${WEB_FILE} 新增 evidence_drafts，样稿分支不能新增表或 Schema`);
});

test("CI names the head branch and marks pull requests for the gate", () => {
  const ci = fs.readFileSync(CI_WORKFLOW, "utf8");
  assert.match(ci, /REUSE_BRANCH="\$\{GITHUB_HEAD_REF:-\$GITHUB_REF_NAME\}"/);
  assert.match(
    ci,
    /if \[\[ "\$GITHUB_EVENT_NAME" == pull_request \]\]; then\n\s+REUSE_PULL_REQUEST=1/,
  );
  assert.match(
    ci,
    /REUSE_BRANCH="\$REUSE_BRANCH" REUSE_PULL_REQUEST="\$REUSE_PULL_REQUEST" node scripts\/check-reuse\.mjs/,
  );
});

test("the preview branch must match an active, unsigned spec that requires a preview", (t) => {
  const root = unsignedRepo(t);
  git(root, "switch", "-q", "-c", "codex/v3.8-preview");
  writeFile(root, PAGE_FILE, PAGE_BODY);
  const mismatch = check(root);
  assertError(
    mismatch,
    "样稿分支 codex/v3.8-preview 的版本与活跃规格不一致，docs/releases/v3.8.md 不是活跃规格（活跃规格 docs/releases/v3.7.md）",
  );
  assert.equal(mismatch.route, "preview");

  const { root: signed } = signedRepo(t);
  git(signed, "switch", "-q", "-c", "codex/v3.7-preview");
  assertError(
    check(signed),
    `样稿分支 codex/v3.7-preview 只在 ${SPEC} 的 preview.required=true 且未签收时可用`,
  );
});

// The real hook against a fixture repo that carries the real gate scripts.
function hookRepo(t) {
  const root = unsignedRepo(t);
  fs.cpSync(path.dirname(SCRIPT), path.join(root, "scripts"), { recursive: true });
  commitAll(root, "gate scripts");
  git(root, "tag", "-f", "base");
  git(root, "update-ref", "refs/remotes/origin/main", "HEAD");
  const bin = fs.mkdtempSync(path.join(os.tmpdir(), "cheeses-prepush-bin-"));
  t.after(() => fs.rmSync(bin, { recursive: true, force: true }));
  writeFile(bin, "pnpm", "#!/bin/sh\nexit 0\n");
  fs.chmodSync(path.join(bin, "pnpm"), 0o755);
  const push = (branch) => {
    const head = git(root, "rev-parse", "HEAD").trim();
    return spawnSync("sh", [fileURLToPath(new URL("../.githooks/pre-push", import.meta.url))], {
      cwd: root,
      input: `refs/heads/${branch} ${head} refs/heads/${branch} ${"0".repeat(head.length)}\n`,
      encoding: "utf8",
      env: { ...process.env, PATH: `${bin}${path.delimiter}${process.env.PATH}` },
    });
  };
  return { root, push };
}

test("pre-push takes the page and preview branch decisions from check-reuse", (t) => {
  const { root, push } = hookRepo(t);
  git(root, "switch", "-q", "-c", "feat/page");
  writeFile(root, PAGE_FILE, PAGE_BODY);
  commitAll(root, "add page");
  git(root, "tag", PREVIEW.tag);
  const blocked = push("feat/page");
  assert.equal(blocked.status, 1, blocked.stdout + blocked.stderr);
  assert.match(blocked.stdout, /预览签收闸门/);
  assert.match(
    blocked.stdout,
    /EvidencePanel\.tsx 所属规格 docs\/releases\/v3\.7\.md 的预览 preview\/v3\.7-approved 未签收/,
  );
  git(root, "tag", "-d", PREVIEW.tag);

  git(root, "switch", "-q", "-c", "codex/v3.7-preview");
  const allowed = push("codex/v3.7-preview");
  assert.equal(allowed.status, 0, allowed.stdout + allowed.stderr);

  writeFile(root, RETRIEVAL_FILE, `${SOURCE_FILES[RETRIEVAL_FILE]}export const extra = 1;\n`);
  commitAll(root, "server change");
  const server = push("codex/v3.7-preview");
  assert.equal(server.status, 1, server.stdout + server.stderr);
  assert.match(server.stdout, /retrieval\.ts 不在 apps\/web\/src，样稿分支只能改动前端/);
});

test("pre-push blocks new pages when the reuse gate cannot run instead of accepting any tag", (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "cheeses-prepush-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const bin = path.join(root, "bin");
  writeFile(root, "bin/pnpm", "#!/bin/sh\nexit 0\n");
  fs.chmodSync(path.join(bin, "pnpm"), 0o755);
  const repo = path.join(root, "repo");
  git(root, "init", "-q", "-b", "main", repo);
  writeFile(repo, "README.md", "# fixture\n");
  writeFile(repo, "scripts/check-reuse.mjs", 'throw new Error("门禁坏了");\n');
  commitAll(repo, "base");
  git(repo, "update-ref", "refs/remotes/origin/main", "HEAD");
  git(repo, "switch", "-q", "-c", "feat/page");
  writeFile(
    repo,
    "apps/web/src/features/demo/DemoView.tsx",
    "export const DemoView = () => null;\n",
  );
  commitAll(repo, "add page");
  git(repo, "tag", "preview/demo-approved");
  const head = git(repo, "rev-parse", "HEAD").trim();
  const hook = fileURLToPath(new URL("../.githooks/pre-push", import.meta.url));
  const push = spawnSync("sh", [hook], {
    cwd: repo,
    input: `refs/heads/feat/page ${head} refs/heads/feat/page ${"0".repeat(head.length)}\n`,
    encoding: "utf8",
    env: { ...process.env, PATH: `${bin}${path.delimiter}${process.env.PATH}` },
  });
  assert.equal(push.status, 1, push.stdout + push.stderr);
  assert.match(push.stdout, /复用门禁运行失败，无法确认签收标签/);
  assert.match(push.stdout, /请先修好门禁/);
});

const previewRoute = { branch: "codex/v3.7-preview" };

function unsignedManifest(design_requirements) {
  return buildReuse({
    stage: "ready",
    blockers: [PREVIEW_BLOCKER],
    preview: PREVIEW,
    confirmations: CONFIRMATIONS,
    design_requirements,
  });
}

test("missing scope allows governance and ordinary fixes only, never a preview or ready", (t) => {
  const root = unsignedRepo(t);
  writeFile(root, SPEC, specMarkdown({ reuse: unsignedManifest(undefined) }));
  commitAll(root, "legacy unsigned spec");
  git(root, "tag", "-f", "base");
  const governance = check(root);
  assertOk(governance);
  assert.equal(governance.ready, false);
  assert.equal(governance.design.complete, false);
  assert.match(governance.design.missing.join(), /design_requirements/);
  assertError(check(root, { ready: true }), "设计不完整，先补01/07");
  assertError(check(root, previewRoute), "design_requirements");
  writeFile(root, RETRIEVAL_FILE, `${SOURCE_FILES[RETRIEVAL_FILE]}// patch\n`);
  assertOk(check(root, { patch: true }));
  writeFile(root, SPEC, specMarkdown({ reuse: buildReuse({ stage: "ready" }) }));
  assertError(check(root), "不能移除基线");
});

test("preview checks the selected scope, complete AC rows, UI references and every index", (t) => {
  const root = unsignedRepo(t);
  for (const scope of [[], ["R1"], ["R3", "R3"], [3], "R3"]) {
    writeFile(root, SPEC, specMarkdown({ reuse: unsignedManifest(scope) }));
    assertError(check(root, previewRoute), "design_requirements");
  }
  writeFile(root, SPEC, specMarkdown({ reuse: unsignedManifest(["R3"]) }));
  const original = fs.readFileSync(path.join(root, AC_FILE), "utf8");
  writeFile(root, WEB_FILE, "export const mock = true;\n");
  git(root, "switch", "-q", "-c", previewRoute.branch);
  for (const invalid of [
    "",
    AC_ROW + AC_ROW,
    AC_ROW.replace("显示证据", ""),
    AC_ROW.replace("显示证据", "待补"),
    `~~~\n${AC_ROW}~~~`,
  ]) {
    writeFile(root, AC_FILE, original.replace(AC_ROW, invalid));
    assertError(check(root, { patch: true }), AC_FILE);
  }
  writeFile(root, AC_FILE, original);
  for (const invalid of [
    "",
    UI_ROW + UI_ROW,
    UI_ROW.replace("搜索右栏", "TODO"),
    UI_ROW.replace("AC-R3-01", "AC-R3-02"),
    UI_ROW.replace("AC-R3-01", "AC-R3-01,AC-R3-01"),
    UI_ROW.replace("AC-R3-01", "AC-R3-01,AC-R1-01"),
  ]) {
    writeFile(root, UI_FILE, invalid);
    assertError(check(root), UI_FILE);
  }
  writeFile(root, UI_FILE, UI_ROW + UI_ROW.replace("UI-R3-01", "UI-R3-02"));
  assertError(check(root), "缺少确认包索引 UI-R3-02");
  writeFile(root, UI_FILE, UI_ROW);
  for (const invalid of [
    INDEX_ROW + INDEX_ROW,
    INDEX_ROW.replace("展开证据", "待定"),
    INDEX_ROW.replace("UI-R3-01", "UI-R3-99"),
  ]) {
    writeFile(root, CONFIRMATION, indexedPackage(invalid));
    assertError(check(root), CONFIRMATION);
  }
  writeFile(root, CONFIRMATION, indexedPackage().replace("核对原段证据", "正文待补"));
  assertError(check(root), "这一版解决什么 下没有正文");
});

test("design JSON returns only matching rows and tracks multiple ACs per interaction", (t) => {
  const root = unsignedRepo(t);
  fs.appendFileSync(
    path.join(root, AC_FILE),
    AC_ROW.replace("R3", "R1") + AC_ROW.replace("01", "02"),
  );
  for (const separator of [", ", "，"]) {
    writeFile(
      root,
      UI_FILE,
      `# 交互\n${UI_ROW.replace("AC-R3-01", `AC-R3-01${separator}AC-R3-02`)}`,
    );
    const cli = runCli(root, ["--spec", SPEC], { REUSE_BRANCH: previewRoute.branch });
    assertCliOk(cli);
    const { design } = cli.result;
    assert.equal(design.complete, true);
    assert.deepEqual(design.requirements, ["R3"]);
    assert.deepEqual(
      design.ac.map((item) => item.id),
      ["AC-R3-01", "AC-R3-02"],
    );
    assert.deepEqual(design.ac[0], {
      id: "AC-R3-01",
      requirement: "R3",
      scenario: "检索原段",
      expected: "显示证据",
      exception: "失效时提示重查",
      file: AC_FILE,
      line: 8,
    });
    assert.deepEqual(design.ui, [
      {
        id: "UI-R3-01",
        ac: ["AC-R3-01", "AC-R3-02"],
        entry: "搜索右栏",
        action: "展开",
        feedback: "显示证据组",
        file: UI_FILE,
        line: 2,
      },
    ]);
    assert.deepEqual(design.index, [
      {
        ui: "UI-R3-01",
        scenario: "展开证据",
        file: CONFIRMATION,
        locator: "浅深两图",
        line: indexedPackage().split("\n").indexOf(INDEX_ROW.trim()) + 1,
      },
    ]);
  }
});

test("a signed spec keeps the tagged index and requires valid live and baseline contracts", (t) => {
  const { root, signed } = signedRepo(t);
  const ready = check(root, { ready: true });
  assertOk(ready);
  assert.equal(ready.design.index[0].commit, signed);
  assert.equal(ready.design.index[0].scenario, "展开证据");
  writeFile(root, UI_FILE, "# 07\n");
  assertError(check(root, { ready: true }), UI_FILE);
  commitAll(root, "invalid baseline");
  git(root, "tag", "-f", "base");
  writeFile(root, UI_FILE, UI_ROW);
  writeFile(root, WEB_FILE, "export const feature = true;\n");
  assertError(check(root, { specPath: SPEC }), "基线提交中尚未获准开工");
  assertError(check(root), "尚未获准开工");
});

test("a tag on an unchecked preview cannot sign a missing AC even after a local repair", (t) => {
  const root = unsignedRepo(t);
  const original = fs.readFileSync(path.join(root, AC_FILE), "utf8");
  writeFile(root, AC_FILE, original.replace(AC_ROW, ""));
  commitAll(root, "unchecked preview");
  git(root, "tag", PREVIEW.tag);
  const signed = git(root, "rev-parse", "HEAD").trim();
  writeFile(root, AC_FILE, original);
  writeFile(
    root,
    SPEC,
    specMarkdown({
      reuse: buildReuse({
        stage: "ready",
        design_requirements: ["R3"],
        preview: { ...PREVIEW, signed },
      }),
    }),
  );
  const unchecked = check(root);
  assertError(unchecked, "签收提交的设计不完整");
  assert.equal(unchecked.preview.signed_verified, false);
});

test("signing binds requirement, AC and UI content by ID, independent of positions", (t) => {
  const { root } = signedRepo(t);
  for (const [file, from, id] of [
    [AC_FILE, "passage.retrieval", "R3"],
    [AC_FILE, "检索原段", "AC-R3-01"],
    [UI_FILE, "显示证据组", "UI-R3-01"],
  ]) {
    const original = fs.readFileSync(path.join(root, file), "utf8");
    writeFile(root, file, original.replace(from, "内容调换"));
    assertError(check(root), `${id} 与签收提交内容不一致`);
    writeFile(root, file, `\n\n${original}`);
    assertOk(check(root, { ready: true }));
  }
});

function nextRelease(t, frozen) {
  const catalog = buildCatalog();
  catalog.baseline_id = "cheeses.v3.7.0";
  const root = createRepo(t, {
    version: "3.7.0",
    catalog,
    specFile: "docs/releases/v3.8.md",
    spec: { reuse: buildReuse({ baseline: "v3.7.0" }) },
  });
  writeFile(root, SPEC, frozen);
  writeFile(
    root,
    "docs/releases/v3.6.md",
    jsonBlock("reuse-check", buildReuse({ new_capabilities: [{ id: "unrelated" }] })),
  );
  commitAll(root, "freeze 3.7 and register 3.8");
  git(root, "tag", "-f", "base");
  return { root, catalog };
}

test("v3.8 must carry all v3.7 additions and their explicit dependencies from Git into the catalog", (t) => {
  const additions = [
    { id: "evidence.history", depends_on: ["source.identity", "source.sync"] },
    { id: "evidence.groups", depends_on: ["evidence.history"] },
    { id: "evidence.events", depends_on: ["evidence.groups", "evidence.history"] },
    { id: "knowledge.pack", depends_on: ["evidence.events", "evidence.groups"] },
  ];
  const frozen = `HISTORICAL_BODY\n${jsonBlock("reuse-check", buildReuse({ new_capabilities: additions }))}`;
  const { root, catalog } = nextRelease(t, frozen);
  const missing = check(root);
  assert.equal(missing.errors.length, 4);
  for (const item of additions) assertError(missing, item.id);
  assert.doesNotMatch(JSON.stringify(missing), /HISTORICAL_BODY/);
  writeFile(root, SPEC, "# rewritten locally\n");
  assertError(check(root), "切片缺失或已冻结");
  assertError(check(root, { changedFiles: [] }), "evidence.history");
  writeFile(root, SPEC, frozen);
  const additionsInCatalog = additions.map((item) => ({
    ...catalog.capabilities[0],
    ...item,
    requirements: ["R5"],
  }));
  catalog.capabilities.push(...additionsInCatalog);
  const save = () => writeFile(root, "docs/capability-catalog.json", JSON.stringify(catalog));
  additionsInCatalog[2].depends_on = ["evidence.groups"];
  save();
  assertError(check(root), "evidence.events.depends_on → evidence.history");
  additionsInCatalog[2].depends_on = additions[2].depends_on;
  save();
  assertOk(check(root));
});

test("frozen releases without a v2 reuse block stay compatible", (t) => {
  for (const body of [
    "# old spec",
    jsonBlock("reuse-check", { schema_version: 1, new_capabilities: [{ id: "old" }] }),
  ]) {
    const { root } = nextRelease(t, body);
    assertOk(check(root));
  }
});

test("all active slices enforce unsigned web holds, including patch, explicit selection and W1", (t) => {
  const root = unsignedRepo(t);
  const next = "docs/releases/v3.8.md";
  writeFile(root, next, specMarkdown({ reuse: buildReuse({ stage: "ready" }) }));
  commitAll(root, "second active release");
  git(root, "tag", "-f", "base");
  assertOk(check(root));
  assertError(check(root, { specPath: next, ready: true }), "preview/v3.7-approved");
  fs.appendFileSync(path.join(root, WEB_FILE), "// patch\n");
  for (const options of [{ patch: true }, { specPath: next }, {}])
    assertError(check(root, options), "preview/v3.7-approved 未签收");
  assertOk(check(root, previewRoute));
  git(root, "restore", WEB_FILE);
  fs.appendFileSync(path.join(root, RETRIEVAL_FILE), "// fix\n");
  assertOk(check(root, { patch: true }));
  assertError(check(root, { specPath: next }), "不能借用");
});

test("a missing approval tag in an unselected slice fails even on the patch route", (t) => {
  const { root } = signedRepo(t);
  const next = "docs/releases/v3.8.md";
  writeFile(root, next, specMarkdown());
  commitAll(root, "second active release");
  git(root, "tag", "-f", "base");
  assertOk(check(root, { patch: true }));
  git(root, "tag", "-d", PREVIEW.tag);
  for (const options of [{ patch: true }, { specPath: next }, {}])
    assertError(
      check(root, options),
      "预览签收标签 preview/v3.7-approved 在本地和 origin 都不存在",
    );
});

test("only the canonical preview section supplies a two- or three-column index", (t) => {
  const root = unsignedRepo(t);
  writeFile(root, CONFIRMATION, confirmationPackage() + INDEX_ROW);
  assertError(check(root, previewRoute), "确认包索引须放在「预览元素对照」节");
  writeFile(root, CONFIRMATION, indexedPackage(INDEX_ROW.replace("浅深两图", "浅深两图 | 反馈")));
  assertError(check(root, previewRoute), "列数错误");
  writeFile(root, CONFIRMATION, indexedPackage("| UI-R3-01 | 展开证据 |\n"));
  const two = check(root, previewRoute);
  assertOk(two);
  assert.equal(two.design.index[0].locator, undefined);
  const other = "docs/reviews/v3.7-other确认包.md";
  writeFile(root, other, indexedPackage());
  writeFile(root, CONFIRMATION, confirmationPackage());
  writeFile(
    root,
    SPEC,
    specMarkdown({
      reuse: {
        ...unsignedManifest(["R3"]),
        blockers: [PREVIEW_BLOCKER, "用户确认范围"],
        confirmations: [...CONFIRMATIONS, { blocker: "用户确认范围", package: other }],
      },
    }),
  );
  assertError(check(root, previewRoute), "确认包路径必须为 docs/reviews/v3.7-确认包.md");
});

test("signed design cannot hide staged changes behind a clean-looking working copy", (t) => {
  const { root } = signedRepo(t);
  for (const file of [AC_FILE, UI_FILE, SPEC]) {
    const original = fs.readFileSync(path.join(root, file), "utf8");
    writeFile(root, file, original.replace(/检索原段|显示证据组|负责人确认范围/, "暂存版本"));
    git(root, "add", file);
    writeFile(root, file, original);
    const result = check(root, { patch: file !== SPEC });
    assertError(result, "签收设计存在部分暂存冲突");
    assert.equal(result.preview.signed_verified, false);
    git(root, "restore", "--staged", file);
  }
  assertOk(check(root, { ready: true }));
});

test("carryover preserves the inherited capability's Git requirement links even with alternate coverage", (t) => {
  const id = "fixture.extra";
  const { root, catalog } = nextRelease(
    t,
    jsonBlock(
      "reuse-check",
      buildReuse({ new_capabilities: [{ id, depends_on: ["source.identity"] }] }),
    ),
  );
  const inherited = {
    ...catalog.capabilities[0],
    id,
    requirements: ["R3", "R5"],
    depends_on: ["source.identity"],
  };
  catalog.capabilities.push(inherited);
  const save = () => writeFile(root, "docs/capability-catalog.json", JSON.stringify(catalog));
  save();
  const reuse = buildReuse({ baseline: "v3.7.0" });
  reuse.affected_capabilities.push({ id, mode: "reuse", reason: "保留检索关联" });
  writeFile(root, "docs/releases/v3.8.md", specMarkdown({ reuse }));
  commitAll(root, "baseline includes inherited capability and both links");
  git(root, "tag", "-f", "base");
  assertOk(check(root));
  inherited.requirements = ["R5"];
  save();
  assertError(check(root), "fixture.extra.requirements → R3");
  inherited.requirements = ["R5", "R3", "R1"];
  save();
  assertOk(check(root));
});

test("real recovery replaces a stale drawing instruction on missing package, index, scope and history", (t) => {
  const root = unsignedRepo(t);
  fs.cpSync(path.dirname(SCRIPT), path.join(root, "scripts"), { recursive: true });
  git(root, "update-ref", "refs/remotes/origin/main", "HEAD");
  const recover = (status, expected) => {
    const cli = spawnSync(process.execPath, ["scripts/workflow.mjs", "--offline", "--json"], {
      cwd: root,
      encoding: "utf8",
    });
    assert.equal(cli.status, status, cli.stderr + cli.stdout);
    const result = JSON.parse(cli.stdout);
    assert.equal(result.ready, false);
    assert.doesNotMatch(result.next, /开始制图/);
    assert.match(result.next, expected);
  };
  const reuse = { ...unsignedManifest(["R3"]), next: "开始制图" };
  writeFile(root, SPEC, specMarkdown({ reuse }));
  fs.unlinkSync(path.join(root, CONFIRMATION));
  recover(1, /v3.7-确认包.md.*六节正文/);
  writeFile(root, CONFIRMATION, confirmationPackage());
  recover(0, /预览元素对照.*索引/);
  writeFile(root, CONFIRMATION, indexedPackage());
  writeFile(root, UI_FILE, "");
  recover(0, /补01\/07/);
  writeFile(root, UI_FILE, UI_ROW);
  writeFile(root, SPEC, specMarkdown({ reuse: { ...reuse, design_requirements: [] } }));
  recover(0, /设计范围.*design_requirements/);
  writeFile(
    root,
    SPEC,
    specMarkdown({
      reuse: {
        ...reuse,
        preview: { ...PREVIEW, signed: "a".repeat(40) },
        blockers: [],
        confirmations: [],
      },
    }),
  );
  recover(1, /签收.*历史/);
});

test("check and patch preserve Git requirement links between frozen and active releases", (t) => {
  const catalog = buildCatalog();
  catalog.baseline_id = "cheeses.v3.7.0";
  const root = createRepo(t, { version: "3.7.0", catalog });
  const extra = { ...catalog.capabilities[0], id: "fixture.extra", requirements: ["R3"] };
  catalog.capabilities.push(extra);
  const save = () => writeFile(root, "docs/capability-catalog.json", JSON.stringify(catalog));
  save();
  assertOk(check(root));
  assertOk(check(root, { patch: true }));
  commitAll(root, "first registration after freeze");
  git(root, "tag", "-f", "base");
  extra.requirements = ["R5"];
  save();
  for (const patch of [false, true]) {
    const result = check(root, { patch });
    assert.deepEqual(result.active_specs, []);
    assert.equal(result.route, patch ? "patch" : "check");
    assertError(result, "fixture.extra.requirements → R3");
  }
});
