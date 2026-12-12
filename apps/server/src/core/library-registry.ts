import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  CheesesError,
  type DeleteLibraryResponse,
  type LibraryEntry,
  type ListLibrariesResponse,
  ListLibrariesResponseSchema,
} from "@cheeses/shared";
import writeFileAtomic from "write-file-atomic";
import { chmod0600BestEffort } from "./fs-retry.js";

/**
 * 解析多库注册表默认存储路径（v3.4）：
 * - 优先使用 `CHEESES_LIBRARY_REGISTRY_PATH`；
 * - 否则回落到 `~/.cheeses/libraries.json`。
 */
export function resolveDefaultRegistryPath(env: NodeJS.ProcessEnv = process.env): string {
  const override = env.CHEESES_LIBRARY_REGISTRY_PATH?.trim();
  if (override) {
    return override;
  }
  return path.join(os.homedir(), ".cheeses", "libraries.json");
}

function normalizeForComparison(targetPath: string): string {
  const resolved = path.resolve(targetPath);
  return process.platform === "win32" ? resolved.toLowerCase() : resolved;
}

function isSubPath(parentPath: string, childPath: string): boolean {
  const rel = path.relative(parentPath, childPath);
  return rel === "" || (!rel.startsWith("..") && !path.isAbsolute(rel));
}

/**
 * 跨平台判定两个规范化路径是否完全重合或存在父子嵌套重叠（win32 大小写不敏感）。
 */
function isSameOrNestedPath(pathA: string, pathB: string): boolean {
  const normA = normalizeForComparison(pathA);
  const normB = normalizeForComparison(pathB);
  return normA === normB || isSubPath(normA, normB) || isSubPath(normB, normA);
}

function isSameCanonicalPath(pathA: string, pathB: string): boolean {
  return normalizeForComparison(pathA) === normalizeForComparison(pathB);
}

function getErrnoCode(err: unknown): string | undefined {
  return err && typeof err === "object" && "code" in err
    ? String((err as { code?: unknown }).code)
    : undefined;
}

/**
 * 校验并规范化知识库目录路径：
 * 1. 先拦截空字节与 `..` 遍历段（403 PATH_FORBIDDEN）；
 * 2. 核验目录存在且可读可写（不存在/非目录 -> 422 VALIDATION_ERROR；无权限 -> 403 PATH_FORBIDDEN）；
 * 3. `fs.realpathSync` 消解符号链接为唯一物理路径。
 */
function validateLibraryDirectory(rawPath: string): string {
  if (rawPath.includes("\0")) {
    throw new CheesesError(403, "PATH_FORBIDDEN", "知识库路径不合法，已被安全拦截。");
  }
  const trimmed = rawPath.trim();
  if (trimmed.length === 0) {
    throw new CheesesError(422, "VALIDATION_ERROR", "知识库目录路径不能为空。");
  }
  const segments = trimmed.split(/[/\\]+/);
  if (segments.includes("..")) {
    throw new CheesesError(403, "PATH_FORBIDDEN", "知识库路径不合法，已被安全拦截。");
  }

  let stat: fs.Stats;
  try {
    stat = fs.statSync(trimmed);
  } catch (err) {
    const code = getErrnoCode(err);
    if (code === "EACCES" || code === "EPERM") {
      throw new CheesesError(403, "PATH_FORBIDDEN", "目标目录无访问权限，无法挂载知识库。", {
        cause: err,
      });
    }
    throw new CheesesError(422, "VALIDATION_ERROR", "目标目录不存在或不是有效目录。", {
      cause: err,
    });
  }

  if (!stat.isDirectory()) {
    throw new CheesesError(422, "VALIDATION_ERROR", "目标目录不存在或不是有效目录。");
  }

  try {
    fs.accessSync(trimmed, fs.constants.R_OK | fs.constants.W_OK);
  } catch (err) {
    const code = getErrnoCode(err);
    if (code === "EACCES" || code === "EPERM") {
      throw new CheesesError(403, "PATH_FORBIDDEN", "目标目录无读写权限，无法挂载知识库。", {
        cause: err,
      });
    }
    throw new CheesesError(422, "VALIDATION_ERROR", "目标目录不存在或不是有效目录。", {
      cause: err,
    });
  }

  try {
    return fs.realpathSync(trimmed);
  } catch (err) {
    const code = getErrnoCode(err);
    if (code === "EACCES" || code === "EPERM") {
      throw new CheesesError(403, "PATH_FORBIDDEN", "目标目录无访问权限，无法挂载知识库。", {
        cause: err,
      });
    }
    throw new CheesesError(422, "VALIDATION_ERROR", "目标目录不存在或不是有效目录。", {
      cause: err,
    });
  }
}

/**
 * 轻量级多知识库注册表（`~/.cheeses/libraries.json`）：
 * - 仅保存 `{ active_library_id, libraries }` 指针清单；
 * - 原子写盘（`write-file-atomic` + `0600`），绝不修改任何知识库目录内的原始文件。
 */
export class LibraryRegistry {
  private readonly registryPath: string;
  private state: ListLibrariesResponse;

  constructor(registryPath: string = resolveDefaultRegistryPath()) {
    this.registryPath = path.resolve(registryPath);
    this.state = this.loadFromDisk();
  }

  getRegistryPath(): string {
    return this.registryPath;
  }

  getState(): ListLibrariesResponse {
    return {
      active_library_id: this.state.active_library_id,
      libraries: this.state.libraries.map((entry) => ({ ...entry })),
    };
  }

  getActiveLibrary(): LibraryEntry | null {
    if (!this.state.active_library_id) {
      return null;
    }
    const found = this.state.libraries.find((lib) => lib.id === this.state.active_library_id);
    return found ? { ...found } : null;
  }

  getLibraryById(id: string): LibraryEntry | undefined {
    const found = this.state.libraries.find((lib) => lib.id === id);
    return found ? { ...found } : undefined;
  }

  findByRootPath(rawOrRealPath: string): LibraryEntry | undefined {
    let target = rawOrRealPath;
    try {
      target = fs.realpathSync(rawOrRealPath);
    } catch {
      target = path.resolve(rawOrRealPath);
    }
    const found = this.state.libraries.find((lib) => isSameCanonicalPath(lib.root_path, target));
    return found ? { ...found } : undefined;
  }

  registerLibrary(rootPath: string, displayName?: string, activate = false): LibraryEntry {
    const realPath = validateLibraryDirectory(rootPath);
    for (const existing of this.state.libraries) {
      if (isSameOrNestedPath(realPath, existing.root_path)) {
        throw new CheesesError(
          409,
          "LIBRARY_CONFLICT",
          "该目录与已登记的知识库路径重复或存在父子嵌套重叠。",
        );
      }
    }

    const resolvedName = displayName?.trim() || path.basename(realPath) || realPath;
    const entry: LibraryEntry = {
      id: crypto.randomUUID(),
      display_name: resolvedName.slice(0, 80),
      root_path: realPath,
      last_opened_at: activate ? new Date().toISOString() : null,
    };

    const next: ListLibrariesResponse = {
      active_library_id: activate ? entry.id : this.state.active_library_id,
      libraries: [...this.state.libraries, entry],
    };
    this.persist(next);
    return { ...entry };
  }

  ensureRegisteredAndActive(rootPath: string, displayName?: string): LibraryEntry {
    const realPath = validateLibraryDirectory(rootPath);
    const existing = this.state.libraries.find((lib) =>
      isSameCanonicalPath(lib.root_path, realPath),
    );
    if (existing) {
      return this.markActive(existing.id);
    }
    return this.registerLibrary(realPath, displayName, true);
  }

  updateLibrary(id: string, input: { display_name: string }): LibraryEntry {
    const idx = this.state.libraries.findIndex((lib) => lib.id === id);
    if (idx < 0) {
      throw new CheesesError(404, "NOT_FOUND", "未找到指定的知识库。");
    }
    const updatedName = input.display_name.trim();
    if (updatedName.length === 0) {
      throw new CheesesError(422, "VALIDATION_ERROR", "显示名不能为空。");
    }
    const current = this.state.libraries[idx]!;
    const updated: LibraryEntry = {
      ...current,
      display_name: updatedName.slice(0, 80),
    };
    const nextLibraries = [...this.state.libraries];
    nextLibraries[idx] = updated;
    this.persist({
      active_library_id: this.state.active_library_id,
      libraries: nextLibraries,
    });
    return { ...updated };
  }

  removeLibrary(id: string): DeleteLibraryResponse {
    const existing = this.state.libraries.find((lib) => lib.id === id);
    if (!existing) {
      throw new CheesesError(404, "NOT_FOUND", "未找到指定的知识库。");
    }
    if (this.state.active_library_id === id) {
      throw new CheesesError(
        409,
        "LIBRARY_CONFLICT",
        "当前正在使用该知识库，请先切换到其他知识库后再解绑。",
      );
    }
    const nextLibraries = this.state.libraries.filter((lib) => lib.id !== id);
    this.persist({
      active_library_id: this.state.active_library_id,
      libraries: nextLibraries,
    });
    return {
      removed_id: id,
      active_library_id: this.state.active_library_id,
    };
  }

  markActive(id: string): LibraryEntry {
    const idx = this.state.libraries.findIndex((lib) => lib.id === id);
    if (idx < 0) {
      throw new CheesesError(404, "NOT_FOUND", "未找到指定的知识库。");
    }
    const current = this.state.libraries[idx]!;
    const updated: LibraryEntry = {
      ...current,
      last_opened_at: new Date().toISOString(),
    };
    const nextLibraries = [...this.state.libraries];
    nextLibraries[idx] = updated;
    this.persist({
      active_library_id: id,
      libraries: nextLibraries,
    });
    return { ...updated };
  }

  validateTargetForSwitch(id: string): LibraryEntry {
    const target = this.getLibraryById(id);
    if (!target) {
      throw new CheesesError(404, "NOT_FOUND", "未找到指定的知识库。");
    }
    validateLibraryDirectory(target.root_path);
    return target;
  }

  private loadFromDisk(): ListLibrariesResponse {
    if (!fs.existsSync(this.registryPath)) {
      return { active_library_id: null, libraries: [] };
    }
    let raw: string;
    try {
      raw = fs.readFileSync(this.registryPath, "utf8");
    } catch (err) {
      throw new CheesesError(500, "CONFIG_ERROR", "无法读取知识库注册表文件。", { cause: err });
    }
    let parsedJson: unknown;
    try {
      parsedJson = JSON.parse(raw);
    } catch (err) {
      throw new CheesesError(500, "CONFIG_ERROR", "知识库注册表文件 JSON 格式损坏。", {
        cause: err,
      });
    }
    const validated = ListLibrariesResponseSchema.safeParse(parsedJson);
    if (!validated.success) {
      throw new CheesesError(500, "CONFIG_ERROR", "知识库注册表文件结构不合法。");
    }
    return validated.data;
  }

  private persist(next: ListLibrariesResponse): void {
    ListLibrariesResponseSchema.parse(next);
    fs.mkdirSync(path.dirname(this.registryPath), { recursive: true });
    const payload = `${JSON.stringify(next, null, 2)}\n`;
    writeFileAtomic.sync(this.registryPath, payload, { encoding: "utf8", mode: 0o600 });
    chmod0600BestEffort(this.registryPath);
    this.state = next;
  }
}
