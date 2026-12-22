import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";

const REQUIREMENTS = "01-需求与黄金剧本.md";
const INTERACTIONS = "07-交互动作与接口视觉.md";

function groupContractRows(contracts) {
  const rows = [];
  const summaryRows = new Map();
  for (const [file, content] of Object.entries(contracts)) {
    let inSummary = false;
    // 仅用可见文本识别表格，输出与计费始终使用原始行。
    const visible = content
      .replace(/<!--[\s\S]*?(?:-->|$)/g, (part) => part.replace(/[^\n]/g, ""))
      .split("\n");
    let fence;
    for (const [index, raw] of content.split(/(?<=\n)/).entries()) {
      const entry = { raw, requirement: undefined };
      rows.push(entry);
      const line = visible[index];
      const marker = /^ {0,3}(\x60{3,}|~{3,})/.exec(line)?.[1];
      if (fence || marker) {
        if (!fence) fence = marker;
        else if (marker?.startsWith(fence) && line.trim() === marker) fence = undefined;
        inSummary = false;
        continue;
      }
      if (!/^ {0,3}\|/.test(line) || !line.trimEnd().endsWith("|")) {
        inSummary = false;
        continue;
      }
      const cells = line
        .trim()
        .slice(1, -1)
        .split(/(?<!\\)\|/)
        .map((cell) => cell.trim().replace(/^\x60([^\x60]+)\x60$/, "$1"));
      const [id, reference] = cells;
      if (cells.some((cell) => !cell)) continue;

      let requirement;
      if (file === REQUIREMENTS) {
        if (id === "编号" && reference === "能力域") inSummary = true;
        const row = /^(R[1-9]\d*)$/.exec(id)?.[1];
        if (inSummary && cells.length >= 2 && row) {
          const matches = summaryRows.get(row) ?? [];
          matches.push(entry);
          summaryRows.set(row, matches);
          continue;
        }
        if (cells.length === 4) requirement = /^AC-(R[1-9]\d*)-\d{2}$/.exec(id)?.[1];
      } else if (file === INTERACTIONS && cells.length === 5) {
        const ui = /^UI-(R[1-9]\d*)-\d{2}$/.exec(id)?.[1];
        const references = reference
          .split(/[,，]/)
          .map((ref) => ref.trim().replace(/^\x60(.+)\x60$/, "$1"));
        if (ui && references.every((ref) => /^AC-(R[1-9]\d*)-\d{2}$/.exec(ref)?.[1] === ui)) {
          requirement = ui;
        }
      }
      entry.requirement = requirement;
    }
  }

  // 重复的总表行留在公共基线，保留文件顺序和原始换行。
  for (const [id, matches] of summaryRows) {
    if (matches.length === 1) matches[0].requirement = id;
  }
  // 孤立 AC/UI 不能单独创建选读入口。
  for (const entry of rows) {
    if (summaryRows.get(entry.requirement)?.length !== 1) entry.requirement = undefined;
  }
  return rows;
}

export function contractReadBytes(contracts) {
  const sizes = new Map();
  let common = 0;
  for (const { raw, requirement } of groupContractRows(contracts)) {
    const bytes = Buffer.byteLength(raw);
    if (requirement) sizes.set(requirement, (sizes.get(requirement) ?? 0) + bytes);
    else common += bytes;
  }
  for (const [id, bytes] of sizes) sizes.set(id, common + bytes);
  sizes.set("公共基线", common);
  return sizes;
}

export function selectContext(contracts, id, full = false) {
  const rows = groupContractRows(contracts);
  if (!/^R[1-9]\d*$/.test(id) || !rows.some((row) => row.requirement === id)) {
    throw new Error(`未知需求 ${id}`);
  }
  return rows
    .filter((row) => row.requirement === id || (full && !row.requirement))
    .map((row) => row.raw)
    .join("");
}

function main(args) {
  const full = args.includes("--full");
  const ids = args.filter((arg) => arg !== "--full");
  if (ids.length !== 1 || args.length > 2) {
    throw new Error("用法 node scripts/reuse/context.mjs R24 [--full]");
  }
  const dir = path.resolve(import.meta.dirname, "../../docs/contracts");
  const contracts = {};
  for (const file of fs.readdirSync(dir).sort()) {
    if (file.endsWith(".md")) contracts[file] = fs.readFileSync(path.join(dir, file), "utf8");
  }
  process.stdout.write(selectContext(contracts, ids[0], full));
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  try {
    main(process.argv.slice(2));
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
