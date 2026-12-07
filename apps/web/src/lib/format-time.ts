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
  const pad = (n: number) => String(n).padStart(2, "0");
  const datePart = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  const timePart = options?.withSeconds
    ? `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`
    : `${pad(d.getHours())}:${pad(d.getMinutes())}`;
  return `${datePart} ${timePart}`;
}
