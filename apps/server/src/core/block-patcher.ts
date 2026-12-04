interface RawLine {
  readonly text: string;
  readonly ending: string;
}

export interface SplitFrontmatterResult {
  readonly hasFrontmatter: boolean;
  readonly frontmatterRaw: string;
  /** 1-based line number in the file where the YAML content inside frontmatter starts */
  readonly frontmatterStartLine: number;
  readonly bodyRaw: string;
  readonly eol: string;
  /** Exact closing frontmatter delimiter line + newline, for lossless reassembly */
  readonly frontmatterPrefix: string;
}

export interface ExtractedConceptBody {
  readonly keyPoints: string[];
  readonly freeBody: string;
  readonly hasKeyPointsHeading: boolean;
}

function detectEol(text: string): string {
  return text.includes("\r\n") ? "\r\n" : "\n";
}

function splitLinesPreservingEndings(text: string): RawLine[] {
  if (text.length === 0) {
    return [];
  }
  const lines: RawLine[] = [];
  const regex = /\r\n|\n/g;
  let lastIndex = 0;
  let match: RegExpExecArray | null = regex.exec(text);
  while (match !== null) {
    lines.push({
      text: text.slice(lastIndex, match.index),
      ending: match[0],
    });
    lastIndex = match.index + match[0].length;
    match = regex.exec(text);
  }
  if (lastIndex < text.length) {
    lines.push({
      text: text.slice(lastIndex),
      ending: "",
    });
  }
  return lines;
}

function joinRawLines(lines: readonly RawLine[]): string {
  let out = "";
  for (const line of lines) {
    out += line.text + line.ending;
  }
  return out;
}

interface FenceState {
  char: "`" | "~";
  length: number;
}

function updateFenceState(lineText: string, state: FenceState | null): FenceState | null {
  if (state === null) {
    const openMatch = /^ {0,3}(`{3,}|~{3,})/.exec(lineText);
    if (openMatch?.[1]) {
      const marker = openMatch[1];
      const char = marker[0] as "`" | "~";
      // CommonMark: backtick info strings cannot contain backticks
      if (char === "`" && lineText.slice(openMatch[0].length).includes("`")) {
        return null;
      }
      return { char, length: marker.length };
    }
    return null;
  }

  const closeRegex = new RegExp(`^ {0,3}${state.char}{${state.length},}[ \\t]*$`);
  if (closeRegex.test(lineText)) {
    return null;
  }
  return state;
}

const KEY_POINTS_HEADING_RE = /^##\s+要点\s*$/;
const FREEFORM_HEADING_RE = /^##\s+说明与思考\s*$/;
const LEVEL_1_OR_2_HEADING_RE = /^#{1,2}\s+/;
const LEVEL_1_HEADING_RE = /^#\s+/;

interface SectionRange {
  startIdx: number;
  endIdx: number;
}

/**
 * 在区块范围内查找指定二级标题（跳过围栏代码块——围栏内的假标题不生效）。
 */
function findHeadingRangeOutsideFences(
  lines: readonly RawLine[],
  headingRe: RegExp,
  fromIdx: number,
): SectionRange | null {
  let fence: FenceState | null = null;
  let startIdx = -1;

  for (let i = fromIdx; i < lines.length; i++) {
    const lineText = lines[i]!.text;
    const wasInFence = fence !== null;
    fence = updateFenceState(lineText, fence);
    if (wasInFence || fence !== null) {
      continue;
    }

    if (startIdx === -1) {
      if (headingRe.test(lineText)) {
        startIdx = i;
      }
    } else if (LEVEL_1_OR_2_HEADING_RE.test(lineText)) {
      return { startIdx, endIdx: i };
    }
  }

  if (startIdx !== -1) {
    return { startIdx, endIdx: lines.length };
  }
  return null;
}

function findKeyPointsRange(lines: readonly RawLine[]): SectionRange | null {
  return findHeadingRangeOutsideFences(lines, KEY_POINTS_HEADING_RE, 0);
}

function findFirstH1Index(lines: readonly RawLine[]): number {
  let fence: FenceState | null = null;
  for (let i = 0; i < lines.length; i++) {
    const lineText = lines[i]!.text;
    const wasInFence = fence !== null;
    fence = updateFenceState(lineText, fence);
    if (wasInFence || fence !== null) {
      continue;
    }
    if (LEVEL_1_HEADING_RE.test(lineText)) {
      return i;
    }
  }
  return -1;
}

/**
 * Splits a concept Markdown file into YAML frontmatter and body while preserving
 * exact line offsets (for EC-04 line-number reporting) and exact body bytes.
 */
export function splitMarkdownFrontmatter(raw: string): SplitFrontmatterResult {
  const clean = raw.startsWith("\uFEFF") ? raw.slice(1) : raw;
  const eol = detectEol(clean);
  const openMatch = /^---[ \t]*(\r\n|\n)/.exec(clean);
  if (!openMatch) {
    return {
      hasFrontmatter: false,
      frontmatterRaw: "",
      frontmatterStartLine: 1,
      bodyRaw: clean,
      eol,
      frontmatterPrefix: "",
    };
  }

  const afterOpen = openMatch[0].length;
  const rest = clean.slice(afterOpen);
  const lines = splitLinesPreservingEndings(rest);

  let consumedChars = 0;
  for (const line of lines) {
    if (/^---[ \t]*$/.test(line.text)) {
      const frontmatterRaw = rest.slice(0, consumedChars);
      const bodyStartInRest = consumedChars + line.text.length + line.ending.length;
      const bodyRaw = rest.slice(bodyStartInRest);
      return {
        hasFrontmatter: true,
        frontmatterRaw,
        frontmatterStartLine: 2,
        bodyRaw,
        eol,
        frontmatterPrefix: clean.slice(0, afterOpen + bodyStartInRest),
      };
    }
    consumedChars += line.text.length + line.ending.length;
  }

  // Opening `---` was present without closing `---`
  return {
    hasFrontmatter: false,
    frontmatterRaw: "",
    frontmatterStartLine: 1,
    bodyRaw: clean,
    eol,
    frontmatterPrefix: "",
  };
}

/**
 * Extracts structured `## 要点` bullet points and the read-only free body markdown
 * from a concept page body, skipping fenced code blocks.
 */
export function extractKeyPointsAndFreeBody(bodyRaw: string): ExtractedConceptBody {
  const lines = splitLinesPreservingEndings(bodyRaw);
  const range = findKeyPointsRange(lines);

  if (!range) {
    const h1Idx = findFirstH1Index(lines);
    const remaining = h1Idx === -1 ? lines : lines.filter((_, idx) => idx !== h1Idx);
    return {
      keyPoints: [],
      freeBody: joinRawLines(remaining).trim(),
      hasKeyPointsHeading: false,
    };
  }

  const keyPoints: string[] = [];
  let fence: FenceState | null = null;
  for (let i = range.startIdx + 1; i < range.endIdx; i++) {
    const lineText = lines[i]!.text;
    const wasInFence = fence !== null;
    fence = updateFenceState(lineText, fence);
    if (wasInFence || fence !== null) {
      continue;
    }
    const bulletMatch = /^\s*(?:[-*+]|\d+\.)\s+(.+)$/.exec(lineText);
    if (bulletMatch?.[1]) {
      const cleaned = bulletMatch[1].trim();
      if (cleaned.length > 0) {
        keyPoints.push(cleaned);
      }
    }
  }

  const h1Idx = findFirstH1Index(lines);
  const freeLines = lines.filter((_, idx) => {
    if (idx >= range.startIdx && idx < range.endIdx) {
      return false;
    }
    if (idx === h1Idx && h1Idx < range.startIdx) {
      return false;
    }
    return true;
  });

  return {
    keyPoints,
    freeBody: joinRawLines(freeLines).trim(),
    hasKeyPointsHeading: true,
  };
}

/**
 * Block-level patcher for concept page `## 要点` section (docs/03 §2.5 second protection line).
 *
 * Rules:
 * 1. Skips fenced code blocks (``` / ~~~) so fake `## 要点` headings inside code examples are immune.
 * 2. Replaces ONLY the first `/^##\s+要点\s*$/` block up to the next `/^#{1,2}\s+/` heading (or EOF).
 * 3. Preserves EVERY SINGLE BYTE outside the `## 要点` block (including `## 说明与思考`, tables,
 *    custom subheadings, trailing blank lines, and line-ending style).
 * 4. If the user deleted `## 要点` in Obsidian, safely inserts the new `## 要点` block right after
 *    the `# <Title>` heading without erasing any existing free body content.
 */
export function patchConceptKeyPoints(
  bodyRaw: string,
  keyPoints: readonly string[],
  conceptName: string,
): string {
  const eol = detectEol(bodyRaw);
  const lines = splitLinesPreservingEndings(bodyRaw);
  const bulletLines = keyPoints.map((pt) => `- ${pt.trim()}`);
  const range = findKeyPointsRange(lines);

  if (range) {
    // Preserve blank lines immediately preceding the next heading so spacing stays byte-identical.
    let trailingBlanksStart = range.endIdx;
    if (range.endIdx < lines.length) {
      while (
        trailingBlanksStart > range.startIdx + 1 &&
        lines[trailingBlanksStart - 1]!.text.trim() === ""
      ) {
        trailingBlanksStart--;
      }
    }

    const before = joinRawLines(lines.slice(0, range.startIdx));
    const after = joinRawLines(lines.slice(trailingBlanksStart));

    const lastReplacedLine = lines[trailingBlanksStart - 1];
    const hasAfter = trailingBlanksStart < lines.length;
    const endingAfterBullets = hasAfter ? eol : (lastReplacedLine?.ending ?? eol);

    const replacement = `## 要点${eol}${bulletLines.join(eol)}${endingAfterBullets}`;
    return before + replacement + after;
  }

  // `## 要点` heading was missing: safely insert after `# <Title>` (or prepend) without losing body.
  const h1Idx = findFirstH1Index(lines);
  if (h1Idx !== -1) {
    const beforeH1 = joinRawLines(lines.slice(0, h1Idx));
    const h1Line = lines[h1Idx]!;
    const h1Rendered = h1Line.text + (h1Line.ending || eol);
    const restLines = lines.slice(h1Idx + 1);
    const restText = joinRawLines(restLines);

    if (restLines.length === 0) {
      return `${beforeH1}${h1Rendered}${eol}## 要点${eol}${bulletLines.join(eol)}${eol}`;
    }

    const nextIsBlank = restLines[0]!.text.trim() === "";
    const separatorBeforeRest = nextIsBlank ? eol : `${eol}${eol}`;
    return `${beforeH1}${h1Rendered}${eol}## 要点${eol}${bulletLines.join(eol)}${separatorBeforeRest}${restText}`;
  }

  // No `# Title` heading found at all
  if (bodyRaw.trim().length === 0) {
    return `${eol}# ${conceptName}${eol}${eol}## 要点${eol}${bulletLines.join(eol)}${eol}`;
  }
  const leadingSeparator =
    bodyRaw.startsWith("\n") || bodyRaw.startsWith("\r\n") ? eol : `${eol}${eol}`;
  return `${eol}# ${conceptName}${eol}${eol}## 要点${eol}${bulletLines.join(eol)}${leadingSeparator}${bodyRaw}`;
}

/**
 * Generates initial concept page body markdown for a newly created / confirmed concept.
 */
export function buildInitialConceptBody(conceptName: string, keyPoints: readonly string[]): string {
  const bullets = keyPoints.map((pt) => `- ${pt.trim()}`).join("\n");
  return `\n# ${conceptName}\n\n## 要点\n${bullets}\n\n## 说明与思考\n`;
}

/**
 * LLM Wiki 正文落盘路径（契约 06 §2.3 双区隔离第 2 条，ADR-052；M9 接线）：
 * 仅更新 `## 说明与思考` 区块——
 * - `fill`：原自由正文为空（或区块刚建立）时填充草稿内容；
 * - `append`：追加到现有自由正文末尾，原有字节逐字节保留（必要时补一个空行分隔）。
 * frontmatter 与 `## 要点` 区块（以及区块外的任何内容）逐字节不变；围栏代码块内的
 * 假标题（如代码示例中的 `## 说明与思考`）不生效。区块缺失时在正文末尾新建该区块。
 */
export function applyWikiToFreeform(
  bodyRaw: string,
  wikiMarkdown: string,
  mode: WikiFreeformMode,
): string {
  const eol = detectEol(bodyRaw);
  const lines = splitLinesPreservingEndings(bodyRaw);
  const wiki = wikiMarkdown.trim();

  const range = findHeadingRangeOutsideFences(lines, FREEFORM_HEADING_RE, 0);
  if (!range) {
    // 区块缺失：在正文末尾新建 `## 说明与思考` 区块（fill/append 行为一致）
    if (bodyRaw.trim().length === 0) {
      return `## 说明与思考${eol}${wiki}${eol}`;
    }
    const baseEndsWithNewline = /\r?\n$/.test(bodyRaw);
    const base = baseEndsWithNewline ? bodyRaw : `${bodyRaw}${eol}`;
    return `${base}${eol}## 说明与思考${eol}${wiki}${eol}`;
  }

  const before = joinRawLines(lines.slice(0, range.startIdx + 1)); // 含标题行自身换行
  const after = joinRawLines(lines.slice(range.endIdx)); // 区块终止标题及其后内容

  // 保留区块末尾紧邻的空行（字节礼貌：与 patchConceptKeyPoints 同纪律）
  let interiorEnd = range.endIdx;
  while (interiorEnd > range.startIdx + 1 && lines[interiorEnd - 1]!.text.trim() === "") {
    interiorEnd--;
  }
  const preservedTrailingBlanks = joinRawLines(lines.slice(interiorEnd, range.endIdx));
  const interiorLines = lines.slice(range.startIdx + 1, interiorEnd);
  const interiorRaw = joinRawLines(interiorLines);

  if (mode === "fill" || interiorRaw.trim().length === 0) {
    // fill：整段替换为草稿（空区块的 append 等价于 fill）
    return `${before}${eol}${wiki}${eol}${preservedTrailingBlanks}${after}`;
  }

  // append：原有字节逐字节保留，草稿接在内容末尾（无结尾空行时补一个空行分隔）
  const lastInteriorLine = interiorLines[interiorLines.length - 1]!;
  const separator = lastInteriorLine.text.trim() === "" ? "" : eol;
  return `${before}${interiorRaw}${separator}${wiki}${eol}${preservedTrailingBlanks}${after}`;
}

export type WikiFreeformMode = "fill" | "append";

/**
 * 自由正文「有效为空」判定（M9 Wiki fill/append 建议模式与 fill 落盘门共用）：
 * 仅含 `## 说明与思考` 区块标题行（新建概念页初始形态）或纯空白视为空。
 */
export function isFreeBodyEffectivelyEmpty(freeBody: string): boolean {
  const withoutHeading = freeBody
    .split(/\r?\n/)
    .filter((line) => !FREEFORM_HEADING_RE.test(line))
    .join("\n")
    .trim();
  return withoutHeading.length === 0;
}
