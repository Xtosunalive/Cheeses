import type { SearchHomeHintItem, SearchHomeHintsResponse } from "@cheeses/shared";

export interface HomeHintDocInput {
  readonly title: string;
  readonly relative_path: string;
  readonly content_markdown?: string;
}

const MAX_HINT_CHARS = 24;
const MIN_HINT_CHARS = 2;

const STOPWORD_HINTS = new Set([
  "todo",
  "tbd",
  "note",
  "notes",
  "readme",
  "index",
  "summary",
  "overview",
  "untitled",
  "目录",
  "概述",
  "简介",
  "说明",
  "备注",
  "日记",
  "笔记",
  "总结",
  "草稿",
  "测试",
]);

function extractDirLabel(relativePath: string): string {
  const normalized = relativePath
    .replace(/\\/g, "/")
    .replace(/^(\.\/)+/, "")
    .replace(/^\/+/, "");
  const slashIdx = normalized.indexOf("/");
  return slashIdx > 0 ? normalized.slice(0, slashIdx) : "根目录";
}

function stripFrontmatter(markdown: string): string {
  const normalized = markdown.replace(/\r\n/g, "\n");
  return normalized.replace(/^---\n[\s\S]*?\n---\n?/, "");
}

function cleanHintText(raw: string): string {
  return raw
    .replace(/\[\[([^\]|]+)\|([^\]]+)\]\]/g, "$2")
    .replace(/\[\[([^\]]+)\]\]/g, "$1")
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    .replace(/^\s*(?:#{1,6}\s+|>\s*|[-*+]\s+|\d+\.\s+)/, "")
    .replace(/[*_`~]/g, "")
    .replace(/[:：]+/g, " ")
    .replace(/^(?:19|20)\d{2}[-/.](?:0?[1-9]|1[0-2])(?:[-/.](?:0?[1-9]|[12]\d|3[01]))?\s+/, "")
    .replace(/\s+/g, " ")
    .trim();
}

function isMeaninglessHint(text: string): boolean {
  const len = Array.from(text).length;
  if (len < MIN_HINT_CHARS || /^[\d\s\-_./:：]+$/.test(text)) {
    return true;
  }
  return STOPWORD_HINTS.has(text.toLowerCase());
}

function trimToConcisePhrase(cleaned: string): string | null {
  if (!cleaned) return null;
  if (Array.from(cleaned).length <= MAX_HINT_CHARS) {
    return isMeaninglessHint(cleaned) ? null : cleaned;
  }
  const clauses = cleaned
    .split(/[。！？；，,.!?;:：()（）【】[\]—–/|]+/)
    .map((part) => part.trim())
    .filter((part) => part.length > 0);
  for (const clause of clauses) {
    const len = Array.from(clause).length;
    if (len >= MIN_HINT_CHARS && len <= MAX_HINT_CHARS && !isMeaninglessHint(clause)) {
      return clause;
    }
  }
  const target = clauses[0] ?? cleaned;
  const words = target.split(" ").filter((w) => w.length > 0);
  if (words.length > 1) {
    let acc = "";
    for (const word of words) {
      const next = acc ? `${acc} ${word}` : word;
      if (Array.from(next).length > MAX_HINT_CHARS) break;
      acc = next;
    }
    if (acc && !isMeaninglessHint(acc)) return acc;
  }
  const sliced = Array.from(target).slice(0, MAX_HINT_CHARS).join("").trim();
  return isMeaninglessHint(sliced) ? null : sliced;
}

function collectDocCandidates(doc: HomeHintDocInput): string[] {
  const body = stripFrontmatter(doc.content_markdown ?? "");
  const rawCandidates: string[] = [];
  let inCodeFence = false;
  const bodyLines: string[] = [];

  for (const line of body.split("\n")) {
    const trimmed = line.trim();
    if (trimmed.startsWith("```")) {
      inCodeFence = !inCodeFence;
      continue;
    }
    if (inCodeFence || !trimmed || /^[-*_]{3,}$/.test(trimmed)) continue;
    if (/^#{1,2}\s+/.test(trimmed)) {
      rawCandidates.push(trimmed);
    } else {
      bodyLines.push(trimmed);
    }
  }
  for (const line of bodyLines.slice(0, 6)) {
    rawCandidates.push(line);
  }
  if (doc.title) {
    rawCandidates.push(doc.title);
  }

  const out: string[] = [];
  const seen = new Set<string>();
  for (const raw of rawCandidates) {
    const phrase = trimToConcisePhrase(cleanHintText(raw));
    if (!phrase) continue;
    const key = phrase.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(phrase);
  }
  return out;
}

export function deriveSearchHomeHints(
  docs: readonly HomeHintDocInput[],
  maxCount = 3,
): SearchHomeHintsResponse {
  if (docs.length === 0 || maxCount <= 0) {
    return { sample_terms: [] };
  }
  const sorted = [...docs].sort((a, b) => a.relative_path.localeCompare(b.relative_path));
  const pools = sorted.map((doc, idx) => ({
    idx,
    dirLabel: extractDirLabel(doc.relative_path),
    candidates: collectDocCandidates(doc),
  }));

  const sample_terms: SearchHomeHintItem[] = [];
  const seenQueries = new Set<string>();
  const usedDocs = new Set<number>();
  const usedDirs = new Set<string>();

  const tryPick = (pool: (typeof pools)[number]): boolean => {
    for (const q of pool.candidates) {
      const norm = q.toLowerCase();
      if (seenQueries.has(norm)) continue;
      seenQueries.add(norm);
      sample_terms.push({ query: q, dir_label: pool.dirLabel });
      usedDocs.add(pool.idx);
      usedDirs.add(pool.dirLabel);
      return true;
    }
    return false;
  };

  for (const pool of pools) {
    if (sample_terms.length >= maxCount) break;
    if (!usedDirs.has(pool.dirLabel)) tryPick(pool);
  }
  for (const pool of pools) {
    if (sample_terms.length >= maxCount) break;
    if (!usedDocs.has(pool.idx)) tryPick(pool);
  }
  while (sample_terms.length < maxCount) {
    let added = false;
    for (const pool of pools) {
      if (sample_terms.length >= maxCount) break;
      if (tryPick(pool)) added = true;
    }
    if (!added) break;
  }

  return { sample_terms };
}
