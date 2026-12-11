/**
 * Cross-platform path normalization and adversarial path detection helpers (v3.3 M30).
 *
 * All internal logical paths (evidence_paths, ignore_paths, member_source_dirs,
 * document tree, concept relative_path) are canonicalized to POSIX `/` relative paths.
 * Windows adversarial path forms (drive-relative `D:foo`, UNC `\\server\share`,
 * device paths `\\?\...`, ADS `x.md:.md`, reserved device names `CON`/`NUL`/etc.)
 * are rejected platform-independently across Windows, macOS, and Linux.
 */

const WINDOWS_RESERVED_DEVICE_RE = /^(?:CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])(?:\.|$)/i;

/** Replaces all backslashes with POSIX forward slashes. */
export function toPosixPath(raw: string): string {
  return raw.replace(/\\/g, "/");
}

/**
 * Checks whether a single path segment is a Windows reserved device name
 * (CON, PRN, AUX, NUL, COM1-9, LPT1-9), with or without an extension.
 */
export function isWindowsReservedDeviceName(segment: string): boolean {
  const trimmed = segment.trim();
  if (!trimmed) return false;
  return WINDOWS_RESERVED_DEVICE_RE.test(trimmed);
}

/**
 * Checks whether a raw path string is an absolute path, UNC path, device path,
 * or Windows drive-prefixed / drive-relative path (e.g. `D:foo.md`, `C:\a`, `/etc/passwd`).
 */
export function isAbsoluteOrDrivePath(raw: string): boolean {
  const trimmed = raw.trim();
  if (!trimmed) return false;
  if (trimmed.startsWith("/") || trimmed.startsWith("\\")) {
    return true;
  }
  return /^[A-Za-z]:/.test(trimmed);
}

/**
 * Detects unsafe or adversarial relative path forms platform-independently.
 * Returns a short reason string if unsafe, or `null` if structurally safe.
 */
export function detectUnsafeRelPathReason(raw: string): string | null {
  if (!raw || raw.includes("\0")) {
    return "路径为空或包含非法空字节";
  }
  const trimmed = raw.trim();
  if (!trimmed) {
    return "路径不能为空";
  }
  if (trimmed.startsWith("/") || trimmed.startsWith("\\")) {
    return "禁止使用绝对路径、UNC 路径或设备路径";
  }
  if (/^[A-Za-z]:/.test(trimmed)) {
    return "禁止使用 Windows 盘符或盘符相对路径";
  }
  if (trimmed.includes(":")) {
    return "禁止在相对路径中使用冒号或 NTFS 备用数据流";
  }

  const unified = toPosixPath(trimmed)
    .replace(/^(\.\/)+/, "")
    .replace(/\/+$/, "");
  if (!unified) {
    return "路径不能为空";
  }

  const segments = unified.split("/");
  for (const segment of segments) {
    if (!segment || segment === "." || segment === "..") {
      return "禁止包含空段、当前目录或父目录穿越段";
    }
    if (isWindowsReservedDeviceName(segment)) {
      return `禁止使用 Windows 保留设备名（${segment}）`;
    }
    if (segment.endsWith(" ") || segment.endsWith(".")) {
      return "路径段禁止以空格或点号结尾";
    }
  }

  return null;
}

/**
 * Normalizes a relative path into clean POSIX format without leading `./`,
 * trailing `/`, or duplicate slashes.
 */
export function normalizePosixRelPath(raw: string): string {
  return toPosixPath(raw)
    .trim()
    .replace(/^(\.\/)+/, "")
    .replace(/\/+/g, "/")
    .replace(/\/+$/, "");
}
