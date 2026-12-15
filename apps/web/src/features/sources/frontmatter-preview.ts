export type FrontmatterEntry =
  | { key: string; kind: "scalar"; value: string }
  | { key: string; kind: "list"; items: string[] }
  | { key: string; kind: "object"; entries: { key: string; value: string }[] };

export interface FrontmatterPreviewResult {
  hasFrontmatter: boolean;
  entries: FrontmatterEntry[];
  /** 顶部属性块占用的原始行数（含首尾 `---` 行）；无合法属性时为 0。 */
  bodyStartLineOffset: number;
}

const EMPTY_RESULT: FrontmatterPreviewResult = {
  hasFrontmatter: false,
  entries: [],
  bodyStartLineOffset: 0,
};

function stripWrappingQuotes(raw: string): string | null {
  const trimmed = raw.trim();
  if (trimmed.length === 0) return "";
  if (trimmed.startsWith('"')) {
    if (trimmed.length < 2 || !trimmed.endsWith('"')) return null;
    return trimmed
      .slice(1, -1)
      .replace(/\\"/g, '"')
      .replace(/\\\\/g, "\\")
      .replace(/\\n/g, "\n")
      .replace(/\\t/g, "\t");
  }
  if (trimmed.startsWith("'")) {
    if (trimmed.length < 2 || !trimmed.endsWith("'")) return null;
    return trimmed.slice(1, -1).replace(/''/g, "'");
  }
  return trimmed;
}

function stripInlineComment(raw: string): string {
  let quote: '"' | "'" | null = null;
  for (let i = 0; i < raw.length; i += 1) {
    const ch = raw[i];
    if (quote) {
      if (quote === '"' && ch === "\\") {
        i += 1;
        continue;
      }
      if (ch === quote) {
        quote = null;
      }
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      continue;
    }
    if (ch === "#" && (i === 0 || /\s/.test(raw[i - 1] ?? ""))) {
      return raw.slice(0, i).trimEnd();
    }
  }
  return raw.trimEnd();
}

function splitTopLevelCsv(inner: string): string[] | null {
  const items: string[] = [];
  let current = "";
  let quote: '"' | "'" | null = null;
  let nestedDepth = 0;

  for (let i = 0; i < inner.length; i += 1) {
    const ch = inner[i];
    if (quote) {
      current += ch;
      if (quote === '"' && ch === "\\") {
        const next = inner[i + 1];
        if (next !== undefined) {
          current += next;
          i += 1;
        }
        continue;
      }
      if (ch === quote) {
        quote = null;
      }
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      current += ch;
      continue;
    }
    if (ch === "[" || ch === "{") {
      nestedDepth += 1;
      current += ch;
      continue;
    }
    if (ch === "]" || ch === "}") {
      nestedDepth -= 1;
      if (nestedDepth < 0) return null;
      current += ch;
      continue;
    }
    if (ch === "," && nestedDepth === 0) {
      items.push(current);
      current = "";
      continue;
    }
    current += ch;
  }

  if (quote !== null || nestedDepth !== 0) return null;
  if (current.trim().length > 0 || items.length > 0) {
    items.push(current);
  }
  return items;
}

function parseFlowList(raw: string): string[] | null {
  if (!raw.startsWith("[") || !raw.endsWith("]")) return null;
  const inner = raw.slice(1, -1).trim();
  if (!inner) return [];
  const parts = splitTopLevelCsv(inner);
  if (!parts) return null;
  const out: string[] = [];
  for (const part of parts) {
    const cleaned = stripWrappingQuotes(part);
    if (cleaned === null || cleaned === "") return null;
    out.push(cleaned);
  }
  return out;
}

function parseFlowObject(raw: string): { key: string; value: string }[] | null {
  if (!raw.startsWith("{") || !raw.endsWith("}")) return null;
  const inner = raw.slice(1, -1).trim();
  if (!inner) return [];
  const parts = splitTopLevelCsv(inner);
  if (!parts) return null;
  const out: { key: string; value: string }[] = [];
  for (const part of parts) {
    const pair = splitKeyValue(part.trim());
    if (!pair) return null;
    const val = stripWrappingQuotes(pair.rawValue);
    if (val === null) return null;
    out.push({ key: pair.key, value: val });
  }
  return out;
}

function splitKeyValue(line: string): { key: string; rawValue: string } | null {
  let quote: '"' | "'" | null = null;
  let colonIdx = -1;
  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i];
    if (quote) {
      if (quote === '"' && ch === "\\") {
        i += 1;
        continue;
      }
      if (ch === quote) quote = null;
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      continue;
    }
    if (ch === ":" && (i + 1 === line.length || /\s/.test(line[i + 1] ?? ""))) {
      colonIdx = i;
      break;
    }
  }
  if (colonIdx <= 0) return null;
  const rawKey = line.slice(0, colonIdx).trim();
  const key = stripWrappingQuotes(rawKey);
  if (!key) return null;
  const rawValue = stripInlineComment(line.slice(colonIdx + 1)).trim();
  return { key, rawValue };
}

function getIndent(line: string): number {
  let count = 0;
  while (count < line.length && line[count] === " ") {
    count += 1;
  }
  return count;
}

function isCommentOrBlank(line: string): boolean {
  const trimmed = line.trim();
  return trimmed.length === 0 || trimmed.startsWith("#");
}

function parseScalarValue(rawValue: string): string | null {
  if (rawValue === "" || rawValue === "~" || rawValue === "null") return "";
  if (rawValue.startsWith("[") || rawValue.startsWith("{")) return null;
  return stripWrappingQuotes(rawValue);
}

/**
 * 轻量解析文档开头的 YAML Frontmatter（零第三方依赖）：
 * - 仅识别文件首行 `---` 至首个闭合 `---` 之间的属性块；
 * - 遇到未闭合、Tab 缩进、无冒号顶层行或语法损坏时返回空结果，交由调用方回退展示完整原文。
 */
export function parseFrontmatterPreview(content: string): FrontmatterPreviewResult {
  if (!content) return EMPTY_RESULT;
  const lines = content.replace(/\r\n/g, "\n").split("\n");
  const firstLine = (lines[0] ?? "").replace(/^\uFEFF/, "").trimEnd();
  if (firstLine !== "---") return EMPTY_RESULT;

  let closingIdx = -1;
  for (let i = 1; i < lines.length; i += 1) {
    if ((lines[i] ?? "").trimEnd() === "---") {
      closingIdx = i;
      break;
    }
  }
  if (closingIdx <= 1) return EMPTY_RESULT;

  const yamlLines = lines.slice(1, closingIdx);
  const entries: FrontmatterEntry[] = [];
  let idx = 0;

  while (idx < yamlLines.length) {
    const line = yamlLines[idx] ?? "";
    if (/^\t/.test(line)) return EMPTY_RESULT;
    if (isCommentOrBlank(line)) {
      idx += 1;
      continue;
    }
    if (getIndent(line) !== 0) return EMPTY_RESULT;

    const pair = splitKeyValue(line);
    if (!pair) return EMPTY_RESULT;

    const { key, rawValue } = pair;
    if (rawValue.startsWith("[")) {
      const items = parseFlowList(rawValue);
      if (!items) return EMPTY_RESULT;
      entries.push({ key, kind: "list", items });
      idx += 1;
      continue;
    }
    if (rawValue.startsWith("{")) {
      const subEntries = parseFlowObject(rawValue);
      if (!subEntries) return EMPTY_RESULT;
      entries.push({ key, kind: "object", entries: subEntries });
      idx += 1;
      continue;
    }

    if (rawValue === "|" || rawValue === ">") {
      const blockLines: string[] = [];
      let blockIndent: number | null = null;
      idx += 1;
      while (idx < yamlLines.length) {
        const nextLine = yamlLines[idx] ?? "";
        if (/^\t/.test(nextLine)) return EMPTY_RESULT;
        if (nextLine.trim().length === 0) {
          blockLines.push("");
          idx += 1;
          continue;
        }
        const nextIndent = getIndent(nextLine);
        if (nextIndent === 0) break;
        if (blockIndent === null) blockIndent = nextIndent;
        blockLines.push(nextLine.slice(Math.min(blockIndent, nextLine.length)));
        idx += 1;
      }
      const joined = rawValue === ">" ? blockLines.join(" ").trim() : blockLines.join("\n").trim();
      entries.push({ key, kind: "scalar", value: joined });
      continue;
    }

    if (rawValue.length > 0) {
      const scalar = parseScalarValue(rawValue);
      if (scalar === null) return EMPTY_RESULT;
      entries.push({ key, kind: "scalar", value: scalar });
      idx += 1;
      continue;
    }

    // rawValue 为空：向后收集同级 `- item` 列表或缩进子键值对象
    idx += 1;
    const listItems: string[] = [];
    const subEntries: { key: string; value: string }[] = [];
    let mode: "list" | "object" | null = null;

    while (idx < yamlLines.length) {
      const nextLine = yamlLines[idx] ?? "";
      if (/^\t/.test(nextLine)) return EMPTY_RESULT;
      if (isCommentOrBlank(nextLine)) {
        idx += 1;
        continue;
      }
      const indent = getIndent(nextLine);
      const trimmed = nextLine.trim();
      const isListItem = trimmed === "-" || trimmed.startsWith("- ");
      if (indent === 0 && !isListItem) break;
      if (isListItem && (mode === null || mode === "list")) {
        mode = "list";
        const itemRaw = stripInlineComment(trimmed.slice(1)).trim();
        if (itemRaw.length === 0) return EMPTY_RESULT;
        const cleaned = stripWrappingQuotes(itemRaw);
        if (cleaned === null) return EMPTY_RESULT;
        listItems.push(cleaned);
        idx += 1;
        continue;
      }
      if (indent > 0 && (mode === null || mode === "object")) {
        mode = "object";
        const subPair = splitKeyValue(trimmed);
        if (!subPair) return EMPTY_RESULT;
        let subValue = "";
        if (subPair.rawValue.startsWith("[")) {
          const nestedList = parseFlowList(subPair.rawValue);
          if (!nestedList) return EMPTY_RESULT;
          subValue = nestedList.join(", ");
        } else if (subPair.rawValue.startsWith("{")) {
          const nestedObj = parseFlowObject(subPair.rawValue);
          if (!nestedObj) return EMPTY_RESULT;
          subValue = nestedObj.map((entry) => `${entry.key}: ${entry.value}`).join(", ");
        } else if (subPair.rawValue.length === 0) {
          // 允许二级嵌套列表（如 author.tags:\n  - a）
          const nestedItems: string[] = [];
          let lookahead = idx + 1;
          while (lookahead < yamlLines.length) {
            const subLine = yamlLines[lookahead] ?? "";
            if (/^\t/.test(subLine)) return EMPTY_RESULT;
            if (isCommentOrBlank(subLine)) {
              lookahead += 1;
              continue;
            }
            const subIndent = getIndent(subLine);
            const subTrimmed = subLine.trim();
            if (subIndent <= indent || !subTrimmed.startsWith("- ")) break;
            const nestedVal = stripWrappingQuotes(stripInlineComment(subTrimmed.slice(2)).trim());
            if (nestedVal === null) return EMPTY_RESULT;
            nestedItems.push(nestedVal);
            lookahead += 1;
          }
          subValue = nestedItems.join(", ");
          idx = lookahead - 1;
        } else {
          const scalar = parseScalarValue(subPair.rawValue);
          if (scalar === null) return EMPTY_RESULT;
          subValue = scalar;
        }
        subEntries.push({ key: subPair.key, value: subValue });
        idx += 1;
        continue;
      }
      return EMPTY_RESULT;
    }

    if (mode === "list") {
      entries.push({ key, kind: "list", items: listItems });
    } else if (mode === "object") {
      entries.push({ key, kind: "object", entries: subEntries });
    } else {
      entries.push({ key, kind: "scalar", value: "" });
    }
  }

  if (entries.length === 0) return EMPTY_RESULT;

  return {
    hasFrontmatter: true,
    entries,
    bodyStartLineOffset: closingIdx + 1,
  };
}

export function isLineInFrontmatter(
  frontmatter: FrontmatterPreviewResult,
  lineNo: number | null | undefined,
): boolean {
  return (
    frontmatter.hasFrontmatter &&
    typeof lineNo === "number" &&
    lineNo >= 1 &&
    lineNo <= frontmatter.bodyStartLineOffset
  );
}
