import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import {
  API_PATHS,
  AcknowledgeDocumentResponseSchema,
  ConceptDetailResponseSchema,
  ConceptWriteResponseSchema,
  ListConceptsResponseSchema,
  RebuildIndexResponseSchema,
  ScanLibraryResponseSchema,
  apiPathHelpers,
} from "../../../packages/shared/src/index.js";
import { ApiClient, type CaseRunner } from "../api-e2e-context.js";
import {
  type IsolatedServerHandle,
  type IsolatedVault,
  addIgnorePathViaApi,
  createIsolatedVault,
  getDocumentsTreeViaApi,
  getSettingsViaApi,
  getSystemStatusViaApi,
  patchWatcherViaApi,
  removeIgnorePathViaApi,
  startIsolatedServer,
  stripScanStamps,
  writeTextFile,
} from "../fixtures.js";

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

/** 轮询直到谓词成立或超时（M5 ≤2s 实时同步窗口的统一量尺）。 */
async function waitForCondition(
  description: string,
  deadlineMs: number,
  probe: () => Promise<boolean>,
): Promise<void> {
  const start = Date.now();
  for (;;) {
    if (await probe()) {
      return;
    }
    if (Date.now() - start > deadlineMs) {
      throw new Error(`等待超时（${deadlineMs}ms 内未满足）: ${description}`);
    }
    await sleep(100);
  }
}

/** 在 deadline 内持续断言谓词从不成立（「绝不同步/绝不入池」类负向断言）。 */
async function assertNeverHappens(
  description: string,
  windowMs: number,
  probe: () => Promise<boolean>,
): Promise<void> {
  const start = Date.now();
  while (Date.now() - start < windowMs) {
    assert.ok(!(await probe()), `负向断言失败（不应发生却发生了）: ${description}`);
    await sleep(150);
  }
  assert.ok(!(await probe()), `负向断言失败（窗口结束时出现）: ${description}`);
}

function normalizePrefix(raw: string): string {
  return raw.replace(/\/+$/, "");
}

interface M5StoryContext {
  readonly api: ApiClient;
  readonly vault: IsolatedVault;
  readonly server: IsolatedServerHandle;
}

async function withStoryVault(
  runCase: CaseRunner,
  cases: (ctx: M5StoryContext) => Promise<void>,
): Promise<void> {
  const vault = createIsolatedVault();
  let server: IsolatedServerHandle | undefined;
  try {
    server = await startIsolatedServer({ vaultDir: vault.dir });
    await cases({ api: new ApiClient(server.baseUrl, vault), vault, server });
  } finally {
    await server?.stop();
    vault.cleanup();
  }
}

/**
 * M5（GitHub #8 / 剧本 8 #20）API 面：boot 同步、实时监听 ≤2s、自写抑制防风暴（EC-11）、
 * 目录黑名单三维正交（AC-R1-05）、tree 矩阵、watcher 开关持久化、手动校准与重建兜底
 * （AC-R6-01）与 acknowledge 回归。全部请求经 ApiClient / fixtures 辅助自带
 * assertNoPathLeakage 红线与 Zod 契约 parse。
 */
export async function runM5SyncBlacklistSuite(runCase: CaseRunner): Promise<void> {
  // ------------------------------------------------------------------
  // 金库 A：boot → 实时监听 → 防风暴 → 黑名单三维正交 → tree 矩阵 → acknowledge 回归
  // ------------------------------------------------------------------
  await withStoryVault(runCase, async ({ api, vault, server }) => {
    const tree = (query: Parameters<typeof getDocumentsTreeViaApi>[2] = {}) =>
      getDocumentsTreeViaApi(server.baseUrl, vault, query);

    await runCase(
      "M5 段 12①: boot 同步 —— 新隔离金库起服即出现 trigger:boot ok 流水、last_synced_at 非空、watcher_enabled=true (AC-R1-04)",
      async () => {
        const status = await getSystemStatusViaApi(server.baseUrl, vault);
        const bootEvent = status.recent_sync_events.find((event) => event.trigger === "boot");
        assert.ok(bootEvent, "启动同步后 sync_logs 必须出现 trigger:boot 条目");
        assert.equal(bootEvent.status, "ok", "boot 同步流水必须为 ok");
        assert.ok(status.last_synced_at, "boot 同步后 last_synced_at 必须非空");
        assert.equal(status.watcher_enabled, true, "默认监听偏好必须为开启");
        assert.equal(status.git_available, false, "0.2 阶段 git_available 恒为 false");
        assert.equal(status.load_error, null);
      },
    );

    let liveDocId = "";
    let pendingBeforeLive = 0;
    await runCase(
      "M5 段 12②: 实时监听 ≤2s —— 新增 [[双链]] 笔记入池并产 pending、改文 drifted、同内容改名保 UUID、删除清退且概念保留 (AC-R1-04 / EC-02)",
      async () => {
        pendingBeforeLive = (await getSystemStatusViaApi(server.baseUrl, vault)).counts
          .pending_concepts;

        // 1. 写入含 [[双链]] 新笔记 → ≤2s 入池且 pending +1
        const t0 = Date.now();
        writeTextFile(
          vault.dir,
          "notes/m5-live.md",
          ["# 实时监听笔记", "", "自动同步落点 [[实时监听新词]] 用于 pending 计数。", ""].join(
            "\n",
          ),
        );
        await waitForCondition("新笔记 ≤2s 入池", 2_000, async () => {
          const snapshot = await tree();
          return snapshot.items.some((d) => d.relative_path === "notes/m5-live.md");
        });
        const liveItem = (await tree()).items.find((d) => d.relative_path === "notes/m5-live.md");
        assert.ok(liveItem, "实时监听入池的文档必须存在于汇总表");
        assert.equal(liveItem.status, "synced");
        assert.ok(Date.now() - t0 <= 2_000, `入池耗时 ${Date.now() - t0}ms 必须满足 ≤2s 契约窗口`);
        liveDocId = liveItem.id;
        const statusAfterAdd = await getSystemStatusViaApi(server.baseUrl, vault);
        assert.equal(
          statusAfterAdd.counts.pending_concepts,
          pendingBeforeLive + 1,
          "新 [[双链]] 必须使 pending 概念数 +1",
        );
        assert.ok(liveItem.pending_count >= 1, "文档条目必须携带新增 pending 计数");

        // 2. 改文 → ≤2s drifted
        const t1 = Date.now();
        fs.appendFileSync(
          path.join(vault.dir, "notes/m5-live.md"),
          "\n改文触发漂移：追加一行观测记录。\n",
          "utf8",
        );
        await waitForCondition("改文 ≤2s drifted", 2_000, async () => {
          const snapshot = await tree();
          const item = snapshot.items.find((d) => d.id === liveDocId);
          return item?.status === "drifted";
        });
        assert.ok(Date.now() - t1 <= 2_000, `漂移耗时 ${Date.now() - t1}ms 必须满足 ≤2s 契约窗口`);

        // 3. 同内容改名 → UUID 不变、路径更新（EC-02 同哈希追踪）
        fs.renameSync(
          path.join(vault.dir, "notes/m5-live.md"),
          path.join(vault.dir, "notes/m5-live-renamed.md"),
        );
        await waitForCondition("改名 ≤2s 后新路径出现", 2_000, async () => {
          const snapshot = await tree();
          return snapshot.items.some((d) => d.relative_path === "notes/m5-live-renamed.md");
        });
        const afterRename = (await tree()).items.find(
          (d) => d.relative_path === "notes/m5-live-renamed.md",
        );
        assert.ok(afterRename, "改名后的文档必须出现在汇总表");
        assert.equal(afterRename.id, liveDocId, "同哈希改名必须保留原文档 UUID（绝不重置身份）");
        assert.equal(
          afterRename.status,
          "drifted",
          "改名不得吞掉改名前的漂移状态（拉黑/移动绝不丢漂移）",
        );
        assert.ok(
          !(await tree()).items.some((d) => d.relative_path === "notes/m5-live.md"),
          "旧路径必须从池中消失",
        );

        // 4. 确认 pending 概念后删除文件 → 文档自动清退且概念保留（EC-02 / AC-R4-03 保概念半边）
        const pendingList = await api.expectSuccess(
          "GET",
          `${API_PATHS.CONCEPTS}?status=pending`,
          ListConceptsResponseSchema,
        );
        const liveCard = pendingList.items.find((c) => c.name === "实时监听新词");
        assert.ok(liveCard?.pending_key, "实时监听新词必须以待确认概念存在");
        const confirmed = await api.expectSuccess(
          "POST",
          API_PATHS.CONCEPTS_CONFIRM,
          ConceptWriteResponseSchema,
          {
            pending_key: liveCard.pending_key,
            name: "实时监听新词",
            summary: "由实时监听笔记发现并确认落盘的概念。",
            key_points: ["删除来源文档后概念本体保留"],
          },
        );
        const t2 = Date.now();
        fs.unlinkSync(path.join(vault.dir, "notes/m5-live-renamed.md"));
        await waitForCondition("删除后 ≤2s 自动清退", 2_000, async () => {
          const snapshot = await tree();
          return !snapshot.items.some((d) => d.id === liveDocId);
        });
        assert.ok(Date.now() - t2 <= 2_000, `清退耗时 ${Date.now() - t2}ms 必须满足 ≤2s 契约窗口`);
        const survivedConcept = await api.expectSuccess(
          "GET",
          apiPathHelpers.conceptById(confirmed.concept.id),
          ConceptDetailResponseSchema,
        );
        assert.equal(
          survivedConcept.concept.certification,
          "certified",
          "删文清退后概念本体必须保留",
        );
        assert.equal(
          survivedConcept.all_sources_removed,
          true,
          "唯一来源文档删除后概念必须标记 all_sources_removed",
        );
        assert.equal(survivedConcept.evidence[0]?.source_exists, false);
      },
    );

    await runCase(
      "M5 段 12③: 自写抑制防风暴 —— 自动同步完成后静置 2s 无新增流水、sources.yaml 字节不变 (EC-11 / AC-R1-04)",
      async () => {
        // 先制造一次已收敛的自动同步
        writeTextFile(
          vault.dir,
          "notes/storm-probe.md",
          ["# 风暴探针", "", "静置窗口前写入并等待自动同步收敛。", ""].join("\n"),
        );
        await waitForCondition("风暴探针 ≤2s 入池", 2_000, async () => {
          const snapshot = await tree();
          return snapshot.items.some((d) => d.relative_path === "notes/storm-probe.md");
        });

        const quietStart = await getSystemStatusViaApi(server.baseUrl, vault);
        const newestEventId = quietStart.recent_sync_events[0]?.id ?? -1;
        const sourcesPath = path.join(vault.dir, "ontology/sources.yaml");
        const sourcesBytesBefore = fs.readFileSync(sourcesPath);

        await sleep(2_000);

        const quietEnd = await getSystemStatusViaApi(server.baseUrl, vault);
        const newestAfterQuiet = quietEnd.recent_sync_events[0]?.id ?? -1;
        assert.equal(
          newestAfterQuiet,
          newestEventId,
          "静置 2s 内 recent_sync_events 严禁新增（自写风暴死循环红线）",
        );
        assert.equal(
          Buffer.compare(fs.readFileSync(sourcesPath), sourcesBytesBefore),
          0,
          "静置 2s 内 ontology/sources.yaml 必须逐字节冻结",
        );
        assert.equal(
          quietEnd.counts.pending_concepts,
          quietStart.counts.pending_concepts,
          "静置窗口内 pending 概念数严禁漂移",
        );
      },
    );

    await runCase(
      "M5 段 12④: 黑名单三维正交 —— 拉黑前已入池文档冻结保留、拉黑后含 [[新词]] 笔记不入池不产 pending 不删概念、settings 含条目、sync_logs 记 blacklist_change、sources.yaml 冻结 (AC-R1-05 / EC-05)",
      async () => {
        // 先放一篇已入池的归档文档（拉黑后成为「冻结保留」投影样本），再拉黑目录
        writeTextFile(
          vault.dir,
          "archive/frozen-note.md",
          ["# 归档冻结笔记", "", "拉黑前已入池，拉黑后条目冻结保留 [[归档冻结词]]。", ""].join(
            "\n",
          ),
        );
        await waitForCondition("归档冻结样本 ≤2s 入池", 2_000, async () => {
          const snapshot = await tree();
          return snapshot.items.some((d) => d.relative_path === "archive/frozen-note.md");
        });

        const statusBefore = await getSystemStatusViaApi(server.baseUrl, vault);
        const sourcesPath = path.join(vault.dir, "ontology/sources.yaml");
        const sourcesBytesBefore = fs.readFileSync(sourcesPath);

        await addIgnorePathViaApi(server.baseUrl, vault, { path_prefix: "archive/" });

        // settings 总览必须包含该条目（规范化存储，尾部斜杠剥离）
        const settings = await getSettingsViaApi(server.baseUrl, vault);
        assert.ok(
          settings.ignore_paths.some(
            (entry) =>
              (entry.source_root ?? "default") === "default" &&
              normalizePrefix(entry.path_prefix) === "archive",
          ),
          `GET /api/settings 必须包含 archive 黑名单条目，实际: ${JSON.stringify(settings.ignore_paths)}`,
        );
        // 黑名单写入 ontology.yaml 不递增 ontology_version
        const settingsAgain = await getSettingsViaApi(server.baseUrl, vault);
        assert.equal(settingsAgain.ontology_version, settings.ontology_version);

        // 拉黑落盘后写入含 [[黑名单新词]] 的笔记 → 监听轮次照常运行但目录被整枝剪除
        writeTextFile(
          vault.dir,
          "archive/blacklisted-note.md",
          ["# 归档黑名单笔记", "", "这里提到 [[黑名单新词]] 但目录已被拉黑。", ""].join("\n"),
        );
        await assertNeverHappens("拉黑目录文档 2s 内绝不入池", 2_000, async () => {
          const snapshot = await tree();
          return snapshot.items.some((d) => d.relative_path === "archive/blacklisted-note.md");
        });
        const statusAfter = await getSystemStatusViaApi(server.baseUrl, vault);
        assert.equal(
          statusAfter.counts.docs,
          statusBefore.counts.docs - 1,
          "拉黑后总文档计数必须恰好减去冻结的 archive/frozen-note.md（拉黑期不参与计数口径）",
        );
        // 拉黑期 pending 口径：本故事金库中唯一 pending（[[归档冻结词]]）唯一来源是刚被
        // 拉黑的 frozen-note.md，冻结期被抑制（不产 pending）；故总量必须恰好 -1 且不得
        // 因 blacklisted-note.md 的 [[黑名单新词]] 产生任何新 pending。
        assert.equal(
          statusAfter.counts.pending_concepts,
          statusBefore.counts.pending_concepts - 1,
          "冻结文档独有来源的 pending 必须在拉黑期被抑制，且严禁产生任何新 pending",
        );
        assert.equal(
          statusAfter.counts.concepts,
          statusBefore.counts.concepts,
          "拉黑绝不删除既有概念",
        );
        // sources.yaml 语义冻结（M5：每次同步整批刷新 last_scanned_at 扫描戳，契约 06 §三）：
        // 除扫描戳外逐字节冻结 + 条目计数不变 + 拉黑目录文档严禁混入条目。
        const sourcesAfter = fs.readFileSync(sourcesPath);
        assert.equal(
          stripScanStamps(sourcesAfter.toString("utf8")),
          stripScanStamps(sourcesBytesBefore.toString("utf8")),
          "拉黑冻结期 ontology/sources.yaml 除 last_scanned_at 扫描戳外必须逐字节冻结",
        );
        assert.equal(
          sourcesAfter.toString("utf8").split("acknowledged_hash:").length - 1,
          sourcesBytesBefore.toString("utf8").split("acknowledged_hash:").length - 1,
          "拉黑冻结期 sources.yaml 文档条目数量必须不变",
        );
        assert.ok(
          !sourcesAfter.toString("utf8").includes("archive/blacklisted-note"),
          "拉黑目录文档严禁在冻结期被写入 sources.yaml",
        );
        const statusEvents = await getSystemStatusViaApi(server.baseUrl, vault);
        assert.ok(
          statusEvents.recent_sync_events.some(
            (event) => event.trigger === "blacklist_change" && event.status === "ok",
          ),
          "sync_logs 必须记录 blacklist_change 流水",
        );
      },
    );

    await runCase(
      "M5 段 12⑤: VAL-06 黑名单校验 —— .. 穿越 / 系统硬排除目录 / 重复条目一律 422",
      async () => {
        const traversal = await api.expectError("POST", API_PATHS.SETTINGS_IGNORE_PATHS, 422, {
          path_prefix: "../evil",
        });
        assert.equal(traversal.error.code, "VALIDATION_ERROR");
        await api.expectError(
          "POST",
          API_PATHS.SETTINGS_IGNORE_PATHS,
          422,
          { path_prefix: "ontology/" },
          "VALIDATION_ERROR",
        );
        await api.expectError(
          "POST",
          API_PATHS.SETTINGS_IGNORE_PATHS,
          422,
          { path_prefix: "archive" },
          "VALIDATION_ERROR",
        );
        // 重复条目查重 422，且黑名单集合不被破坏
        const settings = await getSettingsViaApi(server.baseUrl, vault);
        assert.equal(
          settings.ignore_paths.filter((entry) => entry.path_prefix === "archive").length,
          1,
          "重复添加后黑名单集合必须保持去重",
        );
      },
    );

    await runCase(
      "M5 段 12⑥: 拉黑期漂移不吞 —— 先 drifted 再拉黑所在目录再移出，restored_docs_count>0 且该文档仍为 drifted (AC-R1-05)",
      async () => {
        writeTextFile(
          vault.dir,
          "notes/freeze-drift.md",
          ["# 冻结漂移样本", "", "拉黑前的原始基线内容。", ""].join("\n"),
        );
        await waitForCondition("冻结样本 ≤2s 入池", 2_000, async () => {
          const snapshot = await tree();
          return snapshot.items.some((d) => d.relative_path === "notes/freeze-drift.md");
        });
        fs.appendFileSync(
          path.join(vault.dir, "notes/freeze-drift.md"),
          "\n拉黑前改文：制造漂移状态。\n",
          "utf8",
        );
        await waitForCondition("冻结样本 ≤2s drifted", 2_000, async () => {
          const snapshot = await tree({ drifted_only: true });
          return snapshot.items.some((d) => d.relative_path === "notes/freeze-drift.md");
        });

        await addIgnorePathViaApi(server.baseUrl, vault, { path_prefix: "notes/" });
        const frozenTree = await tree();
        assert.ok(
          !frozenTree.items.some((d) => d.relative_path === "notes/freeze-drift.md"),
          "拉黑后 notes/ 文档必须从默认视图消失（黑名单位置正交）",
        );
        assert.equal(frozenTree.total, 0, "全目录拉黑后 total 必须为 0（拉黑期不参与计数）");

        const removed = await removeIgnorePathViaApi(server.baseUrl, vault, {
          path_prefix: "notes",
        });
        assert.ok(
          (removed.restored_docs_count ?? 0) > 0,
          `移出黑名单必须返回 restored_docs_count>0，实际: ${JSON.stringify(removed)}`,
        );
        const restoredTree = await tree({ drifted_only: true });
        const restoredItem = restoredTree.items.find(
          (d) => d.relative_path === "notes/freeze-drift.md",
        );
        assert.ok(restoredItem, "移出黑名单后文档必须重新纳管");
        assert.equal(
          restoredItem.status,
          "drifted",
          "移出黑名单按磁盘哈希恢复：拉黑期前的漂移必须保留（绝不吞漂移）",
        );
        assert.equal(restoredTree.drifted_count, 1);
      },
    );

    await runCase(
      "M5 段 12⑦: tree 矩阵 —— include_blacklisted 黑名单标记、dir_path/q/drifted_only 过滤、total/drifted_count 不含黑名单 (AC-R5-06 / AC-R1-05)",
      async () => {
        // 补一篇嵌套目录文档，验证 dir_path 仅匹配直接下层
        writeTextFile(
          vault.dir,
          "notes/nested/inner.md",
          ["# 嵌套文档", "", "dir_path 直接下层匹配的对照样本。", ""].join("\n"),
        );
        await waitForCondition("嵌套文档 ≤2s 入池", 2_000, async () => {
          const snapshot = await tree();
          return snapshot.items.some((d) => d.relative_path === "notes/nested/inner.md");
        });

        // 默认视图：archive/ 子树整枝消失，total 不含黑名单文档
        const defaultTree = await tree();
        const defaultPaths = defaultTree.items.map((d) => d.relative_path).sort();
        assert.deepEqual(
          defaultPaths,
          ["notes/freeze-drift.md", "notes/nested/inner.md", "notes/storm-probe.md"],
          "默认视图必须精确等于未拉黑文档集合",
        );
        assert.ok(
          !defaultPaths.some((p) => p.startsWith("archive/")),
          "默认视图严禁包含黑名单目录文档",
        );
        assert.equal(defaultTree.total, 3);

        // include_blacklisted=true：拉黑前已入池的冻结文档纳入并带黑名单标记；
        // 拉黑期间新写的 blacklisted-note.md 从未入池，任何视图都不得出现。
        const inclusiveTree = await tree({ include_blacklisted: true });
        const archiveItem = inclusiveTree.items.find(
          (d) => d.relative_path === "archive/frozen-note.md",
        );
        assert.ok(archiveItem, "include_blacklisted=true 必须纳入拉黑前已入池的冻结文档");
        assert.equal(archiveItem.excluded_by_blacklist, true);
        assert.equal(archiveItem.mount_status, "mounted");
        assert.equal(archiveItem.source_root, "default");
        assert.ok(
          !inclusiveTree.items.some((d) => d.relative_path === "archive/blacklisted-note.md"),
          "拉黑期间新写的文档从未入池，include 视图也不得出现",
        );
        const archiveDirNode = inclusiveTree.tree.find((node) => node.path === "archive");
        assert.ok(archiveDirNode, "三层树必须出现 archive 目录节点");
        assert.equal(archiveDirNode.blacklisted, true, "黑名单目录节点必须带 blacklisted 标记");
        const archiveFileNode = inclusiveTree.tree
          .find((node) => node.path === "archive")
          ?.children?.find((node) => node.kind === "file");
        assert.ok(archiveFileNode, "冻结文档的文件节点必须存在于 include 视图");
        assert.equal(archiveFileNode.blacklisted, true, "黑名单文件节点必须带 blacklisted 标记");
        assert.equal(
          inclusiveTree.total,
          3,
          "total/drifted_count 口径恒排除黑名单文档（AC-R1-05）",
        );

        // dir_path 仅匹配直接下层文档
        const notesDirect = await tree({ dir_path: "notes" });
        assert.deepEqual(
          notesDirect.items.map((d) => d.relative_path).sort(),
          ["notes/freeze-drift.md", "notes/storm-probe.md"],
          "dir_path=notes 严禁吞入 notes/nested 下层文档",
        );
        const nestedOnly = await tree({ dir_path: "notes/nested" });
        assert.deepEqual(
          nestedOnly.items.map((d) => d.relative_path),
          ["notes/nested/inner.md"],
        );

        // q 子串过滤（title + relative_path）
        const qTree = await tree({ q: "storm" });
        assert.deepEqual(
          qTree.items.map((d) => d.relative_path),
          ["notes/storm-probe.md"],
        );

        // drifted_only 过滤
        const driftedOnly = await tree({ drifted_only: true });
        assert.deepEqual(
          driftedOnly.items.map((d) => d.relative_path),
          ["notes/freeze-drift.md"],
          "drifted_only 必须只返回 drifted 文档",
        );
        assert.equal(driftedOnly.drifted_count, 1);
      },
    );

    await runCase(
      "M5 段 12⑧: acknowledge 回归 —— drifted → acknowledge → synced 且哈希基线对齐",
      async () => {
        const ack = await api.expectSuccess(
          "POST",
          apiPathHelpers.documentAcknowledge((await tree({ drifted_only: true })).items[0]!.id),
          AcknowledgeDocumentResponseSchema,
        );
        assert.equal(ack.document.status, "synced");
        assert.equal(ack.document.content_hash, ack.document.acknowledged_hash);
        const afterAck = await tree();
        assert.equal(afterAck.drifted_count, 0, "核对基线后 drifted_count 必须归零");
      },
    );
  });

  // ------------------------------------------------------------------
  // 金库 B：watcher 开关持久化（.cheeses/local-mounts.yaml + 重启语义）
  // ------------------------------------------------------------------
  await withStoryVault(runCase, async ({ vault, server }) => {
    await runCase(
      "M5 段 12⑨: watcher 开关持久化 —— PATCH false 写 local-mounts.yaml、重启仍关、关闭期写文件不同步、重新开启追平 (AC-R1-04)",
      async () => {
        const patched = await patchWatcherViaApi(server.baseUrl, vault, false);
        assert.equal(patched.watcher_enabled, false);
        const statusOff = await getSystemStatusViaApi(server.baseUrl, vault);
        assert.equal(statusOff.watcher_enabled, false);
        const mountsPath = path.join(vault.dir, ".cheeses/local-mounts.yaml");
        assert.ok(fs.existsSync(mountsPath), "PATCH watcher 必须持久化 .cheeses/local-mounts.yaml");
        assert.match(
          fs.readFileSync(mountsPath, "utf8"),
          /enabled:\s*false/,
          "local-mounts.yaml 必须记录 enabled: false",
        );

        // 重启后偏好必须仍然生效为关
        await server.stop();
        const restarted = await startIsolatedServer({ vaultDir: vault.dir });
        try {
          const statusRestarted = await getSystemStatusViaApi(restarted.baseUrl, vault);
          assert.equal(
            statusRestarted.watcher_enabled,
            false,
            "重启服务后 watcher 偏好必须从 local-mounts.yaml 恢复为关",
          );
          const settingsRestarted = await getSettingsViaApi(restarted.baseUrl, vault);
          assert.equal(settingsRestarted.watcher_enabled, false);

          // 关闭期写文件 → 2s 内绝不同步、无 watcher 流水
          const newestEventId = statusRestarted.recent_sync_events[0]?.id ?? -1;
          writeTextFile(
            vault.dir,
            "notes/off-window.md",
            ["# 关闭期笔记", "", "监听关闭期间写入 [[离窗新词]]。", ""].join("\n"),
          );
          await assertNeverHappens("监听关闭期写文件 2s 内绝不同步", 2_000, async () => {
            const snapshot = await getDocumentsTreeViaApi(restarted.baseUrl, vault);
            return snapshot.items.some((d) => d.relative_path === "notes/off-window.md");
          });
          const statusQuiet = await getSystemStatusViaApi(restarted.baseUrl, vault);
          assert.equal(
            statusQuiet.recent_sync_events[0]?.id ?? -1,
            newestEventId,
            "监听关闭期严禁产生新的自动同步流水",
          );

          // 重新开启 → 追平同步（chokidar 首轮扫描补齐关闭期变更）
          const reenabled = await patchWatcherViaApi(restarted.baseUrl, vault, true);
          assert.equal(reenabled.watcher_enabled, true);
          const t0 = Date.now();
          await waitForCondition("重新开启后追平同步（关闭期文档入池）", 4_000, async () => {
            const snapshot = await getDocumentsTreeViaApi(restarted.baseUrl, vault);
            return snapshot.items.some((d) => d.relative_path === "notes/off-window.md");
          });
          assert.ok(Date.now() - t0 <= 4_000, `追平耗时 ${Date.now() - t0}ms 必须在追平窗口内完成`);
        } finally {
          await restarted.stop();
        }
      },
    );
  });

  // ------------------------------------------------------------------
  // 金库 C：手动校准与重建兜底（AC-R6-01）
  // ------------------------------------------------------------------
  await withStoryVault(runCase, async ({ api, vault, server }) => {
    await runCase(
      "M5 段 12⑩: 手动校准 —— POST /api/library/scan 返回契约形状且 sync_logs 记 manual_calibrate ok",
      async () => {
        writeTextFile(
          vault.dir,
          "notes/calibrate-me.md",
          ["# 校准样本", "", "手动校准前写入并由监听收敛。", ""].join("\n"),
        );
        await waitForCondition("校准样本 ≤2s 入池", 2_000, async () => {
          const snapshot = await getDocumentsTreeViaApi(server.baseUrl, vault);
          return snapshot.items.some((d) => d.relative_path === "notes/calibrate-me.md");
        });
        const statusBefore = await getSystemStatusViaApi(server.baseUrl, vault);

        const scan = await api.expectSuccess(
          "POST",
          API_PATHS.LIBRARY_SCAN,
          ScanLibraryResponseSchema,
        );
        assert.equal(scan.scanned_docs, 1);
        assert.equal(scan.drifted_count, 0);
        assert.deepEqual(scan.auto_removed_docs, []);
        assert.deepEqual(scan.auto_removed_concepts, []);
        const statusAfter = await getSystemStatusViaApi(server.baseUrl, vault);
        const newest = statusAfter.recent_sync_events[0];
        assert.ok(newest, "校准后必须有同步流水");
        assert.equal(newest.trigger, "manual_calibrate", "手动校准必须记 manual_calibrate 流水");
        assert.equal(newest.status, "ok");
        assert.ok(
          newest.id > (statusBefore.recent_sync_events[0]?.id ?? -1),
          "校准必须产生新流水条目",
        );
        assert.ok(statusAfter.last_synced_at, "校准后 last_synced_at 必须刷新");
      },
    );

    await runCase(
      "M5 段 12⑪: 重建兜底 —— POST /api/library/rebuild-index 计数零丢失且 sync_logs 新增含「重建」的维护流水 (AC-R6-01)",
      async () => {
        const statusBefore = await getSystemStatusViaApi(server.baseUrl, vault);
        const rebuild = await api.expectSuccess(
          "POST",
          API_PATHS.LIBRARY_REBUILD_INDEX,
          RebuildIndexResponseSchema,
        );
        assert.equal(rebuild.documents_count, 1, "重建必须零丢失保留 1 篇文档");
        assert.equal(rebuild.concepts_count, 0);
        assert.equal(rebuild.relations_count, 0);
        assert.deepEqual(rebuild.auto_removed_concepts, []);
        assert.deepEqual(rebuild.auto_cleaned_relations, []);

        const statusAfter = await getSystemStatusViaApi(server.baseUrl, vault);
        assert.equal(statusAfter.counts.docs, rebuild.documents_count);
        assert.equal(statusAfter.counts.drifted_docs, 0, "重建后必须保持零漂移（原文哈希未变）");
        const newest = statusAfter.recent_sync_events[0];
        assert.ok(newest, "重建后 sync_logs 必须新增维护流水条目");
        assert.ok(
          newest.id > (statusBefore.recent_sync_events[0]?.id ?? -1),
          "重建必须产生新流水条目",
        );
        assert.ok(
          newest.summary.includes("重建"),
          `维护流水 summary 必须含「重建」字样，实际: ${newest.summary}`,
        );
        assert.equal(newest.status, "ok");
      },
    );
  });
}
