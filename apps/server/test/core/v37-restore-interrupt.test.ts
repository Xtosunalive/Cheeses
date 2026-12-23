import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { BackupManifest } from "@cheeses/shared";
import { afterEach, describe, expect, it } from "vitest";
import {
  RESTORE_STATE_FILENAME,
  executeBackupRestoreWithStaging,
  recoverIncompleteRestoreIfNeeded,
} from "../../src/core/backup-restore-fs.js";

/**
 * v3.7 A（恢复中断窗口，工作包 #177 独立复核反例）：
 * 旧实现在 finalizeInstalled（更严范围合并落盘）期间进程死亡时，盘上交换标记的
 * installedRelPaths 尚未持久化——第一次重启回滚与残留新内容撞名（ENOTEMPTY），
 * finally 又误删标记，第二次重启便带着排除前材料直接开库送模。
 * 修复后必须成立：
 * - 完整回滚意图（全部待移出/待换入路径）在**任何物理交换之前**持久化；
 * - 回滚内容安全且可重入：预登记意图≠已安装，每类受管根只有**对应备份仍在**才清理
 *   换入根并回移；备份不在的根视为已归位/已提交，绝不删除尚未移出或已回移的唯一原件
 *   （反例 B 组：五类故障注入全部内容级验证）；
 * - 提交点在材料与策略完整落盘后、不可逆清理前落定（committed 标记）：清理失败绝不
 *   回滚已提交恢复，旧格式 swapping 标记在备份目录已不在时同样零接触只清标记；
 * - 整根先清后回移：嵌套新文件/暂存残留不致 ENOTEMPTY，回滚一次完成；
 * - 回滚失败保留恢复标记并向上抛错（启动阻断），绝不带半换入内容开库；
 * - 其他库的交换标记不被本库启动误删；损坏标记同样阻断而非静默删除。
 * 「进程死亡」以真实代码路径捕获：finalizeInstalled 在危险窗口内读取真实标记字节、
 * 备份树与已换入文件后抛出哨兵，随后把同一状态重放进全新目录（等价于 kill 后的盘面）。
 */

const tmpDirs: string[] = [];
const permFixedDirs: string[] = [];

afterEach(() => {
  for (const dir of permFixedDirs.splice(0)) {
    fs.chmodSync(dir, 0o755);
  }
  for (const dir of tmpDirs.splice(0)) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

function makeTempParent(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tmpDirs.push(dir);
  return dir;
}

/** 旧库真身：ontology 携带更严排除（「测量」），旧 collab 快照字节可辨认。 */
const OLD_ONTOLOGY_YAML = [
  "spec_version: 1",
  "ignore_paths:",
  "  - source_root: default",
  "    path_prefix: 测量",
  "    added_at: 2026-12-23T00:00:00.000Z",
  "",
].join("\n");
const OLD_SOURCES_YAML = "spec_version: 1\ndocuments: []\n";
const OLD_COLLAB = Buffer.from("old-collab-snapshot-bytes");
const NEW_ONTOLOGY_YAML = "spec_version: 1\nignore_paths: []\n";
const NEW_SOURCES_YAML = "spec_version: 1\ndocuments: []\n# restored from archive\n";
const NEW_COLLAB = Buffer.from("new-collab-snapshot-bytes");
const NEW_STRAY_NOTE = "archive-only new file\n";

/** 组装旧库目录：ontology 两文件 + collab 快照（无 concepts）。 */
function seedOldLibrary(parentDir: string): string {
  const libDir = path.join(parentDir, "lib");
  fs.mkdirSync(path.join(libDir, "ontology"), { recursive: true });
  fs.mkdirSync(path.join(libDir, ".cheeses"), { recursive: true });
  fs.writeFileSync(path.join(libDir, "ontology", "ontology.yaml"), OLD_ONTOLOGY_YAML);
  fs.writeFileSync(path.join(libDir, "ontology", "sources.yaml"), OLD_SOURCES_YAML);
  fs.writeFileSync(path.join(libDir, ".cheeses", "collab.sqlite"), OLD_COLLAB);
  return libDir;
}

interface ArchiveContent {
  readonly files: ReadonlyArray<{ readonly rel: string; readonly bytes: Buffer }>;
}

function sha256Hex(bytes: Buffer): string {
  return crypto.createHash("sha256").update(bytes).digest("hex");
}

/** 直接驱动 executeBackupRestoreWithStaging：暂存解包按注入桩落盘（sha 口径一致）。 */
async function runRestoreWithStub(
  libDir: string,
  archiveContent: ArchiveContent,
  finalizeInstalled: () => Promise<void> | void,
): Promise<void> {
  const parentDir = path.dirname(libDir);
  const archivePath = path.join(parentDir, "archive.bin");
  fs.writeFileSync(archivePath, "archive-bytes");
  await executeBackupRestoreWithStaging({
    libraryRealDir: libDir,
    archivePath,
    expectedArchiveSha256: sha256Hex(Buffer.from("archive-bytes")),
    existingManagedRelPaths: [],
    computeFileSha256: (filePath) => sha256Hex(fs.readFileSync(filePath)),
    extractAndVerifyStaging: async (_archivePath, stageDir): Promise<BackupManifest> => {
      const files = archiveContent.files.map((file) => {
        const dest = path.join(stageDir, file.rel);
        fs.mkdirSync(path.dirname(dest), { recursive: true });
        fs.writeFileSync(dest, file.bytes);
        return { relative_path: file.rel, sha256: sha256Hex(file.bytes), size: file.bytes.length };
      });
      return {
        manifest_version: "2.0",
        created_at: "2026-12-23T00:00:00.000Z",
        cheeses_version: "3.7.0",
        collab_schema_version: "2.3.0",
        files,
        empty_dirs: [],
      };
    },
    finalizeInstalled,
  });
}

function archiveContent(): ArchiveContent {
  return {
    files: [
      { rel: "ontology/ontology.yaml", bytes: Buffer.from(NEW_ONTOLOGY_YAML) },
      { rel: "ontology/sources.yaml", bytes: Buffer.from(NEW_SOURCES_YAML) },
      { rel: ".cheeses/collab.sqlite", bytes: NEW_COLLAB },
      { rel: "notes/new.md", bytes: Buffer.from(NEW_STRAY_NOTE) },
    ],
  };
}

interface CrashSnapshot {
  /** 死亡时刻盘上交换标记的原始字节。 */
  readonly markerJson: string;
  /** 备份目录树（rel → bytes）。 */
  readonly backupTree: Readonly<Record<string, Buffer>>;
  /** 已换入库内的文件（rel → bytes）。 */
  readonly installedTree: Readonly<Record<string, Buffer>>;
}

const itPOSIX = process.platform === "win32" ? it.skip : it;

/**
 * 以真实代码路径复现「finalizeInstalled 窗口内进程直接退出」的盘面：
 * finalize 回调读取标记/备份/已换入内容后抛哨兵；进程内 catch 会回滚真实目录，
 * 因此把捕获的状态重放进全新目录（库内=已换入新内容，备份树=旧真身，标记原样）。
 */
async function captureAndReplayCrash(
  archive: ArchiveContent = archiveContent(),
  onFinalizeWindow?: (libDir: string) => void,
): Promise<{ libDir: string; statePath: string; snapshot: CrashSnapshot }> {
  const sourceParent = makeTempParent("cheeses-restore-crash-src-");
  const sourceLib = seedOldLibrary(sourceParent);
  const statePath = path.join(sourceParent, RESTORE_STATE_FILENAME);
  let snapshot: CrashSnapshot | undefined;
  const captureSnapshot = (): CrashSnapshot => {
    const markerJson = fs.readFileSync(statePath, "utf8");
    const marker = JSON.parse(markerJson) as { backupDir: string; installedRelPaths: string[] };
    const collectTree = (root: string): Record<string, Buffer> => {
      const tree: Record<string, Buffer> = {};
      const walk = (current: string, rel: string): void => {
        for (const entry of fs.readdirSync(current, { withFileTypes: true })) {
          const childPath = path.join(current, entry.name);
          const childRel = rel === "" ? entry.name : `${rel}/${entry.name}`;
          if (entry.isDirectory()) walk(childPath, childRel);
          else tree[childRel] = fs.readFileSync(childPath);
        }
      };
      if (fs.existsSync(root)) walk(root, "");
      return tree;
    };
    return {
      markerJson,
      backupTree: collectTree(marker.backupDir),
      installedTree: collectTree(sourceLib),
    };
  };
  await expect(
    runRestoreWithStub(sourceLib, archive, () => {
      onFinalizeWindow?.(sourceLib);
      snapshot = captureSnapshot();
      throw new Error("simulated-process-death");
    }),
  ).rejects.toThrow("simulated-process-death");
  if (!snapshot) throw new Error("finalizeInstalled 未执行，无法捕获中断盘面");

  // 重放：全新父目录 + 库目录，按死亡时刻盘面落位（标记内绝对路径改写为重放实例）。
  const replayParent = makeTempParent("cheeses-restore-crash-replay-");
  const libDir = path.join(replayParent, "lib");
  fs.mkdirSync(libDir, { recursive: true });
  for (const [rel, bytes] of Object.entries(snapshot.installedTree)) {
    const dest = path.join(libDir, rel);
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.writeFileSync(dest, bytes);
  }
  const bakDir = path.join(replayParent, ".cheeses-restore-bak-replay");
  for (const [rel, bytes] of Object.entries(snapshot.backupTree)) {
    const dest = path.join(bakDir, rel);
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.writeFileSync(dest, bytes);
  }
  const marker = JSON.parse(snapshot.markerJson) as Record<string, unknown>;
  marker.libraryRealDir = libDir;
  marker.backupDir = bakDir;
  marker.stageDir = path.join(replayParent, ".cheeses-restore-stage-replay");
  const replayStatePath = path.join(replayParent, RESTORE_STATE_FILENAME);
  fs.writeFileSync(replayStatePath, JSON.stringify(marker));
  return { libDir, statePath: replayStatePath, snapshot };
}

describe("v3.7 恢复中断窗口（#177 反例 A）", () => {
  it("finalizeInstalled 进入前完整回滚意图已持久化：标记持有全部待移出/待换入真身与新增文件", async () => {
    const parentDir = makeTempParent("cheeses-restore-intent-");
    const libDir = seedOldLibrary(parentDir);
    const statePath = path.join(parentDir, RESTORE_STATE_FILENAME);
    const seen: string[] = [];
    await expect(
      runRestoreWithStub(libDir, archiveContent(), () => {
        const marker = JSON.parse(fs.readFileSync(statePath, "utf8")) as {
          movedOldRelPaths: string[];
          installedRelPaths: string[];
          backupDir: string;
        };
        // 危险窗口内盘上标记即完整意图：移出清单含现有旧真身（无 concepts），
        // 换入清单含全部真身文件与目标原先不存在的非真身新文件。
        seen.push(...marker.installedRelPaths);
        expect(marker.movedOldRelPaths).toEqual(["ontology", ".cheeses/collab.sqlite"]);
        expect(marker.installedRelPaths).toEqual([
          "ontology/ontology.yaml",
          "ontology/sources.yaml",
          ".cheeses/collab.sqlite",
          "notes/new.md",
        ]);
        // 此刻旧真身仍在备份目录、新内容已换入——正是进程死亡会造成永久滞留的状态。
        expect(fs.existsSync(path.join(marker.backupDir, "ontology", "ontology.yaml"))).toBe(true);
        expect(fs.readFileSync(path.join(libDir, "ontology", "ontology.yaml"), "utf8")).toBe(
          NEW_ONTOLOGY_YAML,
        );
        throw new Error("simulated-process-death");
      }),
    ).rejects.toThrow("simulated-process-death");
    expect(seen).toHaveLength(4);
    // 进程内失败仍走整体回滚：旧真身（含更严排除）原样移回，标记与备份清零。
    expect(fs.readFileSync(path.join(libDir, "ontology", "ontology.yaml"), "utf8")).toBe(
      OLD_ONTOLOGY_YAML,
    );
    expect(fs.readFileSync(path.join(libDir, ".cheeses", "collab.sqlite"))).toEqual(OLD_COLLAB);
    expect(fs.existsSync(statePath)).toBe(false);
  });

  it("finalizeInstalled 窗口内进程死亡（盘面重放）：第一次重启完整回滚，第二次重启无残留可触发", async () => {
    const { libDir, statePath } = await captureAndReplayCrash();
    // 第一次重启：按盘上完整清单回滚——旧真身（更严排除）移回、新内容全部移除。
    expect(recoverIncompleteRestoreIfNeeded(libDir)).toBe(true);
    expect(fs.readFileSync(path.join(libDir, "ontology", "ontology.yaml"), "utf8")).toBe(
      OLD_ONTOLOGY_YAML,
    );
    expect(fs.readFileSync(path.join(libDir, "ontology", "sources.yaml"), "utf8")).toBe(
      OLD_SOURCES_YAML,
    );
    expect(fs.readFileSync(path.join(libDir, ".cheeses", "collab.sqlite"))).toEqual(OLD_COLLAB);
    // 换入的归档独有文件也按清单移除；更严授权原文可读（含「测量」排除）。
    expect(fs.existsSync(path.join(libDir, "notes", "new.md"))).toBe(false);
    expect(fs.readFileSync(path.join(libDir, "ontology", "ontology.yaml"), "utf8")).toContain(
      "测量",
    );
    // 标记与备份目录在回滚成功后清零；第二次重启无恢复逻辑可触发、不改动任何内容。
    expect(fs.existsSync(statePath)).toBe(false);
    expect(
      fs.readdirSync(path.dirname(libDir)).filter((name) => name.startsWith(".cheeses-restore")),
    ).toEqual([]);
    expect(recoverIncompleteRestoreIfNeeded(libDir)).toBe(false);
    expect(fs.readFileSync(path.join(libDir, "ontology", "ontology.yaml"), "utf8")).toBe(
      OLD_ONTOLOGY_YAML,
    );
  });

  itPOSIX("第一次重启回滚失败：标记保留、启动阻断；第二次重启按同一清单补齐回滚", async () => {
    const { libDir, statePath } = await captureAndReplayCrash();
    // 首次重启时让已换入内容不可删除（目录只读 → unlink EACCES），模拟回滚受阻。
    const ontologyDir = path.join(libDir, "ontology");
    fs.chmodSync(ontologyDir, 0o555);
    permFixedDirs.push(ontologyDir);
    expect(() => recoverIncompleteRestoreIfNeeded(libDir)).toThrow();
    // 回滚失败不删标记：备份目录与换入内容原样保留，等待下次启动重试。
    expect(fs.existsSync(statePath)).toBe(true);
    expect(fs.readFileSync(path.join(libDir, ".cheeses", "collab.sqlite"))).toEqual(NEW_COLLAB);
    // 第二次重启（权限恢复后）按同一清单补齐：旧真身移回、标记清零。
    fs.chmodSync(ontologyDir, 0o755);
    expect(recoverIncompleteRestoreIfNeeded(libDir)).toBe(true);
    expect(fs.readFileSync(path.join(libDir, "ontology", "ontology.yaml"), "utf8")).toBe(
      OLD_ONTOLOGY_YAML,
    );
    expect(fs.existsSync(path.join(libDir, "notes", "new.md"))).toBe(false);
    expect(fs.existsSync(statePath)).toBe(false);
  });

  it("其他库的交换标记不被本库启动误删；其归属库启动时才回滚", () => {
    const parentDir = makeTempParent("cheeses-restore-foreign-");
    const libA = path.join(parentDir, "lib-a");
    fs.mkdirSync(libA, { recursive: true });
    fs.writeFileSync(path.join(libA, "ontology.yaml"), "A 当前内容\n");
    const libB = path.join(parentDir, "lib-b");
    fs.mkdirSync(path.join(libB, "ontology"), { recursive: true });
    fs.writeFileSync(path.join(libB, "ontology", "ontology.yaml"), "B 换入内容\n");
    const bakDir = path.join(parentDir, ".cheeses-restore-bak-b");
    fs.mkdirSync(path.join(bakDir, "ontology"), { recursive: true });
    fs.writeFileSync(path.join(bakDir, "ontology", "ontology.yaml"), "B 旧真身\n");
    const statePath = path.join(parentDir, RESTORE_STATE_FILENAME);
    const marker = {
      state: "swapping",
      libraryRealDir: libB,
      backupDir: bakDir,
      stageDir: path.join(parentDir, ".cheeses-restore-stage-b"),
      movedOldRelPaths: ["ontology"],
      installedRelPaths: ["ontology/ontology.yaml"],
    };
    const markerBytes = JSON.stringify(marker);
    fs.writeFileSync(statePath, markerBytes);

    // A 库启动：发现的是 B 库标记——绝不清除、绝不动 B 的任何内容。
    expect(recoverIncompleteRestoreIfNeeded(libA)).toBe(true);
    expect(fs.readFileSync(statePath, "utf8")).toBe(markerBytes);
    expect(fs.readFileSync(path.join(libB, "ontology", "ontology.yaml"), "utf8")).toBe(
      "B 换入内容\n",
    );
    // B 库启动：按清单回滚自身，标记清除。
    expect(recoverIncompleteRestoreIfNeeded(libB)).toBe(true);
    expect(fs.readFileSync(path.join(libB, "ontology", "ontology.yaml"), "utf8")).toBe(
      "B 旧真身\n",
    );
    expect(fs.existsSync(statePath)).toBe(false);
    expect(fs.existsSync(bakDir)).toBe(false);
    // A 库始终未被波及。
    expect(fs.readFileSync(path.join(libA, "ontology.yaml"), "utf8")).toBe("A 当前内容\n");
  });

  it("交换标记损坏（无法解析）：抛错阻断启动且标记原样保留，不静默删除后带未知状态开库", () => {
    const parentDir = makeTempParent("cheeses-restore-corrupt-");
    const libDir = path.join(parentDir, "lib");
    fs.mkdirSync(libDir, { recursive: true });
    fs.writeFileSync(path.join(libDir, "ontology.yaml"), "不可判定的现状\n");
    const statePath = path.join(parentDir, RESTORE_STATE_FILENAME);
    fs.writeFileSync(statePath, "{not-json");
    expect(() => recoverIncompleteRestoreIfNeeded(libDir)).toThrow();
    expect(fs.readFileSync(statePath, "utf8")).toBe("{not-json");
    expect(fs.readFileSync(path.join(libDir, "ontology.yaml"), "utf8")).toBe("不可判定的现状\n");
  });
});

/**
 * 反例 B（#177 第七批恢复安全退化，独立复核故障注入）：预登记的 installedRelPaths 是
 * **意图**，不等于已安装。旧实现无条件按意图 rm——五类注入至少一类导致旧概念丢失、
 * 排除规则丢失或账号登录 401。以下每个用例先注入「kill 后的盘面」（库内现状 + 备份
 * 目录 + 交换标记），重启恢复后按**逐字节内容**判定，绝不只看退出码。
 */

const OLD_CONCEPT_MD = "# 概念一\n\n旧库唯一概念正文，缺备份即灭失。\n";
const OLD_STRAY_NOTE = "原始普通笔记，恢复链路绝不触碰。\n";
const MERGED_ONTOLOGY_YAML = `${OLD_ONTOLOGY_YAML}# finalize 窗口生成的合并底稿\n`;

const OLD_CORE_TREE: TreeFiles = {
  "ontology/ontology.yaml": OLD_ONTOLOGY_YAML,
  "ontology/sources.yaml": OLD_SOURCES_YAML,
  ".cheeses/collab.sqlite": OLD_COLLAB,
};
/** 注入盘面用的旧库完整原件（三类受管根 + 普通笔记）。 */
const INJECTED_ORIGINAL_TREE: TreeFiles = {
  ...OLD_CORE_TREE,
  "concepts/c1.md": OLD_CONCEPT_MD,
  "随手笔记.md": OLD_STRAY_NOTE,
};
/** 成功提交后的库内终态（换入新内容，旧原件已被不可逆清理）。 */
const INJECTED_COMMITTED_TREE: TreeFiles = {
  "ontology/ontology.yaml": NEW_ONTOLOGY_YAML,
  "ontology/sources.yaml": NEW_SOURCES_YAML,
  ".cheeses/collab.sqlite": NEW_COLLAB,
  "notes/new.md": NEW_STRAY_NOTE,
};
const FULL_MOVED_ROOTS = ["ontology", "concepts", ".cheeses/collab.sqlite"];
const FULL_INSTALLED_RELS = [
  "ontology/ontology.yaml",
  "ontology/sources.yaml",
  ".cheeses/collab.sqlite",
  "notes/new.md",
];

type TreeFiles = Readonly<Record<string, string | Buffer>>;

function writeTree(root: string, files: TreeFiles): void {
  for (const [rel, bytes] of Object.entries(files)) {
    const dest = path.join(root, rel);
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.writeFileSync(dest, bytes);
  }
}

function readTree(root: string): Record<string, Buffer> {
  const tree: Record<string, Buffer> = {};
  const walk = (current: string, rel: string): void => {
    for (const entry of fs.readdirSync(current, { withFileTypes: true })) {
      const childPath = path.join(current, entry.name);
      const childRel = rel === "" ? entry.name : `${rel}/${entry.name}`;
      if (entry.isDirectory()) walk(childPath, childRel);
      else tree[childRel] = fs.readFileSync(childPath);
    }
  };
  if (fs.existsSync(root)) walk(root, "");
  return tree;
}

/** 逐字节断言目录内容（既不多也不少），杜绝只看退出码的弱断言。 */
function expectTree(root: string, files: TreeFiles): void {
  const actual = readTree(root);
  expect(Object.keys(actual).sort()).toEqual(Object.keys(files).sort());
  for (const [rel, bytes] of Object.entries(files)) {
    expect(actual[rel]).toEqual(typeof bytes === "string" ? Buffer.from(bytes) : bytes);
  }
}

/** 注入一个中断现场：库内现状 + 备份目录 + 交换标记（等价于故障注入后 kill 留下的盘面）。 */
function seedCrashScene(
  parentDir: string,
  scene: {
    readonly libFiles: TreeFiles;
    readonly backupFiles?: TreeFiles;
    /** 旧格式标记（恒 swapping）在成功清理备份后未删时，备份目录应整体缺席。 */
    readonly omitBackupDir?: boolean;
    readonly state?: "swapping" | "committed";
    readonly movedOldRelPaths: readonly string[];
    readonly installedRelPaths: readonly string[];
  },
): { libDir: string; bakDir: string; statePath: string } {
  const libDir = path.join(parentDir, "lib");
  writeTree(libDir, scene.libFiles);
  const bakDir = path.join(parentDir, ".cheeses-restore-bak-injected");
  if (!scene.omitBackupDir) {
    writeTree(bakDir, scene.backupFiles ?? {});
  }
  const statePath = path.join(parentDir, RESTORE_STATE_FILENAME);
  fs.writeFileSync(
    statePath,
    JSON.stringify({
      state: scene.state ?? "swapping",
      libraryRealDir: libDir,
      backupDir: bakDir,
      stageDir: path.join(parentDir, ".cheeses-restore-stage-injected"),
      movedOldRelPaths: scene.movedOldRelPaths,
      installedRelPaths: scene.installedRelPaths,
    }),
  );
  return { libDir, bakDir, statePath };
}

describe("v3.7 恢复回滚内容安全（#177 反例 B：预登记意图≠已安装）", () => {
  it("反例1 标记刚落盘、旧目录尚未移出：回滚绝不删除库内唯一原件（旧概念/排除/登录零丢失）", () => {
    const parentDir = makeTempParent("cheeses-restore-f1-");
    const { libDir, statePath } = seedCrashScene(parentDir, {
      libFiles: INJECTED_ORIGINAL_TREE,
      backupFiles: {},
      movedOldRelPaths: FULL_MOVED_ROOTS,
      installedRelPaths: [...FULL_INSTALLED_RELS, "concepts/c1.md"],
    });
    // 修复前：按意图 rm ontology/concepts/collab——旧概念丢失、排除丢失、登录 401。
    expect(recoverIncompleteRestoreIfNeeded(libDir)).toBe(true);
    expectTree(libDir, INJECTED_ORIGINAL_TREE);
    expect(fs.readFileSync(path.join(libDir, "ontology", "ontology.yaml"), "utf8")).toContain(
      "测量",
    );
    expect(fs.existsSync(statePath)).toBe(false);
  });

  it("反例2 只移出一个目录（ontology 已入备份，concepts/collab 未动）：只换回有备份的根，其余原件零触碰", () => {
    const parentDir = makeTempParent("cheeses-restore-f2-");
    const { libDir, statePath } = seedCrashScene(parentDir, {
      libFiles: {
        "concepts/c1.md": OLD_CONCEPT_MD,
        ".cheeses/collab.sqlite": OLD_COLLAB,
        "随手笔记.md": OLD_STRAY_NOTE,
      },
      backupFiles: {
        "ontology/ontology.yaml": OLD_ONTOLOGY_YAML,
        "ontology/sources.yaml": OLD_SOURCES_YAML,
      },
      movedOldRelPaths: FULL_MOVED_ROOTS,
      installedRelPaths: FULL_INSTALLED_RELS,
    });
    expect(recoverIncompleteRestoreIfNeeded(libDir)).toBe(true);
    expectTree(libDir, INJECTED_ORIGINAL_TREE);
    expect(fs.existsSync(statePath)).toBe(false);
  });

  it("反例3 首次回滚移回部分根后再次中断：已归位原件不被二次回滚误删，剩余根按备份补齐", () => {
    const parentDir = makeTempParent("cheeses-restore-f3-");
    const { libDir, statePath } = seedCrashScene(parentDir, {
      libFiles: {
        // ontology 与 concepts 已被首次回滚移回（对应备份已被消费）；collab 仍换入态。
        "ontology/ontology.yaml": OLD_ONTOLOGY_YAML,
        "ontology/sources.yaml": OLD_SOURCES_YAML,
        "concepts/c1.md": OLD_CONCEPT_MD,
        ".cheeses/collab.sqlite": NEW_COLLAB,
        "随手笔记.md": OLD_STRAY_NOTE,
      },
      backupFiles: { ".cheeses/collab.sqlite": OLD_COLLAB },
      movedOldRelPaths: FULL_MOVED_ROOTS,
      installedRelPaths: FULL_INSTALLED_RELS,
    });
    expect(recoverIncompleteRestoreIfNeeded(libDir)).toBe(true);
    // 关键反例：旧实现按意图 rm 会把已回移的 ontology/concepts 唯一原件删光。
    expectTree(libDir, INJECTED_ORIGINAL_TREE);
    expect(fs.readFileSync(path.join(libDir, "ontology", "ontology.yaml"), "utf8")).toContain(
      "测量",
    );
    expect(fs.existsSync(statePath)).toBe(false);
  });

  it("反例4 回滚整体完成但标记未清（备份目录空壳）：重启零接触清标记，原件逐字节保持，二次恢复幂等", () => {
    const parentDir = makeTempParent("cheeses-restore-f4-");
    const { libDir, statePath } = seedCrashScene(parentDir, {
      libFiles: INJECTED_ORIGINAL_TREE,
      backupFiles: {},
      movedOldRelPaths: FULL_MOVED_ROOTS,
      installedRelPaths: FULL_INSTALLED_RELS,
    });
    expect(recoverIncompleteRestoreIfNeeded(libDir)).toBe(true);
    expectTree(libDir, INJECTED_ORIGINAL_TREE);
    expect(fs.existsSync(statePath)).toBe(false);
    // 幂等：标记已清，第二次启动零动作、内容零变化。
    expect(recoverIncompleteRestoreIfNeeded(libDir)).toBe(false);
    expectTree(libDir, INJECTED_ORIGINAL_TREE);
  });

  it("反例5 成功提交后清理了备份但旧格式标记未删：绝不按 swapping 误删已提交内容", () => {
    const parentDir = makeTempParent("cheeses-restore-f5-");
    const { libDir, statePath } = seedCrashScene(parentDir, {
      libFiles: INJECTED_COMMITTED_TREE,
      omitBackupDir: true,
      movedOldRelPaths: FULL_MOVED_ROOTS,
      installedRelPaths: FULL_INSTALLED_RELS,
    });
    expect(recoverIncompleteRestoreIfNeeded(libDir)).toBe(true);
    // 修复前：按 swapping 无条件 rm 意图清单——新旧两版全部灭失（最重反例）。
    expectTree(libDir, INJECTED_COMMITTED_TREE);
    expect(fs.existsSync(statePath)).toBe(false);
  });

  it("反例6 新格式 committed 标记（提交点已过、备份仍在、清理中断）：零接触清标记与残留", () => {
    const parentDir = makeTempParent("cheeses-restore-f6-");
    const { libDir, bakDir, statePath } = seedCrashScene(parentDir, {
      libFiles: INJECTED_COMMITTED_TREE,
      state: "committed",
      backupFiles: {
        "ontology/ontology.yaml": OLD_ONTOLOGY_YAML,
        "ontology/sources.yaml": OLD_SOURCES_YAML,
        "concepts/c1.md": OLD_CONCEPT_MD,
        ".cheeses/collab.sqlite": OLD_COLLAB,
      },
      movedOldRelPaths: FULL_MOVED_ROOTS,
      installedRelPaths: FULL_INSTALLED_RELS,
    });
    expect(recoverIncompleteRestoreIfNeeded(libDir)).toBe(true);
    // 提交已定：既不回滚旧内容、也不删除已提交新内容；备份/暂存/标记残留清零。
    expectTree(libDir, INJECTED_COMMITTED_TREE);
    expect(fs.existsSync(bakDir)).toBe(false);
    expect(fs.existsSync(statePath)).toBe(false);
  });

  it("反例7 缺 ontology.yaml 旧包：合并底稿生成后中断 → 旧 ontology 真身原样回归、底稿清零", async () => {
    const parentDir = makeTempParent("cheeses-restore-f7-");
    const libDir = seedOldLibrary(parentDir);
    const noOntologyArchive: ArchiveContent = {
      files: [{ rel: ".cheeses/collab.sqlite", bytes: NEW_COLLAB }],
    };
    await expect(
      runRestoreWithStub(libDir, noOntologyArchive, () => {
        // finalize 真实窗口：更严范围合并以恢复前真身为底稿落盘后进程死亡。
        fs.mkdirSync(path.join(libDir, "ontology"), { recursive: true });
        fs.writeFileSync(path.join(libDir, "ontology", "ontology.yaml"), MERGED_ONTOLOGY_YAML);
        throw new Error("simulated-process-death");
      }),
    ).rejects.toThrow("simulated-process-death");
    // 整体回滚：合并底稿随换入根整根清除（整根先清后回移，旧实现按清单逐文件删会
    // 在回移 rename 撞上非空目录 ENOTEMPTY → 回滚失败标记滞留），旧排除逐字节回归。
    expectTree(libDir, OLD_CORE_TREE);
    expect(fs.readFileSync(path.join(libDir, "ontology", "ontology.yaml"), "utf8")).toBe(
      OLD_ONTOLOGY_YAML,
    );
    expect(fs.existsSync(path.join(parentDir, RESTORE_STATE_FILENAME))).toBe(false);
    expect(fs.readdirSync(parentDir).filter((name) => name.startsWith(".cheeses-restore"))).toEqual(
      [],
    );
  });

  it("反例8 缺 ontology.yaml 旧包合并底稿生成后进程死亡（盘面重放）：重启回滚不丢旧排除", async () => {
    const { libDir, statePath } = await captureAndReplayCrash(
      { files: [{ rel: ".cheeses/collab.sqlite", bytes: NEW_COLLAB }] },
      (sourceLib) => {
        fs.mkdirSync(path.join(sourceLib, "ontology"), { recursive: true });
        fs.writeFileSync(path.join(sourceLib, "ontology", "ontology.yaml"), MERGED_ONTOLOGY_YAML);
      },
    );
    expect(recoverIncompleteRestoreIfNeeded(libDir)).toBe(true);
    expectTree(libDir, OLD_CORE_TREE);
    expect(fs.readFileSync(path.join(libDir, "ontology", "ontology.yaml"), "utf8")).toBe(
      OLD_ONTOLOGY_YAML,
    );
    expect(fs.existsSync(statePath)).toBe(false);
  });

  it("反例9 换入根含归档嵌套新目录与暂存残留：整根先清后回移，回滚零 ENOTEMPTY 一次完成", async () => {
    const parentDir = makeTempParent("cheeses-restore-f9-");
    const libDir = seedOldLibrary(parentDir);
    const nestedArchive: ArchiveContent = {
      files: [
        { rel: "ontology/ontology.yaml", bytes: Buffer.from(NEW_ONTOLOGY_YAML) },
        { rel: "ontology/子目录/new.md", bytes: Buffer.from("归档嵌套新文件\n") },
        { rel: "ontology/深/层.md", bytes: Buffer.from("归档深层新文件\n") },
        { rel: ".cheeses/collab.sqlite", bytes: NEW_COLLAB },
      ],
    };
    await expect(
      runRestoreWithStub(libDir, nestedArchive, () => {
        // finalize 窗口留下的持久化暂存残留（不在归档清单内）：按清单逐文件删的旧实现
        // 会把它留下，回移 rename 撞非空目录 ENOTEMPTY → 回滚失败标记滞留。
        fs.writeFileSync(path.join(libDir, "ontology", ".ontology.yaml.tmp-残留"), "staging\n");
        throw new Error("simulated-process-death");
      }),
    ).rejects.toThrow("simulated-process-death");
    expectTree(libDir, OLD_CORE_TREE);
    expect(fs.existsSync(path.join(libDir, "ontology", "子目录"))).toBe(false);
    expect(fs.existsSync(path.join(libDir, "ontology", ".ontology.yaml.tmp-残留"))).toBe(false);
    expect(fs.existsSync(path.join(parentDir, RESTORE_STATE_FILENAME))).toBe(false);
  });
});
