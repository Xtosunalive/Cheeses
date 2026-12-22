import fs from "node:fs";
import path from "node:path";

export const D_LAYERS = ["00", "01", "02", "02.5", "03", "04", "05", "06", "07"];
export const CATALOG = "docs/capability-catalog.json";
export const TEST_FILE = /(?:\.test|\.spec)\.[cm]?[jt]sx?$|^tests\//;
export const REQUIREMENTS = "docs/contracts/01-需求与黄金剧本.md";

export function ensure(condition, message) {
  if (!condition) throw new Error(message);
}

export function required(value, label) {
  ensure(typeof value === "string" && value.trim().length, `${label} 必须为非空字符串`);
  return value;
}

export function strings(values, label, allowEmpty = false) {
  ensure(
    Array.isArray(values) && (allowEmpty || values.length),
    `${label} 必须为字符串数组${allowEmpty ? "" : "且不能为空"}`,
  );
  for (const value of values) required(value, label);
  ensure(new Set(values).size === values.length, `${label} 含重复项`);
  return values;
}

export function indexById(items, label, allowEmpty = false) {
  ensure(
    Array.isArray(items) && (allowEmpty || items.length),
    `${label} 必须为数组${allowEmpty ? "" : "且不能为空"}`,
  );
  const index = new Map();
  for (const item of items) {
    const id = required(item?.id, `${label}.id`);
    ensure(/^[a-zA-Z0-9][\w.-]*$/.test(id) && !index.has(id), `${label} 重复或无效 ID ${id}`);
    index.set(id, item);
  }
  return index;
}

export function checkPath(file, label = "仓内") {
  required(file, `${label}路径`);
  ensure(
    !/[:\\\0]/.test(file) &&
      !file.split("/").some((part) => ["", ".", "..", ".git", "node_modules"].includes(part)),
    `非法${label}相对路径 ${file}`,
  );
}

// Check the resolved path as well so symlinks cannot point outside the root.
function resolveFile(root, file, label = "仓内") {
  checkPath(file, label);
  const full = path.join(root, file);
  ensure(fs.statSync(full, { throwIfNoEntry: false })?.isFile(), `${label}文件不存在 ${file}`);
  const relative = path.relative(fs.realpathSync(root), fs.realpathSync(full));
  checkPath(relative.split(path.sep).join("/"), label);
  return full;
}

export function readFile(root, file) {
  return fs.readFileSync(resolveFile(root, file), "utf8");
}

function readJson(root, file) {
  const body = readFile(root, file);
  try {
    return JSON.parse(body);
  } catch {
    throw new Error(`${file} JSON 无效`);
  }
}

function requirementRows(root) {
  const rows = readFile(root, REQUIREMENTS).matchAll(
    /^[ \t]*\|[ \t]*\x60?(R[1-9]\d*)\x60?[ \t]*\|/gm,
  );
  return new Set(
    strings(
      Array.from(rows, (match) => match[1]),
      "01 现行 R 行",
    ),
  );
}

export function loadCatalog(root) {
  const catalog = readJson(root, CATALOG);
  ensure(catalog?.schema_version === 2, "目录 schema_version 必须为 2");
  ensure(/^cheeses\.v\d+\.\d+\.\d+$/.test(catalog.baseline_id), "目录 baseline_id 无效");
  ensure(
    JSON.stringify(catalog.d_layers) === JSON.stringify(D_LAYERS),
    `目录 d_layers 必须按顺序覆盖 ${D_LAYERS.join(" → ")}`,
  );
  const domains = indexById(catalog.domains, "domains");
  const capabilities = indexById(catalog.capabilities, "capabilities");
  const requirements = requirementRows(root);
  const byRequirement = new Map();
  for (const [id, item] of capabilities) {
    ensure(domains.has(item.domain), `${id} 领域未登记 ${item.domain}`);
    required(item.status, `${id}.status`);
    for (const layer of strings(item.d_elements, `${id}.d_elements`)) {
      ensure(D_LAYERS.includes(layer), `${id} 未知 D 层 ${layer}`);
    }
    for (const ref of strings(item.requirements, `${id}.requirements`)) {
      ensure(requirements.has(ref), `${id} 引用未知 01 需求 ${ref}`);
      if (!byRequirement.has(ref)) byRequirement.set(ref, []);
      byRequirement.get(ref).push(id);
    }
    for (const field of ["depends_on", "co_review"]) {
      if (field === "co_review" && item[field] === undefined) continue;
      for (const target of strings(item[field], `${id}.${field}`, true)) {
        ensure(target !== id && capabilities.has(target), `${id} 无效 ${field} → ${target}`);
      }
    }
    strings(item.invariants, `${id}.invariants`);
    for (const pattern of strings(item.protected_paths, `${id}.protected_paths`))
      checkPath(pattern);
    ensure(Array.isArray(item.anchors) && item.anchors.length, `${id} 缺少 anchors`);
    for (const anchor of item.anchors) {
      const text = required(anchor?.text, `${id}.anchors.text`);
      ensure(
        readFile(root, anchor.file).includes(text),
        `${id} 锚点未命中 ${anchor.file} → ${text}`,
      );
    }
    for (const file of strings(item.contracts, `${id}.contracts`))
      required(readFile(root, file), file);
    for (const file of strings(item.tests, `${id}.tests`)) {
      ensure(TEST_FILE.test(file), `${id} 无效测试路径 ${file}`);
      required(readFile(root, file), file);
    }
  }
  for (const ref of requirements) ensure(byRequirement.has(ref), `目录未覆盖 01 需求 ${ref}`);
  return { capabilities, byRequirement, baseline: catalog.baseline_id.slice("cheeses.".length) };
}

// Existing IDs retain their direct requirement mappings even if another capability covers the same R.
export function checkInheritedRequirements(previous, catalog, errors) {
  if (previous.schema_version !== 2) return;
  for (const { id, requirements } of previous.capabilities) {
    const current = catalog.capabilities.get(id);
    for (const ref of requirements) {
      if (!current?.requirements.includes(ref))
        errors.push(`现行目录丢失基线关联 ${id}.requirements → ${ref}`);
    }
  }
}
