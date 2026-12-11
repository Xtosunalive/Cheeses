import { parse as parseYaml } from "yaml";

const INLINE_TAG_REGEX = /(?:^|[\s(（[【,，;；])#([^\s#[\]()（）{}<>`"'.,，。;；:：!?！？]+)/gu;
const PURE_NUMERIC_TAG_REGEX = /^\d+$/;

function normalizeTagToken(raw: string): string | null {
  const cleaned = raw.trim().replace(/^#+/, "").trim();
  if (!cleaned || cleaned.length > 48) return null;
  if (PURE_NUMERIC_TAG_REGEX.test(cleaned)) return null;
  return cleaned;
}

/**
 * Extracts Obsidian-compatible tags from a source Markdown document (read-only):
 * 1. YAML frontmatter `tags:` (array or comma/space-separated string)
 * 2. Inline `#tag` outside fenced code blocks and inline code spans
 *
 * Fail-soft on malformed YAML in ordinary user notes so document preview never breaks.
 * Placed in `core/` (v2.3 M21) so both `documents` and `ontology` consume it without a domain cycle.
 */
export function extractSourceTags(markdown: string): string[] {
  const normalized = markdown.replace(/\r\n/g, "\n");
  const seen = new Set<string>();
  const ordered: string[] = [];

  const pushTag = (raw: string) => {
    const token = normalizeTagToken(raw);
    if (!token || seen.has(token)) return;
    seen.add(token);
    ordered.push(token);
  };

  let body = normalized;
  const fmMatch = /^---\n([\s\S]*?)\n---(?:\n|$)/.exec(normalized);
  if (fmMatch?.[1] !== undefined) {
    body = normalized.slice(fmMatch[0].length);
    try {
      const parsed = parseYaml(fmMatch[1]) as Record<string, unknown> | null;
      const rawTags = parsed?.tags ?? parsed?.tag;
      if (Array.isArray(rawTags)) {
        for (const item of rawTags) {
          if (typeof item === "string" || typeof item === "number") {
            pushTag(String(item));
          }
        }
      } else if (typeof rawTags === "string") {
        for (const part of rawTags.split(/[,，\s]+/)) {
          pushTag(part);
        }
      }
    } catch {
      // Ignore malformed YAML in ordinary user notes
    }
  }

  let activeFence: string | null = null;
  for (const line of body.split(/\r?\n/)) {
    const trimmed = line.trimStart();
    const fenceMatch = /^(`{3,}|~{3,})/.exec(trimmed);
    const marker = fenceMatch?.[1];
    if (marker) {
      const fenceChar = marker.charAt(0);
      if (!activeFence) {
        activeFence = fenceChar;
      } else if (fenceChar === activeFence) {
        activeFence = null;
      }
      continue;
    }
    if (activeFence !== null) {
      continue;
    }

    // Strip inline code spans and URLs before scanning inline #tags
    const sanitized = line.replace(/`[^`]*`/g, " ").replace(/https?:\/\/\S+/gi, " ");

    INLINE_TAG_REGEX.lastIndex = 0;
    let match: RegExpExecArray | null = null;
    while (true) {
      match = INLINE_TAG_REGEX.exec(sanitized);
      if (!match) break;
      const candidate = match[1];
      if (candidate) {
        pushTag(candidate);
      }
    }
  }

  return ordered;
}
