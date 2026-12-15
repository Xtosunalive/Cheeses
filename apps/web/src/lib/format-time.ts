function pad2(n: number): string {
  return String(n).padStart(2, "0");
}

const DATE_ONLY_RE = /^(\d{4})[-/年](\d{1,2})[-/月](\d{1,2})日?$/;
const DATE_TIME_LOCAL_RE =
  /^(\d{4})[-/年](\d{1,2})[-/月](\d{1,2})日?[ T](\d{1,2}):(\d{2})(?::(\d{2}))?$/;
const ISO_WITH_TZ_RE =
  /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:?\d{2})$/i;

/**
 * 将 ISO-8601 时间戳格式化为本地可读时间（`YYYY-MM-DD HH:mm` 或 `YYYY-MM-DD HH:mm:ss`），
 * 避免在界面直接裸露带 `T` / `Z` 的工程时间串。
 */
export function formatLocalDateTime(
  raw: string | null | undefined,
  options?: { readonly withSeconds?: boolean },
): string {
  if (!raw) return "";
  const d = new Date(raw);
  if (Number.isNaN(d.getTime())) return raw;
  const datePart = `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
  const timePart = options?.withSeconds
    ? `${pad2(d.getHours())}:${pad2(d.getMinutes())}:${pad2(d.getSeconds())}`
    : `${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
  return `${datePart} ${timePart}`;
}

/**
 * 将日期或 ISO-8601 时间戳格式化为本地日期（`YYYY-MM-DD`）。
 * 纯日期串直接规范化，避免 `new Date("YYYY-MM-DD")` 按 UTC 解析在负时区产生跨日偏移。
 */
export function formatLocalDate(raw: string | null | undefined): string {
  if (!raw) return "";
  const trimmed = raw.trim();
  const dateOnly = DATE_ONLY_RE.exec(trimmed);
  if (dateOnly) {
    return `${dateOnly[1]}-${pad2(Number(dateOnly[2]))}-${pad2(Number(dateOnly[3]))}`;
  }
  const d = new Date(trimmed);
  if (Number.isNaN(d.getTime())) return trimmed;
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
}

/** 将 ISO-8601 时间戳格式化为本地时钟（`HH:mm:ss`），供实时日志行使用。 */
export function formatLocalTime(raw: string | null | undefined): string {
  if (!raw) return "";
  const d = new Date(raw);
  if (Number.isNaN(d.getTime())) return raw;
  return `${pad2(d.getHours())}:${pad2(d.getMinutes())}:${pad2(d.getSeconds())}`;
}

/**
 * 实体属性展示用日期/时间归一化：
 * - `2026/8/21` / `2026-08-21` / `2026年8月21日` → `2026-08-21`
 * - `2026/08/21 08:08` / `2026-08-21T08:08:00Z` / `+08:00` → `2026-08-21 HH:mm`
 * - 非日期串返回 `null`。
 */
export function normalizeDisplayDate(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;

  const dateOnly = DATE_ONLY_RE.exec(trimmed);
  if (dateOnly) {
    const month = Number(dateOnly[2]);
    const day = Number(dateOnly[3]);
    if (month < 1 || month > 12 || day < 1 || day > 31) return null;
    return `${dateOnly[1]}-${pad2(month)}-${pad2(day)}`;
  }

  const localDt = DATE_TIME_LOCAL_RE.exec(trimmed);
  if (localDt) {
    const month = Number(localDt[2]);
    const day = Number(localDt[3]);
    const hour = Number(localDt[4]);
    const minute = Number(localDt[5]);
    if (month < 1 || month > 12 || day < 1 || day > 31 || hour > 23 || minute > 59) return null;
    return `${localDt[1]}-${pad2(month)}-${pad2(day)} ${pad2(hour)}:${pad2(minute)}`;
  }

  if (ISO_WITH_TZ_RE.test(trimmed)) {
    const d = new Date(trimmed);
    if (Number.isNaN(d.getTime())) return null;
    return formatLocalDateTime(trimmed);
  }

  return null;
}
