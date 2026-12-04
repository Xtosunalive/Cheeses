import fs from "node:fs";
import path from "node:path";
import { CheesesError } from "@cheeses/shared";

export interface ServerConfig {
  readonly libraryDir: string;
  readonly libraryRealDir: string;
  readonly libraryName: string;
  readonly host: string;
  readonly port: number;
}

/**
 * 原生 .env 加载（契约 06 §2.5，ADR-051）：Node 22+ `process.loadEnvFile()`，
 * 严禁引入 dotenv。
 * - 缺 `.env` 文件静默忽略（try/catch）——`.env` 是可选密钥层，不是必配项；
 * - 原生行为即「已有环境变量优先」（loadEnvFile 绝不覆盖已存在的变量）；
 * - 幂等：同一路径只加载一次（含无参默认 `<cwd>/.env`），与 fail-closed 启动自检
 *   （loadServerConfig）协调：先载入 `.env` 再校验 `CHEESES_LIBRARY_DIR` 等。
 */
const loadedEnvPaths = new Set<string>();

export function loadDotEnv(dotEnvPath?: string): void {
  const loadKey = dotEnvPath ?? "<cwd>/.env";
  if (loadedEnvPaths.has(loadKey)) {
    return;
  }
  loadedEnvPaths.add(loadKey);
  try {
    if (dotEnvPath) {
      process.loadEnvFile(dotEnvPath);
    } else {
      process.loadEnvFile();
    }
  } catch {
    // 缺 .env 文件（ENOENT）静默忽略；语法错误同样不阻断启动（密钥缺失时各任务槽位
    // 按「留空即关闭」语义处理，绝不静默回落其他模型）。
  }
}

// 模块加载早期执行一次：保证任何 import 本模块的组合根/测试先于 loadServerConfig 拿到 .env。
loadDotEnv();

/**
 * Fail-closed configuration loader.
 * Requires CHEESES_LIBRARY_DIR to be set and to point to an existing readable directory.
 * Never falls back to a default directory or process.cwd().
 */
export function loadServerConfig(env: NodeJS.ProcessEnv = process.env): ServerConfig {
  const rawLibraryDir = env.CHEESES_LIBRARY_DIR?.trim();
  if (!rawLibraryDir) {
    throw new CheesesError(
      500,
      "CONFIG_ERROR",
      "缺少必配环境变量 CHEESES_LIBRARY_DIR，服务已拒绝启动（fail-closed）。",
      {
        details: [{ field: "CHEESES_LIBRARY_DIR", message: "环境变量未设置或为空" }],
        remediation:
          "请设置 CHEESES_LIBRARY_DIR=/path/to/your-knowledge-vault 后重新启动 cheeses。",
      },
    );
  }

  let stat: fs.Stats;
  try {
    stat = fs.statSync(rawLibraryDir);
  } catch (err) {
    throw new CheesesError(
      500,
      "CONFIG_ERROR",
      "CHEESES_LIBRARY_DIR 指向的目录不存在或不可访问，服务已拒绝启动（fail-closed）。",
      {
        details: [{ field: "CHEESES_LIBRARY_DIR", message: "目标目录不存在或无访问权限" }],
        remediation: "请确认 CHEESES_LIBRARY_DIR 指向一个真实存在且当前用户可读写的本地目录。",
        cause: err,
      },
    );
  }

  if (!stat.isDirectory()) {
    throw new CheesesError(
      500,
      "CONFIG_ERROR",
      "CHEESES_LIBRARY_DIR 必须指向目录而非普通文件，服务已拒绝启动（fail-closed）。",
      {
        details: [{ field: "CHEESES_LIBRARY_DIR", message: "路径不是目录" }],
        remediation: "请将 CHEESES_LIBRARY_DIR 设置为知识库根目录路径。",
      },
    );
  }

  const libraryRealDir = fs.realpathSync(rawLibraryDir);
  const libraryName = path.basename(libraryRealDir);

  const ALLOWED_LOOPBACK_HOSTS = new Set(["127.0.0.1", "localhost", "::1"]);
  const host = env.HOST?.trim() || "127.0.0.1";
  if (!ALLOWED_LOOPBACK_HOSTS.has(host)) {
    throw new CheesesError(
      500,
      "CONFIG_ERROR",
      `0.1 无鉴权阶段仅允许监听本机回环地址（127.0.0.1 / localhost / ::1），已拒绝 HOST=${host}（fail-closed）。`,
      {
        details: [
          {
            field: "HOST",
            message: `禁止对外暴露监听地址 "${host}"，仅允许本机回环地址`,
          },
        ],
        remediation: "请取消 HOST 环境变量或将其设为 127.0.0.1 后重启 cheeses。",
      },
    );
  }
  const rawPort = env.PORT?.trim() || "3100";
  const port = Number(rawPort);
  if (!Number.isInteger(port) || port <= 0 || port > 65535) {
    throw new CheesesError(500, "CONFIG_ERROR", `无效的监听端口配置 PORT=${rawPort}。`, {
      details: [{ field: "PORT", message: "端口必须为 1-65535 之间的整数" }],
      remediation: "请设置有效的 PORT（默认 3100）。",
    });
  }

  return {
    libraryDir: rawLibraryDir,
    libraryRealDir,
    libraryName,
    host,
    port,
  };
}
