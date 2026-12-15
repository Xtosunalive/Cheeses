import { normalizeDisplayDate } from "./format-time";

type PropertyRichSegment =
  | { readonly key: string; readonly kind: "text"; readonly text: string }
  | {
      readonly key: string;
      readonly kind: "link";
      readonly url: string;
      readonly label: string;
    };

export type NormalizedPropertyValue =
  | { readonly kind: "empty" }
  | { readonly kind: "link"; readonly url: string; readonly label: string; readonly raw: string }
  | { readonly kind: "date"; readonly display: string; readonly raw: string }
  | { readonly kind: "number"; readonly display: string; readonly raw: string }
  | { readonly kind: "rich_text"; readonly segments: PropertyRichSegment[]; readonly raw: string }
  | { readonly kind: "text"; readonly text: string; readonly isLong: boolean };

const PURE_URL_RE = /^https?:\/\/[^\s<>()（）【】「」《》，。；：！？]+$/i;
const MARKDOWN_LINK_ONLY_RE = /^\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)$/i;
const BARE_HOST_URL_RE =
  /^(?:[a-z0-9-]+\.)+(?:com|org|net|io|dev|cn|ai|app|co|me|gg|edu|gov|xyz|top|cc|tv|sh|so)(?:\/[^\s<>()（）【】「」《》，。；：！？]*)?$/i;
const NUMBER_RE = /^-?\d+(?:\.\d+)?$/;
const INLINE_TOKEN_RE =
  /\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)|(https?:\/\/[^\s<>()（）【】「」《》，。；：！？]+)/gi;
const TRAILING_PUNCT_RE = /[.,;:!?)）\]】，。；：！？]+$/;
const LONG_TEXT_THRESHOLD = 48;

export function formatCompactUrl(url: string): string {
  return url.replace(/^https?:\/\/(?:www\.)?/i, "").replace(/\/$/, "");
}

function splitInlineLinks(raw: string): PropertyRichSegment[] | null {
  const segments: PropertyRichSegment[] = [];
  let lastIndex = 0;
  let foundLink = false;

  for (const match of raw.matchAll(INLINE_TOKEN_RE)) {
    const index = match.index ?? 0;
    if (index > lastIndex) {
      segments.push({ key: `t-${lastIndex}`, kind: "text", text: raw.slice(lastIndex, index) });
    }
    const mdLabel = match[1];
    const mdUrl = match[2];
    const rawUrl = match[3];

    if (mdLabel && mdUrl) {
      foundLink = true;
      segments.push({
        key: `l-${index}`,
        kind: "link",
        url: mdUrl,
        label: mdLabel.trim() || formatCompactUrl(mdUrl),
      });
      lastIndex = index + match[0].length;
    } else if (rawUrl) {
      const cleanedUrl = rawUrl.replace(TRAILING_PUNCT_RE, "");
      const trailing = rawUrl.slice(cleanedUrl.length);
      foundLink = true;
      segments.push({
        key: `l-${index}`,
        kind: "link",
        url: cleanedUrl,
        label: formatCompactUrl(cleanedUrl),
      });
      if (trailing) {
        segments.push({ key: `t-${index + cleanedUrl.length}`, kind: "text", text: trailing });
      }
      lastIndex = index + match[0].length;
    }
  }

  if (!foundLink) return null;
  if (lastIndex < raw.length) {
    segments.push({ key: `t-${lastIndex}`, kind: "text", text: raw.slice(lastIndex) });
  }
  return segments;
}

/**
 * 全站实体属性值展示归一化唯一入口（文档属性 Frontmatter 与概念自定义属性共用）：
 * - 纯 URL、`[文本](url)` 与常见无协议域名统一识别为可点链接；
 * - 含内联 URL 的说明文本拆分出可点链接并保留说明；
 * - 各类日期/ISO 时间戳经 `normalizeDisplayDate` 统一为 `YYYY-MM-DD` 或 `YYYY-MM-DD HH:mm`；
 * - 原始 `.md` 与持久化真身零改动。
 */
export function parsePropertyValue(raw: string | null | undefined): NormalizedPropertyValue {
  if (raw === null || raw === undefined) return { kind: "empty" };
  const trimmed = raw.trim();
  if (!trimmed) return { kind: "empty" };

  if (PURE_URL_RE.test(trimmed)) {
    return { kind: "link", url: trimmed, label: formatCompactUrl(trimmed), raw: trimmed };
  }

  const mdOnly = MARKDOWN_LINK_ONLY_RE.exec(trimmed);
  if (mdOnly?.[1] && mdOnly[2]) {
    return {
      kind: "link",
      url: mdOnly[2],
      label: mdOnly[1].trim() || formatCompactUrl(mdOnly[2]),
      raw: trimmed,
    };
  }

  if (BARE_HOST_URL_RE.test(trimmed)) {
    const url = `https://${trimmed}`;
    return { kind: "link", url, label: formatCompactUrl(url), raw: trimmed };
  }

  const normalizedDate = normalizeDisplayDate(trimmed);
  if (normalizedDate) {
    return { kind: "date", display: normalizedDate, raw: trimmed };
  }

  if (NUMBER_RE.test(trimmed)) {
    return { kind: "number", display: trimmed, raw: trimmed };
  }

  const richSegments = splitInlineLinks(trimmed);
  if (richSegments) {
    return { kind: "rich_text", segments: richSegments, raw: trimmed };
  }

  return { kind: "text", text: trimmed, isLong: trimmed.length > LONG_TEXT_THRESHOLD };
}
