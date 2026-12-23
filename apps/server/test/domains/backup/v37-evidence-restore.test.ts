import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  CheesesError,
  LOCAL_OWNER_AUTH_CONTEXT,
  SPEC_VERSION,
  type SourceDocumentEntry,
} from "@cheeses/shared";
import * as tar from "tar";
import { afterEach, describe, expect, it } from "vitest";
import { createTempVault } from "../../../../../vitest.setup.js";
import { AuditChainManager } from "../../../src/core/audit-chain.js";
import {
  createEvidenceWriter,
  isExcludedMaskedPath,
} from "../../../src/core/collab-evidence-ops.js";
import { CollabSqliteEngine } from "../../../src/core/collab-sqlite-ops.js";
import { CommandService } from "../../../src/core/command.js";
import { loadOntologyFile, sha256Hex } from "../../../src/core/loader-truth.js";
import { serializeYamlFile } from "../../../src/core/loader-yaml.js";
import type { ReadModelStore } from "../../../src/core/read-model.js";
import { SqliteFtsReadModelStore } from "../../../src/core/sqlite-store.js";
import { BackupService } from "../../../src/domains/backup/index.js";
import { hashSourceRange } from "../../../src/domains/documents/evidence-capture.js";
import { createEvidenceKnowledgePackService } from "../../../src/domains/documents/evidence-knowledge-pack.js";

/**
 * v3.7 W2（ADR-118）：恢复后历史起点按**已验证清单的 collab_schema_version**判定——
 * - 2.2.x 旧包（证据八表出现前）恢复 → 恰好一行 `restore` 起点，实扫再记；
 * - 2.3.0 新包（含实际证据表为空的空库）恢复 → 零插入，不误记 2.2 起点。
 * 归档手工合成（manifest + .cheeses/collab.sqlite，逐文件 sha256 校验口径一致），
 * 全部夹具跑 `os.tmpdir()`。Windows 兼容：所有 SQLite 句柄在 afterEach 目录清理前
 * 可靠关闭（仓库既有 openEngines/openStores 模式），测试体不做提前 rmSync。
 */

const engines: CollabSqliteEngine[] = [];
const stores: SqliteFtsReadModelStore[] = [];
const tmpDirs: string[] = [];

afterEach(() => {
  for (const engine of engines.splice(0)) {
    engine.close();
  }
  for (const store of stores.splice(0)) {
    store.close();
  }
  for (const dir of tmpDirs.splice(0)) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

function makeTargetVault(): {
  service: BackupService;
  collab: CollabSqliteEngine;
  store: SqliteFtsReadModelStore;
  command: CommandService;
  realDir: string;
} {
  const vault = createTempVault("cheeses-evidence-restore-");
  tmpDirs.push(vault.dir);
  const collab = CollabSqliteEngine.open(vault.realDir);
  engines.push(collab);
  const auditChain = new AuditChainManager(vault.realDir, collab);
  const store = new SqliteFtsReadModelStore(vault.realDir);
  stores.push(store);
  const command = new CommandService(vault.realDir, store, collab, auditChain);
  const service = new BackupService({
    libraryRealDir: vault.realDir,
    command,
    collab,
    store,
    libraryId: "lib-target",
  });
  return { service, collab, store, command, realDir: vault.realDir };
}

/** 合成最小备份归档：空 collab 快照 + 指定 schema 版本的清单。 */
async function buildArchive(collabSchemaVersion: string): Promise<Buffer> {
  const stage = fs.mkdtempSync(path.join(os.tmpdir(), "cheeses-archive-stage-"));
  tmpDirs.push(stage);
  fs.mkdirSync(path.join(stage, ".cheeses"), { recursive: true });
  // 0 字节合法 SQLite 空库：恢复后经前向迁移补建全部表（2.3.0 空库语义 / 2.2.0 旧库语义一致）
  fs.writeFileSync(path.join(stage, ".cheeses", "collab.sqlite"), "");
  const snapshot = fs.readFileSync(path.join(stage, ".cheeses", "collab.sqlite"));
  const manifest = {
    manifest_version: "2.0",
    created_at: "2026-12-22T00:00:00.000Z",
    cheeses_version: "3.7.0",
    collab_schema_version: collabSchemaVersion,
    files: [
      {
        relative_path: ".cheeses/collab.sqlite",
        sha256: crypto.createHash("sha256").update(snapshot).digest("hex"),
        size: snapshot.length,
      },
    ],
    empty_dirs: [],
  };
  fs.writeFileSync(path.join(stage, "backup-manifest.json"), JSON.stringify(manifest));
  const outDir = fs.mkdtempSync(path.join(os.tmpdir(), "cheeses-archive-out-"));
  tmpDirs.push(outDir);
  const archivePath = path.join(outDir, "archive.tar.gz");
  await tar.create({ gzip: true, file: archivePath, cwd: stage, portable: true }, [
    "backup-manifest.json",
    ".cheeses",
  ]);
  return fs.readFileSync(archivePath);
}

describe("v3.7 W2 恢复历史起点按清单版本判定", () => {
  it("恢复 2.2.0 旧包：恰有一行 restore 历史起点", async () => {
    const { service, collab } = makeTargetVault();
    const archive = await buildArchive("2.2.0");
    const sha = crypto.createHash("sha256").update(archive).digest("hex");
    const result = await service.runRestore(new Uint8Array(archive), sha, LOCAL_OWNER_AUTH_CONTEXT);
    expect(result.restored).toBe(true);
    const rows = collab.db
      .prepare(
        "SELECT reason, started_at FROM evidence_history_starts WHERE library_id = 'lib-target'",
      )
      .all() as Array<{ reason: string; started_at: string }>;
    expect(rows).toHaveLength(1);
    expect(rows[0]?.reason).toBe("restore");
  });

  it("恢复实际为空的 2.3.0 新包：零历史起点插入", async () => {
    const { service, collab } = makeTargetVault();
    const archive = await buildArchive("2.3.0");
    const sha = crypto.createHash("sha256").update(archive).digest("hex");
    const result = await service.runRestore(new Uint8Array(archive), sha, LOCAL_OWNER_AUTH_CONTEXT);
    expect(result.restored).toBe(true);
    const rows = collab.db
      .prepare("SELECT reason FROM evidence_history_starts WHERE library_id = 'lib-target'")
      .all() as Array<{ reason: string }>;
    expect(rows).toHaveLength(0);
    // 迁移账已登记 2.3.0（库可正常打开继续使用）
    expect(
      collab.db
        .prepare("SELECT COUNT(*) AS count FROM collab_schema_migrations WHERE version = '2.3.0'")
        .get(),
    ).toEqual({ count: 1 });
  });
});

/**
 * v3.7 W5（AC-R24-06 / 契约 06 §证据留存与恢复）排除前备份恢复联验（P0 返工）：
 * 恢复必须先保留恢复前排除限制，按合并后的更严范围重查——仍排除就仍看不到：
 * - 排除规则不随快照回退（快照 ontology 缺该条目时恢复后仍在）；
 * - 被排除文档的历史观察定位脱敏、片段清零（含运行态之外的残留行）；
 * - 未排除文档零波及；知识包对仍排除文档直访 404、其成员不带出别组（零回读）。
 * 夹具：备份源库（无排除，含「测量/记录.md」观察）手工合成归档；目标库先排除「测量」。
 */

const NOTE_R = "# 测量记录\n\n排练厅打印两张票，早班怀疑卡纸。\n另起一行占位。\n";
const NOTE_S = "# 值守巡查\n\n晚班也怀疑卡纸，待复核。\n另起一行占位。\n";
const NOTE_T = "# 东馆台账\n\n音乐会前检查了打印票机。\n另起一行占位。\n";

async function buildBackupSourceVault(
  options: {
    /** 包内 ontology.yaml 携带的排除范围（快照自带的更松/更旧限制形态）。 */
    readonly ignorePaths?: ReadonlyArray<{ path_prefix: string; added_at: string }>;
  } = {},
): Promise<{
  collab: CollabSqliteEngine;
  store: ReadModelStore;
  command: CommandService;
  realDir: string;
  archive: Buffer;
}> {
  const vault = createTempVault("cheeses-evidence-restore-src-");
  tmpDirs.push(vault.dir);
  const collab = CollabSqliteEngine.open(vault.realDir);
  engines.push(collab);
  const auditChain = new AuditChainManager(vault.realDir, collab);
  const store = new SqliteFtsReadModelStore(vault.realDir);
  stores.push(store);
  const command = new CommandService(vault.realDir, store, collab, auditChain);
  // 备份源库：真实持久化原语落盘 ontology.yaml（排除范围按用例注入）。
  await command.persistOntologyUnlocked({
    ...store.getOntology(),
    ignore_paths: (options.ignorePaths ?? []).map((entry) => ({
      source_root: "default",
      path_prefix: entry.path_prefix,
      added_at: entry.added_at,
    })),
  });
  const entry = (id: string, relativePath: string, hash: string): SourceDocumentEntry => ({
    id,
    relative_path: relativePath,
    title: id,
    acknowledged_hash: hash,
    ingested_at: "2026-12-22T00:00:00.000Z",
    acknowledged_at: "2026-12-22T00:00:00.000Z",
  });
  const noteOf = (id: string): string =>
    id === "doc-r" ? NOTE_R : id === "doc-s" ? NOTE_S : NOTE_T;
  const pathOf = (id: string): string =>
    id === "doc-r" ? "测量/记录.md" : id === "doc-s" ? "值守/巡查.md" : "东馆/台账.md";
  await command.atomicWriteRel(
    "ontology/sources.yaml",
    serializeYamlFile({
      spec_version: SPEC_VERSION,
      documents: (["doc-r", "doc-s", "doc-t"] as const).map((id) =>
        entry(id, pathOf(id), sha256Hex(noteOf(id))),
      ),
    }),
  );
  const writer = createEvidenceWriter({ collab, libraryId: "lib-target" });
  for (const id of ["doc-r", "doc-s", "doc-t"] as const) {
    const note = noteOf(id);
    const hash = sha256Hex(note);
    writer.recordObservation({
      documentId: id,
      relativePath: pathOf(id),
      contentHash: hash,
      batchId: "initial",
      initialBatch: true,
      fragments: [
        {
          documentId: id,
          contentHash: hash,
          startLine: 2,
          endLine: 3,
          rangeHash: hashSourceRange(note, 2, 3),
          excerptSha256: hashSourceRange(note, 2, 3),
        },
      ],
      observedAt: "2026-12-22T00:00:00.000Z",
    });
  }
  // 候选组：三名成员跨「测量/值守/东馆」三篇（恢复后 doc-r 成员必须被更严范围过滤，
  // 不带出别组；存活成员仍 ≥2，组不触发 W2 排除整组清空）。
  const evidenceIdOf = (documentId: string): string => {
    const row = collab.db
      .prepare(
        "SELECT evidence_id FROM evidence_records WHERE library_id = ? AND document_id = ? LIMIT 1",
      )
      .get("lib-target", documentId) as { evidence_id: string };
    return row.evidence_id;
  };
  const now = "2026-12-22T00:00:00.000Z";
  collab.db
    .prepare(
      `INSERT INTO evidence_groups (
         group_id, library_id, topic, target_ref, rationale, status, status_reason,
         analysis_status, analysis_reason, model_id, prompt_ver, input_set_hash, output_ver,
         created_at, updated_at
       ) VALUES ('g-mixed', 'lib-target', '同一实践的候选关联', ?, '', 'valid', '', 'pending', '', '', '', '', '', ?, ?)`,
    )
    .run(evidenceIdOf("doc-s"), now, now);
  for (const documentId of ["doc-r", "doc-s", "doc-t"]) {
    collab.db
      .prepare(
        "INSERT INTO evidence_group_members (group_id, library_id, evidence_id) VALUES ('g-mixed', 'lib-target', ?)",
      )
      .run(evidenceIdOf(documentId));
  }
  // 手工合成归档：ontology 两个真身 + collab 快照（与导出口径一致的逐文件 sha256 清单）。
  const stage = fs.mkdtempSync(path.join(os.tmpdir(), "cheeses-archive-stage-"));
  tmpDirs.push(stage);
  const fileRels = ["ontology/ontology.yaml", "ontology/sources.yaml"];
  for (const rel of fileRels) {
    fs.mkdirSync(path.join(stage, path.dirname(rel)), { recursive: true });
    fs.copyFileSync(path.join(vault.realDir, rel), path.join(stage, rel));
  }
  fs.mkdirSync(path.join(stage, ".cheeses"), { recursive: true });
  collab.exportSanitizedSnapshot(path.join(stage, ".cheeses", "collab.sqlite"));
  const manifestFiles = [...fileRels, ".cheeses/collab.sqlite"].map((rel) => {
    const bytes = fs.readFileSync(path.join(stage, rel));
    return {
      relative_path: rel,
      sha256: crypto.createHash("sha256").update(bytes).digest("hex"),
      size: bytes.length,
    };
  });
  fs.writeFileSync(
    path.join(stage, "backup-manifest.json"),
    JSON.stringify({
      manifest_version: "2.0",
      created_at: "2026-12-22T00:00:00.000Z",
      cheeses_version: "3.7.0",
      collab_schema_version: "2.3.0",
      files: manifestFiles,
      empty_dirs: [],
    }),
  );
  const outDir = fs.mkdtempSync(path.join(os.tmpdir(), "cheeses-archive-out-"));
  tmpDirs.push(outDir);
  const archivePath = path.join(outDir, "archive.tar.gz");
  await tar.create(
    { gzip: true, file: archivePath, cwd: stage, portable: true },
    fs.readdirSync(stage),
  );
  return { collab, store, command, realDir: vault.realDir, archive: fs.readFileSync(archivePath) };
}

describe("v3.7 W5 恢复保留当前排除并按更严范围重查（AC-R24-06）", () => {
  it("排除前备份恢复：排除规则保留、被排除文档历史行脱敏、知识包零回读，未排除文档零波及", async () => {
    const source = await buildBackupSourceVault();
    const target = makeTargetVault();
    // 目标库预置：排除「测量」目录；三篇笔记文件在盘（排除前的备份不含排除规则）。
    for (const [dir, name, note] of [
      ["测量", "记录.md", NOTE_R],
      ["值守", "巡查.md", NOTE_S],
      ["东馆", "台账.md", NOTE_T],
    ] as const) {
      fs.mkdirSync(path.join(target.realDir, dir), { recursive: true });
      fs.writeFileSync(path.join(target.realDir, dir, name), note);
    }
    await target.command.persistOntologyUnlocked({
      ...target.store.getOntology(),
      ignore_paths: [
        { source_root: "default", path_prefix: "测量", added_at: "2026-12-23T00:00:00.000Z" },
      ],
    });

    const sha = crypto.createHash("sha256").update(source.archive).digest("hex");
    const result = await target.service.runRestore(
      new Uint8Array(source.archive),
      sha,
      LOCAL_OWNER_AUTH_CONTEXT,
    );
    expect(result.restored).toBe(true);

    // ① 排除规则不随快照回退（快照 ontology 缺「测量」条目，恢复后仍在）。
    const ignorePaths = target.store.getOntology().ignore_paths;
    expect(ignorePaths.some((item) => item.path_prefix === "测量")).toBe(true);

    // ② 被排除文档按更严范围重查清理：观察定位脱敏（含运行态之外的残留行），零回读。
    const maskedRows = target.collab.db
      .prepare(
        "SELECT relative_path FROM source_versions WHERE library_id = 'lib-target' AND document_id = 'doc-r'",
      )
      .all() as Array<{ relative_path: string }>;
    expect(maskedRows.length).toBeGreaterThan(0);
    for (const row of maskedRows) {
      expect(isExcludedMaskedPath(row.relative_path)).toBe(true);
    }

    // ③ 未排除文档零波及：观察定位保持原路径，记录与片段仍可核验。
    const keptRows = target.collab.db
      .prepare(
        "SELECT relative_path FROM source_versions WHERE library_id = 'lib-target' AND document_id = 'doc-s'",
      )
      .all() as Array<{ relative_path: string }>;
    expect(keptRows.map((row) => row.relative_path)).toEqual(["值守/巡查.md"]);
    expect(
      target.collab.db
        .prepare(
          "SELECT COUNT(*) AS c FROM evidence_records WHERE library_id = 'lib-target' AND document_id = 'doc-s'",
        )
        .get(),
    ).toEqual({ c: 1 });

    // ④ 知识包零回读：仍排除文档直访与不存在同样 404；其成员不带出别组。
    const pack = createEvidenceKnowledgePackService({
      store: target.store,
      collab: target.collab,
      libraryId: "lib-target",
      libraryRealDir: target.realDir,
      maskText: (text) => text,
    });
    try {
      pack.getPack(LOCAL_OWNER_AUTH_CONTEXT, "doc-r");
      throw new Error("被排除文档的知识包不应可读");
    } catch (error) {
      expect(error).toBeInstanceOf(CheesesError);
      expect((error as CheesesError).status).toBe(404);
    }
    const packS = pack.getPack(LOCAL_OWNER_AUTH_CONTEXT, "doc-s");
    const memberDocIds = packS.groups.flatMap((group) =>
      group.members.map((member) => member.document_id),
    );
    expect(memberDocIds).not.toContain("doc-r");
    expect(memberDocIds).toContain("doc-s");
    expect(memberDocIds).toContain("doc-t");
  });
});

/**
 * v3.7 fix3b（S6 复验 / AC-R24-06）：更严范围合并必须在物理替换的安全窗口内落盘
 *（finalizeInstalled：备份还在、交换标记未清），失败整体回滚——不存在「新内容已替换、
 * 限制未落盘」的中间态，异常重启不丢排除限制、已排除资料不再进模型范围。
 */

/** 预置排除并返回其当前限制（真实持久化原语落盘 ontology.yaml）。 */
async function seedExclusion(
  target: Awaited<ReturnType<typeof makeTargetVault>>,
  prefixes: readonly string[],
): Promise<void> {
  await target.command.persistOntologyUnlocked({
    ...target.store.getOntology(),
    ignore_paths: prefixes.map((path_prefix, index) => ({
      source_root: "default",
      path_prefix,
      added_at: `2026-12-23T00:00:0${index}.000Z`,
    })),
  });
}

function scopePrefixes(entries: readonly { path_prefix: string }[]): string[] {
  return entries.map((entry) => entry.path_prefix);
}

describe("v3.7 fix3b 恢复在替换安全窗口内落盘排除限制（S6 复验）", () => {
  it("包内无 ontology.yaml：恢复后排除仍生效且已落盘（重启读盘不丢、资料不再直访）", async () => {
    const target = makeTargetVault();
    await seedExclusion(target, ["测量"]);
    const archive = await buildArchive("2.3.0");
    const sha = crypto.createHash("sha256").update(archive).digest("hex");
    const result = await target.service.runRestore(
      new Uint8Array(archive),
      sha,
      LOCAL_OWNER_AUTH_CONTEXT,
    );
    expect(result.restored).toBe(true);
    // 运行态与磁盘 truth 一致：重启（loadOntologyFile）读到同一更严范围。
    expect(scopePrefixes(target.store.getOntology().ignore_paths)).toContain("测量");
    const onDisk = loadOntologyFile(target.realDir);
    expect(onDisk.exists).toBe(true);
    expect(scopePrefixes(onDisk.file.ignore_paths)).toContain("测量");
  });

  it("包内有 ontology.yaml：按更严范围并集合并（同目录去重单一限制），当前限制不随快照回退", async () => {
    const target = makeTargetVault();
    await seedExclusion(target, ["测量", "东馆"]);
    // 包内 ontology.yaml 含「值守」与重叠的「测量」（added_at 不同）：同目录更严限制
    // 合并后必须去重为单一限制，其余按并集保留。
    const source = await buildBackupSourceVault({
      ignorePaths: [
        { path_prefix: "值守", added_at: "2026-12-22T09:00:00.000Z" },
        { path_prefix: "测量", added_at: "2026-12-22T08:00:00.000Z" },
      ],
    });
    const sha = crypto.createHash("sha256").update(source.archive).digest("hex");
    const result = await target.service.runRestore(
      new Uint8Array(source.archive),
      sha,
      LOCAL_OWNER_AUTH_CONTEXT,
    );
    expect(result.restored).toBe(true);
    const merged = scopePrefixes(target.store.getOntology().ignore_paths);
    expect(merged).toContain("测量");
    expect(merged).toContain("东馆");
    expect(merged).toContain("值守");
    expect(merged.filter((prefix) => prefix === "测量")).toHaveLength(1);
    const onDisk = loadOntologyFile(target.realDir);
    expect(onDisk.exists).toBe(true);
    expect(scopePrefixes(onDisk.file.ignore_paths)).toEqual(
      expect.arrayContaining(["测量", "东馆", "值守"]),
    );
    expect(
      scopePrefixes(onDisk.file.ignore_paths).filter((prefix) => prefix === "测量"),
    ).toHaveLength(1);
  });

  it("合并落盘失败（模拟临时文件 rename EACCES）→ 整体回滚：旧排除仍在盘上、交换标记清零、重启不送模", async () => {
    const target = makeTargetVault();
    await seedExclusion(target, ["测量"]);
    const archive = await buildArchive("2.3.0");
    const sha = crypto.createHash("sha256").update(archive).digest("hex");
    // 只替换持久化原语（合并落盘的临时文件 rename 抛 EACCES），其余恢复路径全真实。
    const eaccs = Object.assign(new Error("EACCES: rename ontology.yaml.tmp"), { code: "EACCES" });
    const failingCommand = new Proxy(target.command, {
      get(targetCommand, prop, receiver) {
        if (prop === "persistOntologyUnlocked") {
          return async () => {
            throw eaccs;
          };
        }
        return Reflect.get(targetCommand, prop, receiver);
      },
    });
    const failingService = new BackupService({
      libraryRealDir: target.realDir,
      command: failingCommand as unknown as CommandService,
      collab: target.collab,
      store: target.store,
      libraryId: "lib-target",
    });
    await expect(
      failingService.runRestore(new Uint8Array(archive), sha, LOCAL_OWNER_AUTH_CONTEXT),
    ).rejects.toThrow();
    // 回滚：旧 ontology.yaml（含排除）原样在盘，运行态不变——恢复失败绝不半落地。
    expect(scopePrefixes(loadOntologyFile(target.realDir).file.ignore_paths)).toContain("测量");
    expect(scopePrefixes(target.store.getOntology().ignore_paths)).toContain("测量");
    // 交换标记与备份/暂存目录清零：重启无残留恢复逻辑可触发（不会读到排除目录再送模）。
    const parentEntries = fs.readdirSync(path.dirname(target.realDir));
    expect(parentEntries.filter((name) => name.startsWith(".cheeses-restore"))).toEqual([]);
    // 协作库句柄在 finally 重开后可用（后续请求不受失败影响）。
    expect(
      target.collab.db.prepare("SELECT COUNT(*) AS count FROM evidence_history_starts").get() as {
        count: number;
      },
    ).toEqual({ count: 0 });
  });
});
