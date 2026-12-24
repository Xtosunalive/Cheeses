import { REQUIREMENTS, ensure, required, strings } from "./catalog.mjs";

const CONFIRMATION_HEADINGS = [
  "这一版解决什么",
  "交付的能力",
  "你会在哪里看到",
  "预览元素对照",
  "你需要判断的内容",
  "流程位置",
];
const TRACK_A_CONFIRMATION_HEADINGS = ["技术架构与数据流", "外部事实与假设核验"];
const EVIDENCE_LEVEL = /^(?:已实测|官方文档|待测\s*unknown)$/i;

export const INTERACTIONS = "docs/contracts/07-交互动作与接口视觉.md";
const ID = /^(AC|UI)-(R[1-9]\d*)-\d{2}$/;

// Only the first cell defines an ID. Prose, examples and other releases' rows are not evidence.
function cellsOf(line) {
  return line
    .trim()
    .slice(1, -1)
    .split(/(?<!\\)\|/)
    .map((cell) => cell.trim().replace(/^\x60([^\x60]+)\x60$/, "$1"));
}

function rows(read, files, kind, requirements, missing) {
  const entries = new Map();
  const seen = new Set();
  for (const file of files) {
    let lines;
    try {
      lines = visibleMarkdown(read(file));
    } catch {
      missing.push(`${file} 无法读取`);
      continue;
    }
    let section;
    for (const [offset, line] of lines.entries()) {
      if (/^ {0,3}#{1,2}\s/.test(line)) section = headingOf(line);
      if (!/^ {0,3}\|\s*\x60?(?:AC|UI)-R/.test(line)) continue;
      if (kind === "index" && section !== "预览元素对照") {
        missing.push(`${file}:${offset + 1} 确认包索引须放在「预览元素对照」节`);
        continue;
      }
      const cells = cellsOf(line);
      const [id, first, second, third, fourth] = cells;
      const refs =
        kind === "UI"
          ? (first?.split(/[,，]/).map((ref) => ref.trim().replace(/^\x60(.+)\x60$/, "$1")) ?? [])
          : [];
      const match = ID.exec(id);
      const requirement = /^\w+-(R[1-9]\d*)-/.exec(id)?.[1];
      const at = `${file}:${offset + 1}`;
      if (
        kind !== "index" &&
        requirement &&
        !requirements.includes(requirement) &&
        !(kind === "UI" && refs.some((ref) => requirements.includes(ID.exec(ref)?.[2])))
      )
        continue;
      if (
        !match ||
        match[1] !== (kind === "AC" ? "AC" : "UI") ||
        !requirements.includes(requirement)
      ) {
        missing.push(`${at} 错引或无效的 ${kind} 编号`);
        continue;
      }
      if (seen.has(id)) {
        entries.delete(id);
        missing.push(`${at} 重复 ${id}`);
        continue;
      }
      seen.add(id);
      const size =
        kind === "index" ? [2, 3].includes(cells.length) : cells.length === (kind === "AC" ? 4 : 5);
      if (!size || !line.trimEnd().endsWith("|") || !cells.every(meaningful)) {
        missing.push(`${at} ${id} 列数错误、空值或占位`);
        continue;
      }
      const location = { file, line: offset + 1 };
      if (kind === "AC")
        entries.set(id, {
          id,
          requirement,
          scenario: first,
          expected: second,
          exception: third,
          ...location,
        });
      else if (kind === "UI")
        entries.set(id, {
          id,
          ac: refs,
          entry: second,
          action: third,
          feedback: fourth,
          ...location,
        });
      else
        entries.set(id, {
          ui: id,
          scenario: first,
          ...(second && { locator: second }),
          ...location,
        });
    }
  }
  return entries;
}

export function inspectDesign(manifest, spec, read, review) {
  const missing = [];
  const design = {
    complete: false,
    missing,
    requirements: [],
    requirement_rows: [],
    ac: [],
    ui: [],
    index: [],
  };
  try {
    const requirements = strings(manifest.design_requirements, "reuse-check.design_requirements");
    if (!requirements.every((id) => /^R[1-9]\d*$/.test(id) && manifest.requirements.includes(id)))
      throw new Error("reuse-check.design_requirements 必须是 requirements 的子集");
    design.requirements = requirements;
  } catch (error) {
    design.issue = "scope";
    missing.push(
      `${spec} ${error.message}`,
      `${REQUIREMENTS} 待匹配 AC`,
      `${INTERACTIONS} 待匹配 UI`,
    );
    return design;
  }
  const { requirements } = design;
  const source = read(REQUIREMENTS);
  for (const [offset, line] of visibleMarkdown(source).entries()) {
    if (!/^ {0,3}\|\s*\x60?R\d/.test(line)) continue;
    const [id, ...fields] = cellsOf(line);
    if (!requirements.includes(id)) continue;
    if (
      !line.trimEnd().endsWith("|") ||
      !fields.length ||
      !fields.every(meaningful) ||
      design.requirement_rows.some((row) => row.id === id)
    )
      missing.push(`${REQUIREMENTS}:${offset + 1} 无效或重复需求 ${id}`);
    else
      design.requirement_rows.push({
        id,
        text: fields.join(" | "),
        file: REQUIREMENTS,
        line: offset + 1,
      });
  }
  for (const id of requirements)
    if (!design.requirement_rows.some((row) => row.id === id))
      missing.push(`${REQUIREMENTS} 缺少需求 ${id}`);
  const ac = rows(() => source, [REQUIREMENTS], "AC", requirements, missing);
  design.ac = [...ac.values()];
  for (const id of requirements)
    if (!design.ac.some((item) => item.requirement === id))
      missing.push(`${REQUIREMENTS} 缺少 AC-${id}-NN`);
  const ui = rows(read, [INTERACTIONS], "UI", requirements, missing);
  for (const item of ui.values()) {
    if (
      new Set(item.ac).size !== item.ac.length ||
      !item.ac.every((ref) => ac.get(ref)?.requirement === ID.exec(item.id)[2])
    )
      missing.push(`${INTERACTIONS}:${item.line} ${item.id} 错引或重复 AC`);
    else design.ui.push(item);
  }
  for (const item of design.ac)
    if (!design.ui.some((row) => row.ac.includes(item.id)))
      missing.push(`${INTERACTIONS} 缺少引用 ${item.id} 的 UI`);
  const contractsComplete = !missing.length;
  if (review) {
    const file = review.confirmations[0].package;
    const index = rows(review.read, [file], "index", requirements, missing);
    for (const item of index.values()) {
      if (!design.ui.some((row) => row.id === item.ui))
        missing.push(`${item.file}:${item.line} 错引 ${item.ui}`);
      else design.index.push(review.commit ? { ...item, commit: review.commit } : item);
    }
    for (const item of design.ui)
      if (!index.has(item.id)) missing.push(`${file} 缺少确认包索引 ${item.id}`);
  }
  design.complete = !missing.length;
  if (contractsComplete && !design.complete) design.issue = "index";
  return design;
}

// Locations are navigation metadata. Compare keyed content, independent of Markdown row order.
export function compareSigned(design, approved) {
  if (!approved.complete) design.missing.push("签收提交的设计不完整", ...approved.missing);
  for (const field of ["requirement_rows", "ac", "ui"]) {
    const content = (rows) =>
      new Map(rows.map(({ id, line, file, ...body }) => [id, JSON.stringify(body)]));
    const before = content(approved[field]);
    const after = content(design[field]);
    for (const id of new Set([...before.keys(), ...after.keys()])) {
      if (before.get(id) !== after.get(id))
        design.missing.push(`${id} 与签收提交内容不一致，须重新签收`);
    }
  }
  design.complete = !design.missing.length;
  if (!approved.complete) design.issue = "history";
  else if (!design.complete && design.requirements.length) design.issue = "drift";
}

function meaningful(text) {
  const value = text.replace(/[^\p{L}\d]/gu, "");
  return (
    Boolean(value) &&
    !/^(?:todo|tbd|fixme|placeholder|na|(?:正文)?(?:待补充?|待完善|待填写?|待定|待确认|占位(?:符|内容)?|暂无|略|同上)|内容|正文|用户场景|预期结果|异常边界|入口|动作|反馈|场景名)$/i.test(
      value,
    )
  );
}

function visibleMarkdown(markdown) {
  let fence;
  return markdown
    .replace(/<!--[\s\S]*?(?:-->|$)/g, (part) => part.replace(/[^\n]/g, ""))
    .split("\n")
    .map((line) => {
      const marker = /^ {0,3}(\x60{3,}|~{3,})/.exec(line)?.[1];
      if (!fence && !marker) return line;
      if (!fence) fence = marker;
      else if (marker?.startsWith(fence) && line.trim() === marker) fence = undefined;
      return "";
    });
}

function headingOf(line) {
  return /^ {0,3}##\s+(?:[一二三四五六七八九十]+、)?(.+?)\s*$/.exec(line)?.[1];
}

function confirmationSections(markdown) {
  const sections = new Map();
  let current = null;
  for (const line of visibleMarkdown(markdown)) {
    const heading = headingOf(line);
    if (heading) {
      current = heading;
      ensure(!sections.has(current), `确认包重复二级标题 ${current}`);
      sections.set(current, false);
    } else if (/^ {0,3}#\s/.test(line)) {
      current = null;
    } else if (current && meaningful(line) && !/^\s*#{3,}/.test(line)) {
      sections.set(current, true);
    }
  }
  return sections;
}

function rawSections(markdown) {
  const sections = new Map();
  let current = null;
  let fence;
  const cleaned = markdown.replace(/<!--[\s\S]*?(?:-->|$)/g, (part) => part.replace(/[^\n]/g, ""));
  for (const line of cleaned.split(/\r?\n/)) {
    const marker = /^ {0,3}(\x60{3,}|~{3,})/.exec(line)?.[1];
    if (!fence && marker) {
      fence = marker;
      if (current) sections.get(current).push(line);
      continue;
    }
    if (fence) {
      if (current) sections.get(current).push(line);
      if (marker?.startsWith(fence) && line.trim() === marker) fence = undefined;
      continue;
    }
    const heading = headingOf(line);
    if (heading) {
      current = heading;
      if (!sections.has(current)) sections.set(current, []);
    } else if (/^ {0,3}#\s/.test(line)) {
      current = null;
    } else if (current) {
      sections.get(current).push(line);
    }
  }
  return sections;
}

function countNonEmptyMermaidBlocks(lines) {
  let count = 0;
  let inMermaid = false;
  let fence = "";
  let hasContent = false;
  for (const line of lines) {
    if (!inMermaid) {
      const open = /^ {0,3}(\x60{3,}|~{3,})\s*mermaid\b/i.exec(line);
      if (open) {
        inMermaid = true;
        fence = open[1];
        hasContent = false;
      }
      continue;
    }
    const close = /^ {0,3}(\x60{3,}|~{3,})\s*$/.exec(line);
    if (close?.[1].startsWith(fence) && close[1].length >= fence.length) {
      if (hasContent) count++;
      inMermaid = false;
      fence = "";
      continue;
    }
    if (line.trim()) hasContent = true;
  }
  return count;
}

function validateExternalFactsTable(lines, packagePath) {
  const tableLines = lines.filter((line) => /^ {0,3}\|.*\|/.test(line.trim()));
  let dataRows = 0;
  for (const line of tableLines) {
    const cells = cellsOf(line);
    if (cells.every((cell) => /^:?-{3,}:?$/.test(cell))) continue;
    if (cells.length === 4 && cells[0].includes("核验项") && cells[2].includes("证据等级"))
      continue;
    ensure(
      cells.length === 4 && cells.every(meaningful),
      `轨道 A 确认包 ${packagePath}「外部事实与假设核验」须使用 4 列非空表格（核验项 | 当前结论 | 证据等级 | 兜底与可配置策略）`,
    );
    ensure(
      EVIDENCE_LEVEL.test(cells[2]),
      `轨道 A 确认包 ${packagePath}「外部事实与假设核验」证据等级仅允许「已实测」「官方文档」或「待测 unknown」，当前为：${cells[2]}`,
    );
    dataRows++;
  }
  ensure(
    dataRows >= 1,
    `轨道 A 确认包 ${packagePath}「外部事实与假设核验」至少需要 1 行核验记录（无新增外部依赖时须显式填写一行并标「已实测」）`,
  );
}

// The user reads one confirmation package instead of the spec. It is needed while the preview
// is required and unsigned, and for every blocker that waits for the user, whatever its wording.
export function validateConfirmations(read, manifest, version, preview, track) {
  const confirmations = manifest.confirmations ?? [];
  ensure(Array.isArray(confirmations), "reuse-check confirmations 必须为数组");
  const packagePath = `docs/reviews/v${version}-确认包.md`;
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
      required(item.package, "confirmations.package") === packagePath,
      `确认包路径必须为 ${packagePath}`,
    );
  }
  if (confirmations.length) {
    const markdown = read(packagePath);
    const sections = confirmationSections(markdown);
    for (const heading of CONFIRMATION_HEADINGS) {
      ensure(sections.has(heading), `确认包 ${packagePath} 缺少二级标题 ${heading}`);
      ensure(sections.get(heading), `确认包 ${packagePath} 二级标题 ${heading} 下没有正文`);
    }
    if (track === "A") {
      const raw = rawSections(markdown);
      for (const heading of TRACK_A_CONFIRMATION_HEADINGS) {
        ensure(sections.has(heading), `轨道 A 确认包 ${packagePath} 缺少二级标题 ${heading}`);
      }
      const mermaidCount = countNonEmptyMermaidBlocks(raw.get("技术架构与数据流") ?? []);
      ensure(
        mermaidCount >= 3,
        `轨道 A 确认包 ${packagePath}「技术架构与数据流」须包含至少 3 个非空 mermaid 代码块（拓扑图、数据流/权限时序图、Wave 依赖图），当前 ${mermaidCount} 个`,
      );
      validateExternalFactsTable(raw.get("外部事实与假设核验") ?? [], packagePath);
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
