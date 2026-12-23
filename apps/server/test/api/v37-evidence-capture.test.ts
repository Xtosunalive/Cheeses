import fs from "node:fs";
import path from "node:path";
import {
  AI_CONSUMER_AUTH_CONTEXT,
  ANONYMOUS_AUTH_CONTEXT,
  API_PATHS,
  LOCAL_OWNER_AUTH_CONTEXT,
} from "@cheeses/shared";
import Database from "better-sqlite3";
import { describe, expect, it, vi } from "vitest";
import { createTempVault } from "../../../../vitest.setup.js";
import { createApp } from "../../src/app.js";
import { EVIDENCE_INITIAL_BATCH_ID } from "../../src/core/collab-evidence-ops.js";
import type { CollabSqliteEngine } from "../../src/core/collab-sqlite-ops.js";
import {
  type EvidenceReadBack,
  captureEvidenceForScan,
  hashRangeLines,
  hashSourceRange,
} from "../../src/domains/documents/evidence-capture.js";

/**
 * v3.7 W2 F1 历史证据采集集成回归（契约 06 §证据留存与恢复 / UI-R24-01 / AC-R24-01）：
 * - 真实文件新增与修改经原 watcher 扫描入口触发采集，原始笔记逐字节零改写；
 * - 同库同文档连续同哈希零新增；同身份移动只更新定位；A→B→A 记三次观察（B 零原段占一次）；
 * - 初始批边界在遍历前落定：首采全失败也记边界，重启新文件不混入初始批；
 * - 回调失败隔离只记固定描述与安全错误码，含路径与正文的原始异常零外泄，扫描仍 200；
 * - 排除清理 excerpt 与定位，重开同哈希仍重采一次；
 * - 扫描→采集竞态：原文改写后不记录缓存旧版本，下次实扫补采；
 * - 回读走运行态装配入口：仅本机登录用户、仅最新观察且区间须落 evidence_records；
 * - 真实切库 A→B→A：按绑定 ID 归属；挂起同步切库后释放自然拒绝，原库分别记录两个回调
 *   故障与一次关闭拒绝，目标库零误写。
 * 全部夹具跑 `os.tmpdir()`。
 */

function writeVaultFile(vaultDir: string, relPath: string, content: string): void {
  const abs = path.join(vaultDir, relPath);
  fs.mkdirSync(path.dirname(abs), { recursive: true });
  fs.writeFileSync(abs, content, "utf8");
}

const DOC_A = [
  "# 早班",
  "",
  "排练厅打印两张票，早班怀疑卡纸。",
  "",
  "- 列表项甲",
  "- 列表项乙",
  "",
  "> 引用一句",
  "",
  "```text",
  "code-line-1",
  "code-line-2",
  "```",
  "",
].join("\n");

interface ObservationRow {
  source_sequence: number;
  document_id: string;
  relative_path: string;
  content_hash: string;
  batch_id: string;
  initial_batch: number;
  excerpt_count: number;
}

function listObservations(collab: CollabSqliteEngine, libraryId: string): ObservationRow[] {
  return collab.db
    .prepare(
      "SELECT source_sequence, document_id, relative_path, content_hash, batch_id, initial_batch, excerpt_count FROM source_versions WHERE library_id = ? ORDER BY source_sequence",
    )
    .all(libraryId) as ObservationRow[];
}

/** 运行态绑定的目标库 ID 是注册 UUID：首扫后从库内读回。 */
function actualLibraryId(collab: CollabSqliteEngine): string {
  return (
    collab.db.prepare("SELECT DISTINCT library_id AS id FROM source_versions").get() as {
      id: string;
    }
  ).id;
}

function countRecords(collab: CollabSqliteEngine, libraryId: string): number {
  return (
    collab.db
      .prepare("SELECT COUNT(*) AS count FROM evidence_records WHERE library_id = ?")
      .get(libraryId) as {
      count: number;
    }
  ).count;
}

describe("v3.7 W2 历史证据采集（扫描完成回调列表）", () => {
  it("首扫记初始批与全部允许原段；原笔记逐字节零改写；重扫同哈希零新增", async () => {
    const vault = createTempVault("cheeses-evidence-int-");
    writeVaultFile(vault.realDir, "notes/morning.md", DOC_A);
    const before = fs.readFileSync(path.join(vault.realDir, "notes/morning.md"));

    const { services } = createApp({ libraryRealDir: vault.realDir, watcherEnabled: false });
    await services.system.initializeOnBoot();
    await services.documents.runSyncedScan("boot");

    const collab = services.collab as unknown as CollabSqliteEngine;
    const libraryId = actualLibraryId(collab);
    const rows = listObservations(collab, libraryId);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      document_id: expect.any(String),
      batch_id: EVIDENCE_INITIAL_BATCH_ID,
      initial_batch: 1,
      excerpt_count: 4, // prose + list + blockquote + code（标题与空行计零）
    });
    expect(countRecords(collab, libraryId)).toBe(4);

    // 片段只存定位与哈希，excerpt 恒空串
    const excerpts = collab.db
      .prepare(
        "SELECT excerpt, start_line, end_line FROM evidence_records WHERE library_id = ? ORDER BY start_line",
      )
      .all(libraryId) as Array<{ excerpt: string; start_line: number; end_line: number }>;
    for (const record of excerpts) {
      expect(record.excerpt).toBe("");
    }
    expect(excerpts[0]).toMatchObject({ start_line: 3, end_line: 3 });
    expect(excerpts[3]).toMatchObject({ start_line: 10, end_line: 13 }); // 代码块含闭合围栏

    // 重扫同哈希零新增
    await services.documents.runSyncedScan("watcher");
    expect(listObservations(collab, libraryId)).toHaveLength(1);

    // 原笔记逐字节零改写
    expect(fs.readFileSync(path.join(vault.realDir, "notes/morning.md")).equals(before)).toBe(true);
    vault.cleanup();
  });

  it("A→B→A 记三次观察且序号递增，B 零原段占一次；同身份移动只更新定位", async () => {
    const vault = createTempVault("cheeses-evidence-aba-");
    writeVaultFile(vault.realDir, "notes/morning.md", DOC_A);
    const { services } = createApp({ libraryRealDir: vault.realDir, watcherEnabled: false });
    await services.system.initializeOnBoot();
    await services.documents.runSyncedScan("boot");
    const collab = services.collab as unknown as CollabSqliteEngine;

    writeVaultFile(vault.realDir, "notes/morning.md", "# 只有标题\n\n\n");
    await services.documents.runSyncedScan("watcher");

    writeVaultFile(vault.realDir, "notes/morning.md", DOC_A);
    await services.documents.runSyncedScan("watcher");

    const libraryId = actualLibraryId(collab);
    const rows = listObservations(collab, libraryId);
    expect(rows).toHaveLength(3);
    expect(rows.map((row) => row.source_sequence)).toEqual([1, 2, 3]);
    expect(rows[1]?.excerpt_count).toBe(0);
    expect(rows[2]?.excerpt_count).toBe(4);
    expect(rows[0]?.batch_id).toBe(EVIDENCE_INITIAL_BATCH_ID);
    expect(rows[1]?.batch_id).not.toBe(EVIDENCE_INITIAL_BATCH_ID);
    expect(countRecords(collab, libraryId)).toBe(4 + 0 + 4);

    // 同身份移动（同内容新路径）：只更新定位，不新增观察
    fs.renameSync(
      path.join(vault.realDir, "notes/morning.md"),
      path.join(vault.realDir, "notes/renamed.md"),
    );
    await services.documents.runSyncedScan("watcher");
    const afterMove = listObservations(collab, libraryId);
    expect(afterMove).toHaveLength(3);
    for (const row of afterMove) {
      expect(row.relative_path).toBe("notes/renamed.md");
    }
    vault.cleanup();
  });

  it("首批全失败重启后原文件归原初始批，新文件不混入；派生刷新零采集", async () => {
    const vault = createTempVault("cheeses-evidence-batch-");
    writeVaultFile(vault.realDir, "notes/first.md", "# 第一篇\n\n首段内容。\n");
    writeVaultFile(vault.realDir, "notes/second.md", "# 第二篇\n\n次段内容。\n");
    const { services } = createApp({ libraryRealDir: vault.realDir, watcherEnabled: false });
    await services.system.initializeOnBoot();
    await services.documents.runSyncedScan("boot");
    const collab = services.collab as unknown as CollabSqliteEngine;
    const libraryId = actualLibraryId(collab);
    expect(listObservations(collab, libraryId)).toHaveLength(2);
    // 首次采集尝试前已持久化初始边界（不靠成功观察反推）
    expect(
      collab.db
        .prepare("SELECT reason FROM evidence_history_starts WHERE library_id = ?")
        .get(libraryId),
    ).toEqual({ reason: "initial_batch" });

    // 模拟首批**全部**写缺（写入故障回滚）：删除全部观察与片段，边界行保留
    collab.db.prepare("DELETE FROM evidence_records WHERE library_id = ?").run(libraryId);
    collab.db.prepare("DELETE FROM source_versions WHERE library_id = ?").run(libraryId);
    await services.documents.runSyncedScan("watcher");
    const rows = listObservations(collab, libraryId);
    expect(rows).toHaveLength(2);
    for (const row of rows) {
      expect(row).toMatchObject({ batch_id: EVIDENCE_INITIAL_BATCH_ID, initial_batch: 1 });
    }

    // 边界之后新登记的文件：独立扫描批，绝不混入初始批
    writeVaultFile(vault.realDir, "notes/third.md", "# 第三篇\n\n新段内容。\n");
    await services.documents.runSyncedScan("watcher");
    const rowsAfterNew = listObservations(collab, libraryId);
    expect(rowsAfterNew).toHaveLength(3);
    const third = rowsAfterNew.find((row) => row.relative_path === "notes/third.md");
    expect(third).toMatchObject({ initial_batch: 0 });
    expect(third?.batch_id).not.toBe(EVIDENCE_INITIAL_BATCH_ID);
    expect(third?.batch_id).toMatch(/^scan-/);

    // 派生刷新（文档域刷新入口）零采集
    const beforeDerived = listObservations(collab, libraryId).length;
    services.documents.refreshDiscoveryForAllActiveDocuments();
    expect(listObservations(collab, libraryId)).toHaveLength(beforeDerived);
    vault.cleanup();
  });

  it("排除清理片段原文与定位；重新开放后同哈希仍重采一次", async () => {
    const vault = createTempVault("cheeses-evidence-exclude-");
    writeVaultFile(vault.realDir, "notes/morning.md", DOC_A);
    const { app, services } = createApp({ libraryRealDir: vault.realDir, watcherEnabled: false });
    await services.system.initializeOnBoot();
    await services.documents.runSyncedScan("boot");
    const collab = services.collab as unknown as CollabSqliteEngine;

    // 排除目录：走 blacklist_change 实扫 → 片段原文清除、定位脱敏
    const exRes = await app.request(API_PATHS.SETTINGS_IGNORE_PATHS, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ source_root: "default", path_prefix: "notes" }),
    });
    expect(exRes.status).toBe(200);
    await services.documents.runSyncedScan("blacklist_change");

    const libraryId = actualLibraryId(collab);
    const records = collab.db
      .prepare("SELECT excerpt FROM evidence_records WHERE library_id = ?")
      .all(libraryId) as Array<{ excerpt: string }>;
    expect(records.length).toBeGreaterThan(0);
    for (const record of records) {
      expect(record.excerpt).toBe("");
    }
    const masked = listObservations(collab, libraryId)[0];
    expect(masked?.relative_path.startsWith("\u0000excluded/")).toBe(true);

    // 重新开放：同哈希也必须重采一次
    const delRes = await app.request(API_PATHS.SETTINGS_IGNORE_PATHS, {
      method: "DELETE",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ source_root: "default", path_prefix: "notes" }),
    });
    expect(delRes.status).toBe(200);
    await services.documents.runSyncedScan("blacklist_change");

    const rows = listObservations(collab, libraryId);
    expect(rows).toHaveLength(2);
    const reopened = rows[1];
    expect(reopened?.relative_path).toBe("notes/morning.md");
    expect(reopened?.content_hash).toBe(rows[0]?.content_hash);
    expect(reopened?.excerpt_count).toBe(4);
    vault.cleanup();
  });

  it("回调失败隔离：注入含路径与正文的错误仍 200，历史继续，原始异常零外泄", async () => {
    const vault = createTempVault("cheeses-evidence-isolate-");
    writeVaultFile(vault.realDir, "notes/morning.md", DOC_A);
    const { app, services } = createApp({ libraryRealDir: vault.realDir, watcherEnabled: false });
    await services.system.initializeOnBoot();
    await services.documents.runSyncedScan("boot");
    const collab = services.collab as unknown as CollabSqliteEngine;
    const libraryId = actualLibraryId(collab);
    const secretPath = path.join(vault.realDir, "notes/morning.md");

    services.documents.addAfterScanCallback({
      name: "always-fails",
      run: () => {
        throw new Error(`boom: ${secretPath} 正文=${DOC_A}`);
      },
    });
    const res = await app.request(API_PATHS.LIBRARY_SCAN, { method: "POST" });
    expect(res.status).toBe(200);
    await services.documents.runSyncedScan("watcher");
    expect(listObservations(collab, libraryId)).toHaveLength(1); // 采集回调仍执行且幂等

    const logs = services.store.listRecentSyncLogs(10);
    const failureLog = logs.find(
      (log) => log.status === "error" && log.summary.includes("always-fails"),
    );
    expect(failureLog).toBeDefined();
    expect(failureLog?.summary).toContain("INTERNAL_ERROR");
    // 固定描述 + 安全错误码：原始异常消息（绝对路径与正文）不得进 sync_logs
    expect(failureLog?.summary).not.toContain("boom");
    expect(failureLog?.summary).not.toContain(vault.realDir);
    expect(failureLog?.summary).not.toContain("排练厅");
    vault.cleanup();
  });

  it("扫描→采集竞态：原文改写后不记录缓存旧版本，下次实扫补采", async () => {
    const vault = createTempVault("cheeses-evidence-race-");
    const v1 = "# 早班\n\n第一版原段。\n";
    writeVaultFile(vault.realDir, "notes/race.md", v1);
    const { services } = createApp({ libraryRealDir: vault.realDir, watcherEnabled: false });
    await services.system.initializeOnBoot();
    await services.documents.runSyncedScan("boot");
    const collab = services.collab as unknown as CollabSqliteEngine;
    const libraryId = actualLibraryId(collab);
    expect(listObservations(collab, libraryId)).toHaveLength(1);

    // 模拟观察写缺后、补采尝试前原文被改写：待采观察需新建，但磁盘已不是扫描登记版本
    collab.db.prepare("DELETE FROM evidence_records WHERE library_id = ?").run(libraryId);
    collab.db.prepare("DELETE FROM source_versions WHERE library_id = ?").run(libraryId);
    const v2 = "# 早班\n\n第二版改写原段。\n";
    writeVaultFile(vault.realDir, "notes/race.md", v2);
    expect(() =>
      captureEvidenceForScan({
        collab,
        store: services.store,
        libraryRealDir: vault.realDir,
        libraryId,
      }),
    ).toThrow(/部分失败/); // 实时哈希与扫描登记不一致 → 本篇跳过，不记录缓存旧版本
    expect(listObservations(collab, libraryId)).toHaveLength(0);

    // 下次实扫按新原文补采
    await services.documents.runSyncedScan("watcher");
    const rowsAfter = listObservations(collab, libraryId);
    expect(rowsAfter).toHaveLength(1);
    expect(rowsAfter[0]?.excerpt_count).toBe(1);
    expect(fs.readFileSync(path.join(vault.realDir, "notes/race.md"), "utf8")).toBe(v2);
    vault.cleanup();
  });

  it("回读（运行态装配入口）：匿名与 AI 拒绝、伪造未登记区间拒绝、旧序号拒绝、一致放行、改写与排除拒绝", async () => {
    const vault = createTempVault("cheeses-evidence-readback-");
    const raw = "# 标题\n\n第一段原句。\n\n第二段原句。\n";
    writeVaultFile(vault.realDir, "notes/lines.md", raw);
    const { app, services } = createApp({ libraryRealDir: vault.realDir, watcherEnabled: false });
    await services.system.initializeOnBoot();
    await services.documents.runSyncedScan("boot");
    const collab = services.collab as unknown as CollabSqliteEngine;
    const libraryId = actualLibraryId(collab);
    // 直接使用运行态装配的本机读入口（复用既有 PII 脱敏器，不走任意自定义回调）
    const readBack: EvidenceReadBack = services.evidenceReadBack.readBack;
    const observation = listObservations(collab, libraryId)[0];
    const docId = observation?.document_id ?? "";
    const sequence = observation?.source_sequence ?? 0;
    const rangeHash = hashSourceRange(raw, 3, 3);

    // 匿名与 AI 身份一律拒绝（W2 无 AI 消费）
    expect(() =>
      readBack({
        documentId: docId,
        sourceSequence: sequence,
        startLine: 3,
        endLine: 3,
        rangeHash,
        auth: ANONYMOUS_AUTH_CONTEXT,
      }),
    ).toThrow(/仅限本机登录用户/);
    expect(() =>
      readBack({
        documentId: docId,
        sourceSequence: sequence,
        startLine: 3,
        endLine: 3,
        rangeHash,
        auth: AI_CONSUMER_AUTH_CONTEXT,
      }),
    ).toThrow(/仅限本机登录用户/);

    // 伪造文档 / 序号 / 未登记区间拒绝：整篇行区间 + 全文哈希未落 evidence_records，不放出全文
    expect(() =>
      readBack({
        documentId: "doc-forged",
        sourceSequence: 1,
        startLine: 3,
        endLine: 3,
        rangeHash,
        auth: LOCAL_OWNER_AUTH_CONTEXT,
      }),
    ).toThrow(/仅最新观察可对照原文/);
    expect(() =>
      readBack({
        documentId: docId,
        sourceSequence: 99,
        startLine: 3,
        endLine: 3,
        rangeHash,
        auth: LOCAL_OWNER_AUTH_CONTEXT,
      }),
    ).toThrow(/仅最新观察可对照原文/);
    const fullLines = raw.split("\n");
    const fullHash = hashRangeLines(fullLines, 1, fullLines.length);
    expect(() =>
      readBack({
        documentId: docId,
        sourceSequence: sequence,
        startLine: 1,
        endLine: fullLines.length,
        rangeHash: fullHash,
        auth: LOCAL_OWNER_AUTH_CONTEXT,
      }),
    ).toThrow(/定位未登记为证据片段/);
    expect(() =>
      readBack({
        documentId: docId,
        sourceSequence: sequence,
        startLine: 3,
        endLine: 3,
        rangeHash: "forged-hash",
        auth: LOCAL_OWNER_AUTH_CONTEXT,
      }),
    ).toThrow(/定位未登记为证据片段/);

    // 本机登录用户一致放行，按原始行含换行回读（区间与范围哈希须与已登记片段逐字一致）
    const ok = readBack({
      documentId: docId,
      sourceSequence: sequence,
      startLine: 3,
      endLine: 3,
      rangeHash: hashSourceRange(raw, 3, 3),
      auth: LOCAL_OWNER_AUTH_CONTEXT,
    });
    expect(ok.text).toBe("第一段原句。\n");

    // A→B→A 后旧序号拒绝（仅最新观察可回读）
    writeVaultFile(vault.realDir, "notes/lines.md", "# 标题\n\n第一段原句改。\n\n第二段原句。\n");
    await services.documents.runSyncedScan("watcher");
    writeVaultFile(vault.realDir, "notes/lines.md", raw);
    await services.documents.runSyncedScan("watcher");
    const rows = listObservations(collab, libraryId);
    expect(rows).toHaveLength(3);
    const staleSeq = rows[0]?.source_sequence ?? 0;
    expect(() =>
      readBack({
        documentId: docId,
        sourceSequence: staleSeq,
        startLine: 3,
        endLine: 3,
        rangeHash,
        auth: LOCAL_OWNER_AUTH_CONTEXT,
      }),
    ).toThrow(/仅最新观察可对照原文/);

    // 原文改写：实时全文哈希不一致拒绝（当前最新观察）
    const latestSeq = rows[2]?.source_sequence ?? 0;
    writeVaultFile(vault.realDir, "notes/lines.md", "# 标题\n\n改写后的原句。\n\n第二段原句。\n");
    expect(() =>
      readBack({
        documentId: docId,
        sourceSequence: latestSeq,
        startLine: 3,
        endLine: 3,
        rangeHash,
        auth: LOCAL_OWNER_AUTH_CONTEXT,
      }),
    ).toThrow(/原文已改写/);

    // 排除后（定位已脱敏）拒绝回读，即使 excerpt 清理状态异常也不放出旧文
    const exRes = await app.request(API_PATHS.SETTINGS_IGNORE_PATHS, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ source_root: "default", path_prefix: "notes" }),
    });
    expect(exRes.status).toBe(200);
    await services.documents.runSyncedScan("blacklist_change");
    const excludedRow = listObservations(collab, libraryId)[0];
    expect(excludedRow?.relative_path.startsWith("\u0000excluded/")).toBe(true);
    expect(() =>
      readBack({
        documentId: docId,
        sourceSequence: latestSeq,
        startLine: 3,
        endLine: 3,
        rangeHash,
        auth: LOCAL_OWNER_AUTH_CONTEXT,
      }),
    ).toThrow(/主动排除/);
    vault.cleanup();
  });

  it("首批边界在遍历前落定：首采全失败也记边界，重启新文件不混入初始批", async () => {
    const vault = createTempVault("cheeses-evidence-boundary-");
    writeVaultFile(vault.realDir, "notes/only.md", "# 唯一\n\n首段原句。\n");
    const { services } = createApp({ libraryRealDir: vault.realDir, watcherEnabled: false });
    await services.system.initializeOnBoot();
    await services.documents.runSyncedScan("boot");
    const collab = services.collab as unknown as CollabSqliteEngine;
    const libraryId = actualLibraryId(collab);

    // 还原到「首采尚未成功」的状态：清空观察与边界，改写磁盘使采集核验失败
    collab.db.prepare("DELETE FROM evidence_history_starts WHERE library_id = ?").run(libraryId);
    collab.db.prepare("DELETE FROM evidence_records WHERE library_id = ?").run(libraryId);
    collab.db.prepare("DELETE FROM source_versions WHERE library_id = ?").run(libraryId);
    writeVaultFile(vault.realDir, "notes/only.md", "# 唯一\n\n磁盘已改写。\n");
    expect(() =>
      captureEvidenceForScan({
        collab,
        store: services.store,
        libraryRealDir: vault.realDir,
        libraryId,
      }),
    ).toThrow(/部分失败/);
    // 关键断言：采集失败，但边界已按库一次性质落定
    const boundary = collab.db
      .prepare("SELECT reason, started_at FROM evidence_history_starts WHERE library_id = ?")
      .get(libraryId) as { reason: string; started_at: string } | undefined;
    expect(boundary?.reason).toBe("initial_batch");

    // 重启后：新登记文件（晚于边界）不混入初始批，原文件补采归回初始批
    writeVaultFile(vault.realDir, "notes/only.md", "# 唯一\n\n首段原句。\n");
    writeVaultFile(vault.realDir, "notes/newcomer.md", "# 新客\n\n后来段落。\n");
    await services.documents.runSyncedScan("watcher");
    const rows = listObservations(collab, libraryId);
    expect(rows).toHaveLength(2);
    expect(rows.find((row) => row.relative_path === "notes/only.md")).toMatchObject({
      batch_id: EVIDENCE_INITIAL_BATCH_ID,
      initial_batch: 1,
    });
    expect(rows.find((row) => row.relative_path === "notes/newcomer.md")).toMatchObject({
      initial_batch: 0,
    });
    vault.cleanup();
  });

  it("真实切库 A→B→A：挂起A扫描切B后释放自然拒绝，双回调失败各自脱敏流水、拒绝去重单条、B零误写、A原库独立只读核验", async () => {
    const vaultA = createTempVault("cheeses-evidence-switch-a-");
    const vaultB = createTempVault("cheeses-evidence-switch-b-");
    writeVaultFile(vaultA.realDir, "notes/a.md", "# 甲库\n\n甲库原段。\n");
    writeVaultFile(vaultB.realDir, "notes/b.md", "# 乙库\n\n乙库原段。\n");
    const { app, services, registry } = createApp({
      libraryRealDir: vaultA.realDir,
      watcherEnabled: false,
    });
    await services.system.initializeOnBoot();
    await services.documents.runSyncedScan("boot");

    // 真实注册 B（尚未切换）
    const regRes = await app.request(API_PATHS.LIBRARIES, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ root_path: vaultB.realDir, display_name: "乙库" }),
    });
    expect(regRes.status).toBe(201);
    const { library } = (await regRes.json()) as { library: { id: string } };

    // A 原库独立只读核验（services.collab 是热切换代理，切库后指向当前运行态，
    // 不能用旧代理引用断言 A 原库；collabA/indexA 均直开真实文件，读毕 finally 关闭）
    const collabAPath = path.join(vaultA.realDir, ".cheeses", "collab.sqlite");
    const indexAPath = path.join(vaultA.realDir, ".cheeses", "index.sqlite");
    const readACollab = <T>(sql: string, ...params: (string | number)[]): T => {
      const db = new Database(collabAPath, { readonly: true, fileMustExist: true });
      try {
        return db.prepare(sql).get(...params) as T;
      } finally {
        db.close();
      }
    };
    const readA = <T>(sql: string): T => {
      const db = new Database(indexAPath, { readonly: true, fileMustExist: true });
      try {
        return db.prepare(sql).get() as T;
      } finally {
        db.close();
      }
    };
    const readAAll = <T>(sql: string): T[] => {
      const db = new Database(indexAPath, { readonly: true, fileMustExist: true });
      try {
        return db.prepare(sql).all() as T[];
      } finally {
        db.close();
      }
    };
    const libraryA = (
      readACollab<{ id: string }>("SELECT DISTINCT library_id AS id FROM source_versions") as {
        id: string;
      }
    ).id;
    expect(
      readACollab<{ count: number }>(
        "SELECT COUNT(*) AS count FROM source_versions WHERE library_id = ?",
        libraryA,
      ).count,
    ).toBe(1);
    const allBefore = readA<{ count: number }>("SELECT COUNT(*) AS count FROM sync_logs").count;
    const errorsBefore = readA<{ count: number }>(
      "SELECT COUNT(*) AS count FROM sync_logs WHERE status = 'error'",
    ).count;

    // A 上启动挂起扫描：两个独立回调各自失败（携带路径/正文的原始错误）——
    // alpha 在关闭前失败（走当前 store 同库通道）；beta 挂起，切库释放后失败（延迟通道）
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const entered = new Set<string>();
    services.documents.addAfterScanCallback({
      name: "cb-alpha",
      run: async () => {
        entered.add("cb-alpha");
        throw new Error(`alpha 失败携带路径 ${vaultA.realDir} 与正文`);
      },
    });
    services.documents.addAfterScanCallback({
      name: "cb-beta",
      run: async () => {
        entered.add("cb-beta");
        await gate;
        throw new Error(`beta 失败携带路径 ${vaultA.realDir} 与正文`);
      },
    });
    const pending = services.documents.runSyncedScan("watcher");
    await vi.waitFor(() => expect(entered.has("cb-beta")).toBe(true));

    // 挂起期间真实切到 B（scanLibrary 已退出 runExclusive，排空不阻塞）；旧运行态关闭
    const switchRes = await app.request(API_PATHS.LIBRARY_SWITCH.replace(":id", library.id), {
      method: "POST",
    });
    expect(switchRes.status).toBe(200);
    const collabB = services.collab as unknown as CollabSqliteEngine;
    expect(actualLibraryId(collabB)).toBe(library.id);
    const bErrorsBefore = services.store
      .listRecentSyncLogs(50)
      .filter((l) => l.status === "error").length;

    // 释放：主流程不经人工抛错，自然走到关闭检查抛 EVIDENCE_RUNTIME_CLOSED；
    // 两个独立回调失败各留一条可区分脱敏流水，关闭拒绝去重单条
    release();
    await expect(pending).rejects.toThrow(/运行态已关闭/);
    const aErrors = readAAll<{ summary: string }>(
      "SELECT summary FROM sync_logs WHERE status = 'error' ORDER BY id",
    ).map((row) => row.summary);
    // A 错误流水恰好 +3：两条回调失败（可区分）+ 一条关闭拒绝（去重单条）
    expect(readA<{ count: number }>("SELECT COUNT(*) AS count FROM sync_logs").count).toBe(
      allBefore + 3,
    );
    expect(aErrors.length).toBe(errorsBefore + 3);
    expect(aErrors.filter((s) => s.includes("cb-alpha")).length).toBe(1);
    expect(aErrors.filter((s) => s.includes("cb-beta")).length).toBe(1);
    const rejectSummaries = aErrors.filter((s) => s.includes("EVIDENCE_RUNTIME_CLOSED"));
    expect(rejectSummaries.length).toBe(1);
    for (const summary of aErrors.slice(-3)) {
      expect(summary).not.toContain(vaultA.realDir);
      expect(summary).not.toContain("携带路径");
    }
    // B 库零误写
    const bErrorsAfter = services.store.listRecentSyncLogs(50).filter((l) => l.status === "error");
    expect(bErrorsAfter.length).toBe(bErrorsBefore);
    expect(
      bErrorsAfter.every(
        (l) => !l.summary.includes("cb-alpha") && !l.summary.includes("EVIDENCE_RUNTIME_CLOSED"),
      ),
    ).toBe(true);

    // B 库实扫：观察按 B 绑定 ID 落库；A 原库数据原样保留（独立只读核验，不经代理）
    await services.documents.runSyncedScan("boot");
    const libraryB = actualLibraryId(collabB);
    expect(libraryB).not.toBe(libraryA);
    expect(listObservations(collabB, libraryB)).toHaveLength(1);
    expect(
      readACollab<{ count: number }>(
        "SELECT COUNT(*) AS count FROM source_versions WHERE library_id = ?",
        libraryA,
      ).count,
    ).toBe(1);

    // 切回 A：错误流水落在同一库文件、经当前新 store 可读；观察与序号原样，继续可采集
    const backRes = await app.request(API_PATHS.LIBRARY_SWITCH.replace(":id", libraryA), {
      method: "POST",
    });
    expect(backRes.status).toBe(200);
    await services.documents.runSyncedScan("boot");
    const collabBack = services.collab as unknown as CollabSqliteEngine;
    expect(actualLibraryId(collabBack)).toBe(libraryA);
    expect(listObservations(collabBack, libraryA)).toHaveLength(1);
    const backLogs = services.store.listRecentSyncLogs(50).filter((l) => l.status === "error");
    expect(backLogs.some((l) => l.summary.includes("cb-alpha"))).toBe(true);
    expect(backLogs.some((l) => l.summary.includes("cb-beta"))).toBe(true);
    expect(backLogs.filter((l) => l.summary.includes("EVIDENCE_RUNTIME_CLOSED")).length).toBe(1);
    expect(registry.getState().active_library_id).toBe(libraryA);
    vaultA.cleanup();
    vaultB.cleanup();
  });

  it("W4 源变化失效：新观察与受影响事件失效同事务提交，精确到对级联、独立事件保留", async () => {
    const vault = createTempVault("cheeses-evidence-event-capture-");
    writeVaultFile(vault.realDir, "notes/早班.md", "# 早班\n\n排练厅打印两张票，早班怀疑卡纸。\n");
    writeVaultFile(vault.realDir, "notes/复查.md", "# 复查\n\n复查补充行。\n");
    writeVaultFile(vault.realDir, "notes/晚班.md", "# 晚班\n\n晚班独立判断行。\n");

    const { services } = createApp({ libraryRealDir: vault.realDir, watcherEnabled: false });
    await services.system.initializeOnBoot();
    await services.documents.runSyncedScan("boot");

    const collab = services.collab as unknown as CollabSqliteEngine;
    const libraryId = actualLibraryId(collab);
    const latestRecord = (
      relativePath: string,
    ): { evidence_id: string; source_sequence: number; document_id: string } => {
      const row = collab.db
        .prepare(
          `SELECT r.evidence_id, r.source_sequence, r.document_id FROM evidence_records r
           JOIN source_versions v ON v.library_id = r.library_id AND v.document_id = r.document_id
            AND v.source_sequence = r.source_sequence AND v.content_hash = r.content_hash
           WHERE r.library_id = ? AND v.relative_path = ?
           ORDER BY r.source_sequence DESC LIMIT 1`,
        )
        .get(libraryId, relativePath) as {
        evidence_id: string;
        source_sequence: number;
        document_id: string;
      };
      expect(row).toBeTruthy();
      return row;
    };
    const morning = latestRecord("notes/早班.md");
    const review = latestRecord("notes/复查.md");
    const evening = latestRecord("notes/晚班.md");

    // 预置候选组（早班+复查+晚班三成员）与事件：c→a（引用早班）、b→c（独立）、observed c
    collab.db
      .prepare(
        `INSERT INTO evidence_groups (
           group_id, library_id, topic, target_ref, rationale, status, status_reason,
           analysis_status, analysis_reason, model_id, prompt_ver, input_set_hash, output_ver,
           created_at, updated_at
         ) VALUES ('eg-w4', ?, '主题', ?, '', 'needs_review', '', 'analyzed', '', 'fp-1', 'pv-1', 'set-w4', 'out-w4', ?, ?)`,
      )
      .run(libraryId, morning.evidence_id, "2026-12-22T00:00:00.000Z", "2026-12-22T00:00:00.000Z");
    for (const member of [morning, review, evening]) {
      collab.db
        .prepare(
          "INSERT INTO evidence_group_members (group_id, library_id, evidence_id) VALUES ('eg-w4', ?, ?)",
        )
        .run(libraryId, member.evidence_id);
    }
    const insertEvent = collab.db.prepare(
      `INSERT INTO evidence_events (
         event_id, library_id, group_id, event_type, status, status_reason,
         source_evidence_id, source_sequence, target_evidence_id, target_sequence, created_at
       ) VALUES (?, ?, 'eg-w4', ?, ?, ?, ?, ?, ?, ?, ?)`,
    );
    const eventCA = "ee-w4-ca";
    insertEvent.run(
      eventCA,
      libraryId,
      "corrected",
      "needs_review",
      "EVIDENCE_EVENT_ORDER_MISSING",
      evening.evidence_id,
      evening.source_sequence,
      morning.evidence_id,
      morning.source_sequence,
      "2026-12-22T00:00:00.000Z",
    );
    const eventBC = "ee-w4-bc";
    insertEvent.run(
      eventBC,
      libraryId,
      "corrected",
      "needs_review",
      "EVIDENCE_EVENT_ORDER_MISSING",
      review.evidence_id,
      review.source_sequence,
      evening.evidence_id,
      evening.source_sequence,
      "2026-12-22T00:00:00.000Z",
    );
    const eventObservedC = "ee-w4-oc";
    insertEvent.run(
      eventObservedC,
      libraryId,
      "observed",
      "structurally_valid",
      "EVIDENCE_EVENT_BASELINE_OBSERVED",
      evening.evidence_id,
      evening.source_sequence,
      null,
      null,
      "2026-12-22T00:00:00.000Z",
    );

    // 早班原文改写 → 重扫记新观察；失效与观察同事务完成
    writeVaultFile(
      vault.realDir,
      "notes/早班.md",
      "# 早班\n\n排练厅打印两张票，早班怀疑卡纸。\n\n追加的新观察行。\n",
    );
    await services.documents.runSyncedScan("watcher");
    expect(listObservations(collab, libraryId)).toHaveLength(4); // 三文档初扫 + 早班新观察

    const statuses = collab.db
      .prepare(
        "SELECT event_id, status, status_reason FROM evidence_events WHERE group_id = 'eg-w4'",
      )
      .all() as Array<{ event_id: string; status: string; status_reason: string }>;
    const byId = new Map(statuses.map((row) => [row.event_id, row]));
    // 引用早班记录的事件转 stale 并留机器原因（documentId 为库内真实文档 ID）
    expect(byId.get(eventCA)).toMatchObject({
      status: "stale",
      status_reason: `EVIDENCE_EVENT_SOURCE_CHANGED:new_observation:${morning.document_id}`,
    });
    // 独立事件（复查→晚班）保留原状态（未被连坐）
    expect(byId.get(eventBC)).toMatchObject({ status: "needs_review" });
    expect(byId.get(eventObservedC)).toMatchObject({ status: "structurally_valid" });
    // 存活成员复查、晚班 = 2 → 组不降级
    const group = collab.db
      .prepare("SELECT status, topic FROM evidence_groups WHERE group_id = 'eg-w4'")
      .get() as { status: string; topic: string };
    expect(group).toEqual({ status: "needs_review", topic: "主题" });

    // 幂等：同哈希重扫零新增，事件状态不重写
    await services.documents.runSyncedScan("watcher");
    expect(listObservations(collab, libraryId)).toHaveLength(4);
    vault.cleanup();
  });
});
