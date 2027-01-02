import { MAX_SUMMARY_LENGTH } from "./constants.js";

/**
 * 清理 Markdown 常见标记并将多行空白折叠为单空格（纯函数、零 I/O）。
 * 供待确认概念无模型首句兜底、搜索原段「存为概念」与划词快速新建共享。
 */
function stripInlineMarkdownNoise(raw: string): string {
  const cleanedLines = raw
    .replace(/\r\n/g, "\n")
    .split("\n")
    .map((line) =>
      line
        .trim()
        .replace(/^#{1,6}\s+/, "")
        .replace(/^>+\s*/, "")
        .replace(/^(?:[-*+]|\d+[.)])\s+/, ""),
    )
    .filter((line) => line.length > 0 && !/^```/.test(line));

  return cleanedLines
    .join(" ")
    .replace(/\[\[([^\]|]+)\|([^\]]+)\]\]/g, "$2")
    .replace(/\[\[([^\]]+)\]\]/g, "$1")
    .replace(/!\[([^\]]*)\]\([^)]+\)/g, "$1")
    .replace(/\[([^\]]+)\]\([^)]+\)/g, "$1")
    .replace(/`([^`]+)`/g, "$1")
    .replace(/(\*\*|__)(.*?)\1/g, "$2")
    .replace(/(\*|_)(.*?)\1/g, "$2")
    .replace(/\s+/g, " ")
    .trim();
}

function findFirstSentenceEndIndex(text: string): number {
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if (ch === "。" || ch === "！" || ch === "？") {
      return i + 1;
    }
    if (ch === "." || ch === "!" || ch === "?") {
      const next = text[i + 1];
      const prev = text[i - 1];
      const isDecimalOrVersion =
        ch === "." &&
        prev !== undefined &&
        next !== undefined &&
        /\d/.test(prev) &&
        /\d/.test(next);
      if (isDecimalOrVersion) continue;
      if (next === undefined || /\s/.test(next)) {
        return i + 1;
      }
    }
  }
  return text.length;
}

/**
 * 提取原文摘录/正文片段的首句并按 `maxLength`（默认 `MAX_SUMMARY_LENGTH` = 140 字符）安全截断。
 * - 空串或仅含空白/纯 Markdown 语法噪音时返回 `""`；
 * - 优先在首个中英文句末标点（`。！？` 或后跟空白/结尾的 `.!?`，跳过版本号/小数点）切分；
 * - 按 Unicode 码点安全截断，绝不拆断代理对或超出 `MAX_SUMMARY_LENGTH`。
 */
export function extractFirstSentenceFallback(
  raw: string | null | undefined,
  maxLength = MAX_SUMMARY_LENGTH,
): string {
  if (!raw || maxLength <= 0) return "";
  const cleaned = stripInlineMarkdownNoise(raw);
  if (cleaned.length === 0) return "";
  const sentence = cleaned.slice(0, findFirstSentenceEndIndex(cleaned)).trim();
  const chars = Array.from(sentence);
  if (chars.length <= maxLength) {
    return sentence;
  }
  return chars.slice(0, maxLength).join("").trimEnd();
}
