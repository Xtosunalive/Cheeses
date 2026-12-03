import fs from "node:fs";
import path from "node:path";
import { CheesesError } from "@cheeses/shared";
import writeFileAtomic from "write-file-atomic";
import { parseDocument } from "yaml";

/**
 * `.cheeses/local-mounts.yaml`（本机非入库运行层，契约 06 §2.5 / §一区 3）：
 * - 本机绝对路径映射与监听偏好绝不入 Git（`.cheeses/` 强制 `.gitignore`）；
 * - `0.2` 仅实现 `watcher.enabled` 持久化；`mounts: Record<alias, absolutePath>`
 *   结构按 ADR-042 预留给 `1.1+` 外部只读源挂载；
 * - 文件缺失视为默认（监听开启、零挂载）；YAML 语法损坏 fail-closed 抛 422，
 *   绝不静默回退默认值（反假零）。
 */

const CHEESES_DIR_NAME = ".cheeses";
const LOCAL_MOUNTS_FILE_NAME = "local-mounts.yaml";

export interface LocalMountsConfig {
  readonly watcherEnabled: boolean;
  readonly mounts: Record<string, string>;
}

function localMountsFilePath(libraryRealDir: string): string {
  return path.join(fs.realpathSync(libraryRealDir), CHEESES_DIR_NAME, LOCAL_MOUNTS_FILE_NAME);
}

/** 宽容读取 watcher.enabled：接受 boolean 与 "true"/"false" 字符串；其余值 fail-closed。 */
function parseWatcherEnabled(value: unknown): boolean {
  if (value === undefined) {
    return true;
  }
  if (typeof value === "boolean") {
    return value;
  }
  if (value === "true") {
    return true;
  }
  if (value === "false") {
    return false;
  }
  throw new CheesesError(
    422,
    "VALIDATION_ERROR",
    "local-mounts.yaml 中 watcher.enabled 仅接受 true / false，本机配置已损坏。",
    {
      details: [
        {
          file: `${CHEESES_DIR_NAME}/${LOCAL_MOUNTS_FILE_NAME}`,
          field: "watcher.enabled",
          message: `无法识别的监听开关值 "${String(value)}"`,
        },
      ],
      remediation: "请修正或删除 .cheeses/local-mounts.yaml 后重试。",
    },
  );
}

/** 宽容读取 mounts 映射：缺省为空；键值非字符串 fail-closed（1.1+ 外部挂载预留结构）。 */
function parseMounts(value: unknown): Record<string, string> {
  if (value === undefined) {
    return {};
  }
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new CheesesError(
      422,
      "VALIDATION_ERROR",
      "local-mounts.yaml 中 mounts 必须为「逻辑别名 → 本机绝对路径」映射。",
      {
        details: [
          {
            file: `${CHEESES_DIR_NAME}/${LOCAL_MOUNTS_FILE_NAME}`,
            field: "mounts",
            message: "mounts 不是合法映射",
          },
        ],
        remediation: "请修正或删除 .cheeses/local-mounts.yaml 后重试。",
      },
    );
  }
  const mounts: Record<string, string> = {};
  for (const [alias, absPath] of Object.entries(value as Record<string, unknown>)) {
    if (typeof absPath !== "string" || absPath.trim().length === 0) {
      throw new CheesesError(
        422,
        "VALIDATION_ERROR",
        `local-mounts.yaml 中挂载 "${alias}" 的路径必须为非空字符串。`,
        {
          details: [
            {
              file: `${CHEESES_DIR_NAME}/${LOCAL_MOUNTS_FILE_NAME}`,
              field: `mounts.${alias}`,
              message: "挂载路径缺失或类型非法",
            },
          ],
          remediation: "请修正或删除 .cheeses/local-mounts.yaml 后重试。",
        },
      );
    }
    mounts[alias] = absPath;
  }
  return mounts;
}

/**
 * Loads `<library>/.cheeses/local-mounts.yaml` (lenient parse, fail-closed on broken YAML).
 * Missing file -> `{ watcherEnabled: true, mounts: {} }`.
 */
export function loadLocalMounts(libraryRealDir: string): LocalMountsConfig {
  const filePath = localMountsFilePath(libraryRealDir);
  if (!fs.existsSync(filePath)) {
    return { watcherEnabled: true, mounts: {} };
  }

  let rawText: string;
  try {
    rawText = fs.readFileSync(filePath, "utf8");
  } catch (err) {
    throw new CheesesError(422, "VALIDATION_ERROR", "local-mounts.yaml 无法读取（fail-closed）。", {
      details: [
        {
          file: `${CHEESES_DIR_NAME}/${LOCAL_MOUNTS_FILE_NAME}`,
          message: err instanceof Error ? err.message : String(err),
        },
      ],
      remediation: "请检查文件权限，或删除该文件后重试（删除即恢复默认监听开启）。",
    });
  }

  const doc = parseDocument(rawText);
  if (doc.errors.length > 0 || doc.contents === undefined) {
    const first = doc.errors[0];
    throw new CheesesError(
      422,
      "VALIDATION_ERROR",
      `local-mounts.yaml 解析失败（fail-closed）：${first?.message ?? "YAML 语法错误"}`,
      {
        details: [
          {
            file: `${CHEESES_DIR_NAME}/${LOCAL_MOUNTS_FILE_NAME}`,
            message: first?.message ?? "YAML 语法错误",
          },
        ],
        remediation: "请修正 YAML 语法，或删除该文件后重试（删除即恢复默认监听开启）。",
      },
    );
  }

  const jsValue: unknown = doc.toJS({ maxAliasCount: 0 });
  if (typeof jsValue !== "object" || jsValue === null || Array.isArray(jsValue)) {
    throw new CheesesError(
      422,
      "VALIDATION_ERROR",
      "local-mounts.yaml 根节点必须为键值映射（fail-closed）。",
      {
        details: [
          { file: `${CHEESES_DIR_NAME}/${LOCAL_MOUNTS_FILE_NAME}`, message: "根节点不是 mapping" },
        ],
        remediation: "请修正或删除 .cheeses/local-mounts.yaml 后重试。",
      },
    );
  }

  const record = jsValue as Record<string, unknown>;
  const watcherRaw =
    typeof record.watcher === "object" && record.watcher !== null
      ? (record.watcher as Record<string, unknown>).enabled
      : undefined;
  return {
    watcherEnabled: parseWatcherEnabled(watcherRaw),
    mounts: parseMounts(record.mounts),
  };
}

/**
 * Persists only the `watcher.enabled` preference, preserving any existing `mounts`
 * (structure reserved for 1.1+ external read-only mounts). Creates `.cheeses/` when absent.
 */
export function saveWatcherEnabled(libraryRealDir: string, enabled: boolean): void {
  const filePath = localMountsFilePath(libraryRealDir);
  fs.mkdirSync(path.dirname(filePath), { recursive: true });

  // Preserve existing mount aliases byte-honestly (1.1+ seam; 0.2 never writes mounts itself).
  const current = loadLocalMounts(libraryRealDir);
  const mountEntries = Object.entries(current.mounts);
  const lines: string[] = ["# 本机私有运行层配置（.gitignore 强制忽略，绝不入 Git；契约 06 §2.5）"];
  if (mountEntries.length > 0) {
    lines.push("mounts:");
    for (const [alias, absPath] of mountEntries) {
      lines.push(`  ${JSON.stringify(alias)}: ${JSON.stringify(absPath)}`);
    }
  } else {
    // mounts 结构为 1.1+ 外部只读源挂载预留：mounts: { 逻辑别名: 本机绝对路径 }
    lines.push("mounts: {}");
  }
  lines.push("watcher:", `  enabled: ${enabled}`, "");
  // 原子写（write-file-atomic，与全仓写纪律一致）：中断绝不留半写坏 YAML 触发下次启动 fail-closed。
  // .cheeses/local-mounts.yaml 是本机私有运行层（.gitignore），故 boot 层直写、不经 Command 沙箱。
  writeFileAtomic.sync(filePath, lines.join("\n"), "utf8");
}
