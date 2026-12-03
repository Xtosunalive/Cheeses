import fs from "node:fs";
import path from "node:path";
import { CheesesError } from "@cheeses/shared";
import { afterEach, describe, expect, it } from "vitest";
import { createTempVault } from "../../../../vitest.setup.js";
import { loadLocalMounts, saveWatcherEnabled } from "../../src/boot/local-mounts.js";

/**
 * M5 `.cheeses/local-mounts.yaml`（契约 06 §2.5 本机非入库运行层）：
 * 缺省默认、watcher.enabled 持久化、mounts 结构预留（1.1+）、坏 YAML fail-closed 422。
 */

const openVaults: string[] = [];

afterEach(() => {
  while (openVaults.length > 0) {
    const dir = openVaults.pop()!;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

function makeVault(): { realDir: string } {
  const vault = createTempVault("cheeses-local-mounts-");
  openVaults.push(vault.realDir);
  return { realDir: vault.realDir };
}

describe("boot/local-mounts (M5 watcher preference persistence, contract 06 §2.5)", () => {
  it("treats a missing file as defaults (watcher enabled, zero mounts) and never creates it on load", () => {
    const { realDir } = makeVault();
    const config = loadLocalMounts(realDir);
    expect(config).toEqual({ watcherEnabled: true, mounts: {} });
    expect(fs.existsSync(path.join(realDir, ".cheeses/local-mounts.yaml"))).toBe(false);
  });

  it("persists watcher.enabled across save/load round-trips and creates .cheeses when absent", () => {
    const { realDir } = makeVault();
    saveWatcherEnabled(realDir, false);
    expect(fs.existsSync(path.join(realDir, ".cheeses/local-mounts.yaml"))).toBe(true);
    expect(loadLocalMounts(realDir).watcherEnabled).toBe(false);

    saveWatcherEnabled(realDir, true);
    expect(loadLocalMounts(realDir)).toEqual({ watcherEnabled: true, mounts: {} });
  });

  it("preserves reserved mounts entries when saving watcher preference (1.1+ seam)", () => {
    const { realDir } = makeVault();
    const indexDir = path.join(realDir, ".cheeses");
    fs.mkdirSync(indexDir, { recursive: true });
    fs.writeFileSync(
      path.join(indexDir, "local-mounts.yaml"),
      'mounts:\n  ext-notes: "/local/path/to/external-notes-repo"\nwatcher:\n  enabled: true\n',
      "utf8",
    );
    const loaded = loadLocalMounts(realDir);
    expect(loaded.watcherEnabled).toBe(true);
    expect(loaded.mounts).toEqual({ "ext-notes": "/local/path/to/external-notes-repo" });

    saveWatcherEnabled(realDir, false);
    const after = loadLocalMounts(realDir);
    expect(after.watcherEnabled).toBe(false);
    expect(after.mounts).toEqual({ "ext-notes": "/local/path/to/external-notes-repo" });
  });

  it("parses lenient boolean strings for watcher.enabled but fails closed (422) on broken YAML or illegal values", () => {
    const { realDir } = makeVault();
    const indexDir = path.join(realDir, ".cheeses");
    fs.mkdirSync(indexDir, { recursive: true });
    const filePath = path.join(indexDir, "local-mounts.yaml");

    // 宽容解析：字符串布尔也接受
    fs.writeFileSync(filePath, 'watcher:\n  enabled: "false"\n', "utf8");
    expect(loadLocalMounts(realDir).watcherEnabled).toBe(false);

    // 非法值 -> fail-closed 422（绝不静默回退默认）
    fs.writeFileSync(filePath, "watcher:\n  enabled: maybe\n", "utf8");
    try {
      loadLocalMounts(realDir);
      expect.unreachable("Expected illegal watcher value 422");
    } catch (err) {
      expect(err).toBeInstanceOf(CheesesError);
      expect((err as CheesesError).status).toBe(422);
    }

    // YAML 语法损坏 -> fail-closed 422
    fs.writeFileSync(filePath, "mounts: [broken\nwatcher ::::\n", "utf8");
    try {
      loadLocalMounts(realDir);
      expect.unreachable("Expected broken YAML 422");
    } catch (err) {
      expect(err).toBeInstanceOf(CheesesError);
      expect((err as CheesesError).status).toBe(422);
    }

    // mounts 键值非字符串 -> fail-closed 422
    fs.writeFileSync(filePath, "mounts:\n  ext-notes: 42\n", "utf8");
    try {
      loadLocalMounts(realDir);
      expect.unreachable("Expected illegal mounts 422");
    } catch (err) {
      expect(err).toBeInstanceOf(CheesesError);
      expect((err as CheesesError).status).toBe(422);
    }
  });
});
