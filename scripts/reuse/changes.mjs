import fs from "node:fs";
import path from "node:path";
import { readFile } from "./catalog.mjs";
import { git } from "./git.mjs";

function matchPath(file, pattern) {
  if (!pattern.includes("*")) return file === pattern || file.startsWith(`${pattern}/`);
  const escaped = pattern
    .split("*")
    .map((part) => part.replace(/[.*+?^$()|[\]{}\\]/g, "\\$&"))
    .join(".*");
  return new RegExp(`^${escaped}$`).test(file);
}

function namePattern(names) {
  return names.map((name) => name.replace(/\$/g, "\\$")).join("|");
}

// "{ a, b as c }" or "{ a, b: c }" → [{ imported: "a", local: "a" }, { imported: "b", local: "c" }]
function destructured(list) {
  return list
    .split(",")
    .map((entry) =>
      entry
        .trim()
        .replace(/^type\s+/, "")
        .split(/\s+as\s+|\s*:\s*/),
    )
    .filter(([imported]) => /^[\w$]+$/.test(imported))
    .map(([imported, local = imported]) => ({ imported, local: local.trim() }));
}

// Local names bound by static imports, require() and await import() of the given modules.
// namespaces holds default and "* as" names, named holds destructured members.
function bindings(text, modules) {
  const source = `["'](?:${modules})["']`;
  const clauses = [
    ...text.matchAll(new RegExp(`\\bimport\\s+([^;'"]+?)\\s+from\\s*${source}`, "g")),
    ...text.matchAll(
      new RegExp(
        `\\b(?:const|let|var)\\s+([\\w$]+|\\{[^}]*\\})\\s*=\\s*(?:await\\s+)?(?:require|import)\\s*\\(\\s*${source}\\s*\\)`,
        "g",
      ),
    ),
  ].map((match) => match[1]);
  const namespaces = [];
  const named = [];
  for (const clause of clauses) {
    named.push(...destructured(clause.match(/\{([^}]*)\}/)?.[1] ?? ""));
    for (const part of clause.replace(/\{[^}]*\}/, "").split(",")) {
      const name = part.replace(/^\s*(?:type\s+)?(?:\*\s*as\s+)?/, "").trim();
      if (/^[\w$]+$/.test(name)) namespaces.push(name);
    }
  }
  return { namespaces, named };
}

const FS_MODULES = "(?:node:)?fs(?:/promises)?";
const WATCH_MEMBERS = ["watch", "watchFile"];

function countWatchers(text) {
  const chokidar =
    text.match(/\b(?:from\s*|(?:require|import)\s*\(?\s*)["']chokidar["']/g)?.length ?? 0;
  const inline =
    text.match(
      /\b(?:require|import)\s*\(\s*["'](?:node:)?fs(?:\/promises)?["']\s*\)(?:\.promises)?\.(?:watch|watchFile)\b/g,
    )?.length ?? 0;
  const fs = bindings(text, FS_MODULES);
  const isWatch = (entry) => WATCH_MEMBERS.includes(entry.imported);
  let count = chokidar + inline + fs.named.filter(isWatch).length;
  const namespaces = [
    ...fs.namespaces,
    ...fs.named.filter((entry) => entry.imported === "promises").map((entry) => entry.local),
  ];
  if (!namespaces.length) return count;
  const owner = `(?<![\\w$.])(?:${namePattern(namespaces)})(?:\\.promises)?`;
  count += text.match(new RegExp(`${owner}\\.(?:watch|watchFile)\\b`, "g"))?.length ?? 0;
  for (const match of text.matchAll(new RegExp(`\\{([^}]*)\\}\\s*=\\s*${owner}(?![\\w$.])`, "g")))
    count += destructured(match[1]).filter(isWatch).length;
  return count;
}

function idGeneratorCalls(text) {
  const crypto = bindings(text, "(?:node:)?crypto");
  const packages = bindings(text, "(?:uuid|nanoid)(?:/[\\w/-]+)?");
  const locals = [
    ...crypto.named.filter((entry) => entry.imported === "randomUUID"),
    ...packages.named,
  ].map((entry) => entry.local);
  const callees = ["\\brandomUUID"];
  if (locals.length) callees.push(`(?<![\\w$.])(?:${namePattern(locals)})`);
  if (packages.namespaces.length)
    callees.push(`(?<![\\w$.])(?:${namePattern(packages.namespaces)})(?:\\.[\\w$]+)?`);
  return text.matchAll(new RegExp(`(?:${callees.join("|")})\\s*\\(`, "g"));
}

function signals(file, source) {
  const text = source.replace(/\/\*[\s\S]*?\*\/|^\s*\/\/.*$/gm, "");
  const tables = [
    ...text.matchAll(
      /\bCREATE\s+(?:(?:VIRTUAL|TEMP(?:ORARY)?)\s+)?TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?(?:\w+\.)?["\x60'\[]?(\w+)/gi,
    ),
  ].map((match) => match[1]);
  const schemas = [];
  if (file.startsWith("packages/shared/src/")) {
    for (const match of text.matchAll(
      /\bexport\s+(?:declare\s+)?(?:const|let|var|class|function)\s+(\w+Schema)\b/g,
    ))
      schemas.push(match[1]);
    for (const match of text.matchAll(/\bexport\s*\{([^}]+)\}/g)) {
      for (const entry of match[1].split(",")) {
        const name = entry
          .trim()
          .split(/\s+as\s+/)
          .at(-1);
        if (/^\w+Schema$/.test(name)) schemas.push(name);
      }
    }
  }
  // In the documents domain an unknown target is reported, an explicit non-document *Id is not.
  const documentIds = [...idGeneratorCalls(text)].filter((match) => {
    const prefix = text.slice(Math.max(0, match.index - 160), match.index);
    const target = prefix.match(/(\w+)["']?\s*(?::|=)\s*[^;{}=]*$/)?.[1] ?? "";
    if (/^(?:new|next|create|make|generate)?(?:document|doc)_?id$/i.test(target)) return true;
    return (
      file.includes("/domains/documents/") &&
      !/(?:job|run|request|trace|correlation|token|session)_?id$/i.test(target)
    );
  });
  return { tables, schemas, documentIds: documentIds.length, watchers: countWatchers(text) };
}

// Milestone attribution keys on the same definition of product construction as this module.
export const PRODUCT_CODE = /^(?:apps|packages)\/[^/]+\/src\//;

// gated lists active specs still in preflight or with blockers. While any exists, only the
// patch route may touch product code, and only files that already exist at the base.
// The spec route also needs the selected spec authorized at the base commit; authorization
// holds the reason when it is not. The preview route may change apps/web/src only, and adds
// no tables or schemas. Every changed product file must belong to a capability.
export function inspectChanges(
  root,
  snapshot,
  catalog,
  { selected, patch, preview, gated, authorization },
  errors,
) {
  const { files, base, tracked, staged, indexed } = snapshot;
  const decisions = new Map(
    selected?.manifest.affected_capabilities.map((item) => [item.id, item.mode]),
  );
  const changes = { protected: [], tables: [], schemas: [] };
  for (const file of files) {
    if (PRODUCT_CODE.test(file) && preview) {
      if (!file.startsWith("apps/web/src/"))
        errors.push(`${file} 不在 apps/web/src，样稿分支只能改动前端，后端与共享包须在签收后施工`);
    } else if (PRODUCT_CODE.test(file) && selected) {
      if (gated.includes(selected.spec)) errors.push(`${file} 切片尚未获准开工，禁止产品代码变更`);
      else if (authorization)
        errors.push(`${file} ${authorization}，开工授权须先单独合入 main 再改产品代码`);
    } else if (PRODUCT_CODE.test(file) && gated.length) {
      if (!patch) {
        errors.push(
          `${file} 是产品代码，${gated.join("、")} 尚未获准开工，请选择补丁路线（fix: 标题或 REUSE_PATCH=1）或用 --spec 选择切片`,
        );
      } else if (!tracked.has(file)) {
        errors.push(
          `${file} 是新增产品文件，${gated.join("、")} 尚未获准开工，补丁路线只能修改既有文件`,
        );
      }
    }
    const owners = [...catalog.capabilities.values()].filter(
      (capability) =>
        capability.protected_paths.some((pattern) => matchPath(file, pattern)) ||
        capability.anchors.some((anchor) => anchor.file === file),
    );
    const fromIndex = staged.has(file);
    const present = fromIndex ? indexed.has(file) : fs.existsSync(path.join(root, file));
    if (PRODUCT_CODE.test(file) && present && !owners.length)
      errors.push(`${file} 未归属能力目录，先登记能力或扩展 protected_paths`);
    for (const capability of owners) {
      changes.protected.push({ file, id: capability.id });
      if (patch) continue;
      if (!selected)
        errors.push(
          `${file} 受 ${capability.id} 保护，请用 --spec 选择切片或 --patch 明示常规补丁`,
        );
      else if (!decisions.has(capability.id) || decisions.get(capability.id) === "exclude")
        errors.push(`${file} 未声明或已排除受保护能力 ${capability.id}`);
    }
    if (
      !/\.(?:[cm]?[jt]sx?|sql)$/i.test(file) ||
      /(?:^|\/)(?:tests?|__tests__|scripts\/reuse)\/|\.(?:spec|test)\.|^scripts\/check-reuse\.mjs$/.test(
        file,
      )
    )
      continue;
    if (!present) continue;
    const previous = tracked.has(file) ? git(root, ["show", `${base}:${file}`]) : "";
    const current = fromIndex ? git(root, ["show", `:${file}`]) : readFile(root, file);
    const before = signals(file, previous);
    const after = signals(file, current);
    if (after.documentIds > before.documentIds) errors.push(`新的文档 ID 生成位置 ${file}`);
    if (after.watchers > before.watchers) errors.push(`第二个 watcher ${file}`);
    for (const kind of ["tables", "schemas"]) {
      for (const name of new Set(after[kind])) {
        if (before[kind].includes(name)) continue;
        changes[kind].push({ file, name });
        const field = `declared_${kind}`;
        if (preview) errors.push(`${file} 新增 ${name}，样稿分支不能新增表或 Schema`);
        else if (!selected?.manifest[field].includes(name))
          errors.push(`${file} 新增 ${name} 未在 D 06 ${field} 登记`);
      }
    }
  }
  return changes;
}
