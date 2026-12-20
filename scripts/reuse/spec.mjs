import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  D_LAYERS,
  TEST_FILE,
  checkPath,
  ensure,
  indexById,
  readFile,
  required,
  strings,
} from "./catalog.mjs";

const SUMMARY = ["goal", "capabilities", "domain", "flow", "contract", "slice"];
const MODES = ["reuse", "extend", "replace", "regression", "exclude"];
const D_SOURCE = /^D:(.+)@sha256:([0-9a-f]{64})$/;
const D_LABEL = "D 来源";
const CONFIRMATION_HEADINGS = [
  "这一版解决什么",
  "交付的能力",
  "你会在哪里看到",
  "预览元素对照",
  "你需要判断的内容",
  "流程位置",
];

function parseBlock(markdown, name) {
  const start = `<!-- ${name}:start -->`;
  const end = `<!-- ${name}:end -->`;
  const parts = markdown.split(start);
  ensure(
    parts.length === 2 && markdown.split(end).length === 2 && parts[1].includes(end),
    `缺少或重复 ${name} JSON 区块`,
  );
  const block = parts[1]
    .split(end)[0]
    .trim()
    .match(/^\x60{3}json\s+([\s\S]+?)\s*\x60{3}$/);
  ensure(block, `${name} JSON 围栏无效`);
  let data;
  try {
    data = JSON.parse(block[1]);
  } catch {
    throw new Error(`${name} JSON 无效`);
  }
  ensure(data?.schema_version === 2, `${name} schema_version 必须为 2`);
  return data;
}

export function parseReuseManifest(markdown) {
  ensure(!/<!--\s*capability-baseline:/.test(markdown), "请删除重复的 capability-baseline");
  return parseBlock(markdown, "reuse-check");
}

export function parseDerivationManifest(markdown) {
  return parseBlock(markdown, "derivation-check");
}

// Read a D file as committed on D_ROOT's local origin/main. Hook-exported GIT_* variables are
// dropped so the read stays in D_ROOT. Returns null when D_ROOT is not a Git repo, has no
// origin/main, or the file is not on it.
function committedDSource(dRoot, file) {
  const env = Object.fromEntries(
    Object.entries(process.env).filter(([key]) => !key.toUpperCase().startsWith("GIT_")),
  );
  try {
    return execFileSync("git", ["-C", dRoot, "cat-file", "blob", `origin/main:${file}`], {
      env,
      stdio: ["ignore", "pipe", "ignore"],
      maxBuffer: 64 * 1024 * 1024,
    });
  } catch {
    return null;
  }
}

// D files live outside this repo. Without D_ROOT only the format and path are checked and the
// source is unverified. With D_ROOT the hash is checked against the committed file on D's
// origin/main, never the D working tree. Mismatched or uncommitted sources are recorded as
// status for d_sources and never fail the structure check.
function readSource(sources, source) {
  if (!source.startsWith("D:")) {
    readFile(sources.root, source);
    return;
  }
  const match = source.match(D_SOURCE);
  ensure(match, `D 来源格式必须为 D:<D 根目录内相对路径>@sha256:<64 位小写十六进制> ${source}`);
  const [, file, expected] = match;
  checkPath(file, D_LABEL);
  sources.d.add(source);
  if (!sources.dRoot) {
    sources.unverified.add(source);
    return;
  }
  const body = committedDSource(sources.dRoot, file);
  if (!body) sources.uncommitted.add(file);
  else if (createHash("sha256").update(body).digest("hex") !== expected) sources.mismatch.add(file);
}

// One status for the whole spec. Unverified wins because nothing was compared, then
// uncommitted, then mismatch. A spec without D sources has nothing left to verify.
function dSourceStatus(sources) {
  const uncommitted = [...sources.uncommitted];
  const mismatch = [...sources.mismatch];
  let status = "verified";
  if (sources.unverified.size) status = "unverified";
  else if (uncommitted.length) status = "uncommitted";
  else if (mismatch.length) status = "mismatch";
  return { status, total: sources.d.size, uncommitted, mismatch };
}

function validateLayers(sources, layers, order, field) {
  const indexed = indexById(layers, `derivation-check ${field}`);
  ensure(
    [...indexed.keys()].join() === order.join(),
    `derivation-check ${field} 顺序必须为 ${order.join(" → ")}`,
  );
  for (const [index, id] of order.entries()) {
    const layer = indexed.get(id);
    for (const source of strings(layer.sources, `${id}.sources`)) readSource(sources, source);
    if (field === "layers") {
      required(layer.conclusion, `${id}.conclusion`);
      continue;
    }
    required(layer.delta, `${id}.delta`);
    const upstream = strings(layer.inherits, `${id}.inherits`, index === 0);
    ensure(
      upstream.every((parent) => order.slice(0, index).includes(parent)),
      `${id} inherits 包含非上游层`,
    );
    if (index) ensure(upstream.includes(order[index - 1]), `${id} 必须继承 ${order[index - 1]}`);
  }
}

function validateDerivation(sources, data) {
  ensure(["A", "B"].includes(data.track), "derivation-check track 必须为 A 或 B");
  validateLayers(sources, data.d_layers, D_LAYERS, "d_layers");
  validateLayers(sources, data.layers, SUMMARY, "layers");
  if (data.track === "B") {
    readSource(sources, required(data.blueprint, "B 轨 blueprint"));
    for (const id of strings(data.unchanged_layers, "B 轨 unchanged_layers")) {
      ensure(D_LAYERS.includes(id), `B 轨未知继承层 ${id}`);
    }
  }
}

function decisionsFor(manifest, catalog) {
  ensure(manifest.baseline === catalog.baseline, `reuse-check baseline 必须为 ${catalog.baseline}`);
  strings(manifest.requirements, "requirements");
  strings(manifest.blockers, "blockers", true);
  required(manifest.next, "next");
  ensure(["preflight", "ready"].includes(manifest.stage), "reuse-check stage 无效");
  for (const field of ["declared_tables", "declared_schemas"]) {
    for (const name of strings(manifest[field], field, true)) {
      ensure(/^[A-Za-z_$][\w$]*$/.test(name), `${field} 必须使用具体名称 ${name}`);
    }
  }
  const decisions = indexById(manifest.affected_capabilities, "affected_capabilities");
  for (const [id, item] of decisions) {
    ensure(catalog.capabilities.has(id), `未知能力 ${id}`);
    ensure(MODES.includes(item.mode), `${id} mode 无效`);
    required(item.reason, `${id}.reason`);
    for (const key of Object.keys(item))
      ensure(
        ["id", "mode", "reason"].includes(key),
        `${id} 多余字段 ${key}，入口、测试和不变量只在目录维护`,
      );
  }
  for (const [id, item] of indexById(manifest.new_capabilities, "new_capabilities", true)) {
    ensure(!catalog.capabilities.has(id), `新增能力与既有 ID 重复 ${id}`);
    ensure(D_LAYERS.includes(item.layer), `${id} 新增能力 layer 无效`);
    required(item.reason, `${id}.reason`);
  }
  return decisions;
}

function resolveImpact(catalog, manifest, decisions, errors) {
  const causes = new Map();
  function include(id, reason) {
    if (!causes.has(id)) causes.set(id, []);
    causes.get(id).push(reason);
  }
  for (const ref of manifest.requirements) {
    ensure(catalog.byRequirement.has(ref), `未知 01 需求 ${ref}`);
    for (const id of catalog.byRequirement.get(ref)) include(id, { requirement: ref });
  }
  for (const [id, item] of decisions) {
    if (item.mode !== "exclude") include(id, { declared: true });
  }
  // Map iteration includes newly discovered keys. Each capability expands once, even for mutual review.
  // An excluded capability is not touched by this version, so its own dependencies are not pulled in.
  for (const id of causes.keys()) {
    if (decisions.get(id)?.mode === "exclude") continue;
    const item = catalog.capabilities.get(id);
    for (const target of item.depends_on) include(target, { depends_on: id });
    for (const target of item.co_review ?? []) include(target, { co_review: id });
  }
  for (const [id, via] of causes) {
    const decision = decisions.get(id);
    if (!decision) errors.push(`必核能力缺少裁决 ${id}`);
    if (decision?.mode === "exclude" && via.some((edge) => edge.depends_on))
      errors.push(`依赖不能排除 ${id}`);
  }
  const resolved = [];
  for (const id of new Set([...causes.keys(), ...decisions.keys()])) {
    const capability = catalog.capabilities.get(id);
    const entrypoints = [...new Set(capability.anchors.map((anchor) => anchor.file))];
    resolved.push({
      id,
      ...decisions.get(id),
      via: causes.get(id) ?? [],
      owner: entrypoints[0],
      entrypoints,
      protected_paths: capability.protected_paths,
      contracts: capability.contracts,
      invariants: capability.invariants,
      tests: capability.tests,
    });
  }
  const declaredOnly = [...causes.values()].filter((via) => via.every((edge) => edge.declared));
  return {
    required_capabilities: [...causes.keys()],
    resolved_capabilities: resolved,
    capability_counts: {
      catalog: catalog.capabilities.size,
      required: causes.size,
      closure: causes.size - declaredOnly.length,
      declared_only: declaredOnly.length,
    },
  };
}

// Checkbox items cite a test path or a manual step. A "目录回归：" line lists capability ids
// whose catalog tests stand in for test paths, so the spec never copies them.
function validateAcceptance(root, markdown, catalog, decisions) {
  let inAcceptance = false;
  let count = 0;
  const capabilities = [];
  const tests = new Set();
  const prose = markdown
    .replace(/^\s*(?:\x60{3}|~~~)[^\n]*\n[\s\S]*?^\s*(?:\x60{3}|~~~)\s*$/gm, "")
    .replace(/<!--[\s\S]*?-->/g, "");
  for (const line of prose.split(/\r?\n/)) {
    if (/^##\s/.test(line)) inAcceptance = line.includes("验收");
    if (inAcceptance && /^目录回归[：:]/.test(line)) {
      for (const [, id] of line.matchAll(/\x60([^\x60]+)\x60/g)) {
        ensure(catalog.capabilities.has(id), `验收目录回归引用未知能力 ${id}`);
        ensure(decisions.get(id)?.mode !== "exclude", `验收目录回归引用已排除能力 ${id}`);
        capabilities.push(id);
        for (const file of catalog.capabilities.get(id).tests) tests.add(file);
      }
      continue;
    }
    if (!inAcceptance || !/^\s*(?:[-*+]|\d+[.)])\s+/.test(line)) continue;
    const item = line.match(/^\s*-\s+\[[ xX]\]\s+(.+)$/)?.[1];
    ensure(item, `验收项必须使用 - [ ] 勾选行 ${line}`);
    const paths = Array.from(item.matchAll(/\x60([^\x60\s]+)\x60/g), (match) => match[1]).filter(
      (file) => TEST_FILE.test(file),
    );
    ensure(
      paths.length || (item.includes("人工") && /[\p{L}\d]/u.test(item.replace("人工", ""))),
      `验收项缺少测试路径或人工说明 ${item}`,
    );
    for (const file of paths) {
      required(readFile(root, file), file);
      tests.add(file);
    }
    count++;
  }
  ensure(count, "验收章节至少需要一条 - [ ] 勾选项");
  ensure(new Set(capabilities).size === capabilities.length, "验收目录回归含重复能力");
  return {
    acceptance_count: count,
    acceptance_capabilities: capabilities,
    acceptance_tests: [...tests],
  };
}

export function evaluateSpec(root, file, catalog, errors, dRoot) {
  const markdown = readFile(root, file);
  const derivation = parseDerivationManifest(markdown);
  const sources = {
    root,
    dRoot,
    d: new Set(),
    unverified: new Set(),
    uncommitted: new Set(),
    mismatch: new Set(),
  };
  validateDerivation(sources, derivation);
  const manifest = parseReuseManifest(markdown);
  const decisions = decisionsFor(manifest, catalog);
  const acceptance = validateAcceptance(root, markdown, catalog, decisions);
  const impact = resolveImpact(catalog, manifest, decisions, errors);
  const { baseline, stage, blockers, next } = manifest;
  const version = file.match(/v(\d+\.\d+)\.md$/)[1];
  const preview = validatePreview(manifest.preview, version);
  return {
    spec: file,
    ...acceptance,
    baseline,
    stage,
    blockers,
    next,
    preview,
    confirmations: validateConfirmations(root, manifest, version, preview),
    manifest,
    derivation,
    unverified_external_sources: [...sources.unverified],
    d_sources: dSourceStatus(sources),
    ...impact,
    mapped_size: decisions.size,
  };
}

// The approval tag name is derived from the spec file name, so a tag from another version
// cannot stand in for this one. signed records the full commit the tag names once approved.
function validatePreview(preview, version) {
  const tag = `preview/v${version}-approved`;
  if (preview === undefined) return { required: false, tag };
  ensure(
    preview !== null && typeof preview === "object" && !Array.isArray(preview),
    "reuse-check preview 必须为对象",
  );
  for (const key of Object.keys(preview))
    ensure(["required", "tag", "signed"].includes(key), `reuse-check preview 多余字段 ${key}`);
  ensure(typeof preview.required === "boolean", "reuse-check preview.required 必须为布尔值");
  ensure(preview.tag === tag, `reuse-check preview.tag 必须为 ${tag}`);
  if (preview.signed === undefined) return { required: preview.required, tag };
  ensure(
    typeof preview.signed === "string" && /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(preview.signed),
    "reuse-check preview.signed 必须为标签指向的完整小写提交号",
  );
  return { required: preview.required, tag, signed: preview.signed };
}

// Text under each ## heading of a confirmation package, keyed by heading without its number.
function confirmationSections(markdown) {
  const sections = new Map();
  let current = null;
  for (const line of markdown.split("\n")) {
    const heading = /^##\s+(?:[一二三四五六七八九十]+、)?(.+?)\s*$/.exec(line);
    if (heading) {
      current = heading[1];
      sections.set(current, sections.get(current) ?? "");
    } else if (/^#\s/.test(line)) {
      current = null;
    } else if (current) {
      sections.set(current, sections.get(current) + line.trim());
    }
  }
  return sections;
}

// The user reads one confirmation package instead of the spec. It is needed while the preview
// is required and unsigned, and for every blocker that waits for the user, whatever its wording.
function validateConfirmations(root, manifest, version, preview) {
  const confirmations = manifest.confirmations ?? [];
  ensure(Array.isArray(confirmations), "reuse-check confirmations 必须为数组");
  const packagePath = new RegExp(`^docs/reviews/v${version.replace(".", "\\.")}-[^/]*确认包\\.md$`);
  for (const item of confirmations) {
    ensure(item !== null && typeof item === "object", "confirmations 项必须为对象");
    for (const key of Object.keys(item))
      ensure(["blocker", "package"].includes(key), `confirmations 多余字段 ${key}`);
    required(item.blocker, "confirmations.blocker");
    ensure(
      manifest.blockers.includes(item.blocker),
      `confirmations.blocker 不在 blockers 中 ${item.blocker}`,
    );
    ensure(
      packagePath.test(required(item.package, "confirmations.package")),
      `确认包路径必须为 docs/reviews/v${version}-<名称>确认包.md ${item.package}`,
    );
    const sections = confirmationSections(readFile(root, item.package));
    for (const heading of CONFIRMATION_HEADINGS) {
      ensure(sections.has(heading), `确认包 ${item.package} 缺少二级标题 ${heading}`);
      ensure(sections.get(heading), `确认包 ${item.package} 二级标题 ${heading} 下没有正文`);
    }
  }
  ensure(
    !(preview.required && !preview.signed) || confirmations.length,
    "preview.required=true 且未签收，须在 confirmations 登记确认包",
  );
  for (const blocker of manifest.blockers.filter((text) => /本人|用户|确认|签收/.test(text)))
    ensure(
      confirmations.some((item) => item.blocker === blocker),
      `需要本人确认的 blocker 缺少确认包 ${blocker}`,
    );
  return confirmations;
}
