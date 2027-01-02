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
import {
  isSameCanonicalPath,
  isSameOrNestedPath,
  validateLibraryDirectory,
} from "./library-path-validator.js";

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

  findDemoLibrary(): LibraryEntry | undefined {
    const found = this.state.libraries.find((lib) => lib.is_demo === true);
    return found ? { ...found } : undefined;
  }

  /**
   * 登记或原子更新隔离沙盒示例库条目（v3.16）：
   * 仅更新/新增 `is_demo: true` 条目并置为激活态，返回旧沙盒路径供关闭旧运行态后安全清理。
   */
  upsertDemoLibrary(
    rootPath: string,
    displayName: string,
    preferredId?: string,
  ): { readonly entry: LibraryEntry; readonly previousRootPath: string | null } {
    const realPath = validateLibraryDirectory(rootPath);
    const existingIdx = this.state.libraries.findIndex((lib) => lib.is_demo === true);
    const existing = existingIdx >= 0 ? this.state.libraries[existingIdx]! : null;
    for (const other of this.state.libraries) {
      if (existing && other.id === existing.id) continue;
      if (isSameOrNestedPath(realPath, other.root_path)) {
        throw new CheesesError(
          409,
          "LIBRARY_CONFLICT",
          "示例库沙盒路径与已登记的知识库路径存在重叠，已拒绝挂载。",
        );
      }
    }

    const entry: LibraryEntry = {
      id: existing?.id ?? preferredId ?? crypto.randomUUID(),
      display_name: displayName.trim().slice(0, 80) || "示例笔记",
      root_path: realPath,
      last_opened_at: new Date().toISOString(),
      is_demo: true,
    };

    const nextLibraries =
      existingIdx >= 0
        ? this.state.libraries.map((lib, idx) => (idx === existingIdx ? entry : lib))
        : [...this.state.libraries, entry];
    this.persist({
      active_library_id: entry.id,
      libraries: nextLibraries,
    });
    return {
      entry: { ...entry },
      previousRootPath: existing && existing.root_path !== realPath ? existing.root_path : null,
    };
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
