import fs from "node:fs";
import path from "node:path";
import {
  API_PATHS,
  ApiErrorEnvelopeSchema,
  ConceptWriteResponseSchema,
  DocumentDetailResponseSchema,
  DocumentsTreeResponseSchema,
  GetSettingsResponseSchema,
  IgnorePathsResponseSchema,
  ListConceptsResponseSchema,
  ScanLibraryResponseSchema,
  SearchResponseSchema,
  SystemStatusResponseSchema,
  apiPathHelpers,
} from "@cheeses/shared";
import { describe, expect, it } from "vitest";
import { createTempVault } from "../../../../vitest.setup.js";
import { createApp } from "../../src/app.js";
import { loadSourcesFile } from "../../src/core/loader-truth.js";

function writeVaultFile(vaultDir: string, relPath: string, content: string): void {
  const abs = path.join(vaultDir, relPath);
  fs.mkdirSync(path.dirname(abs), { recursive: true });
  fs.writeFileSync(abs, content, "utf8");
}

async function jsonRequest(
  app: ReturnType<typeof createApp>["app"],
  method: string,
  urlPath: string,
  body?: unknown,
): Promise<{ status: number; json: unknown }> {
  const init: RequestInit = { method };
  if (body !== undefined) {
    init.headers = { "content-type": "application/json" };
    init.body = JSON.stringify(body);
  }
  const res = await app.request(urlPath, init);
  return { status: res.status, json: await res.json() };
}

describe("目录黑名单三维正交业务流 (AC-R1-05 / EC-05 / VAL-06)", () => {
  it("blacklists a directory: docs leave tree/items & FTS recall & counts, sources.yaml entry freezes (acknowledged_hash intact), concepts survive, pendings from blacklisted docs vanish and new blacklisted wikilinks produce none", async () => {
    const vault = createTempVault();
    const kafkaContent = "# Kafka 实践笔记\n提及 [[Apache Kafka]]。\n";
    writeVaultFile(vault.realDir, "notes/kafka.md", kafkaContent);
    writeVaultFile(
      vault.realDir,
      "archive/old-note.md",
      "# 归档旧笔记\nblacklistTargetTerm 与 [[历史归档词]]。\n",
    );

    const { app, services } = createApp({ libraryRealDir: vault.realDir });
    await services.system.initializeOnBoot();

    // Confirm Kafka concept bound to notes/kafka.md; archive note keeps a live pending 历史归档词
    const confirmedKafka = ConceptWriteResponseSchema.parse(
      (
        await jsonRequest(app, "POST", API_PATHS.CONCEPTS_CONFIRM, {
          pending_key: "apache kafka",
          name: "Apache Kafka",
          summary: "高吞吐分布式事件流与消息队列系统。",
          key_points: ["顺序写盘与零拷贝带来高吞吐"],
        })
      ).json,
    );
    expect(confirmedKafka.concept.evidence.map((ev) => ev.relative_path)).toEqual([
      "notes/kafka.md",
    ]);

    const pendingsBefore = ListConceptsResponseSchema.parse(
      (await jsonRequest(app, "GET", `${API_PATHS.CONCEPTS}?status=pending`)).json,
    );
    expect(pendingsBefore.items.map((i) => i.name)).toEqual(["历史归档词"]);

    // FTS recalls the archive note before blacklisting
    const searchBefore = SearchResponseSchema.parse(
      (await jsonRequest(app, "GET", `${API_PATHS.SEARCH}?q=blacklistTargetTerm`)).json,
    );
    expect(searchBefore.documents.map((d) => d.relative_path)).toEqual(["archive/old-note.md"]);

    // Make the archive doc drifted BEFORE blacklisting (三维正交：拉黑绝不覆写同步态)
    writeVaultFile(
      vault.realDir,
      "archive/old-note.md",
      "# 归档旧笔记\nblacklistTargetTerm 与 [[历史归档词]]。\n追加漂移行。\n",
    );
    await jsonRequest(app, "POST", API_PATHS.LIBRARY_SCAN);
    const driftedBefore = DocumentsTreeResponseSchema.parse(
      (await jsonRequest(app, "GET", API_PATHS.DOCUMENTS_TREE)).json,
    );
    expect(driftedBefore.drifted_count).toBe(1);
    const settingsBefore = GetSettingsResponseSchema.parse(
      (await jsonRequest(app, "GET", API_PATHS.SETTINGS)).json,
    );
    const versionBefore = settingsBefore.ontology_version;

    // POST blacklist -> 200 (triggers blacklist_change sync), ontology_version NOT bumped
    const addRes = await jsonRequest(app, "POST", API_PATHS.SETTINGS_IGNORE_PATHS, {
      path_prefix: "archive",
    });
    expect(addRes.status).toBe(200);
    const added = IgnorePathsResponseSchema.parse(addRes.json);
    expect(added.ignore_paths).toHaveLength(1);
    expect(added.ignore_paths[0]?.path_prefix).toBe("archive");
    expect(added.restored_docs_count).toBeUndefined();

    const settingsAfterAdd = GetSettingsResponseSchema.parse(
      (await jsonRequest(app, "GET", API_PATHS.SETTINGS)).json,
    );
    expect(settingsAfterAdd.ontology_version).toBe(versionBefore);

    // 1. tree/items default face: archive doc gone, counts exclude frozen drift
    const treeAfter = DocumentsTreeResponseSchema.parse(
      (await jsonRequest(app, "GET", API_PATHS.DOCUMENTS_TREE)).json,
    );
    expect(treeAfter.total).toBe(1);
    expect(treeAfter.drifted_count).toBe(0);
    expect(treeAfter.items.map((i) => i.relative_path)).toEqual(["notes/kafka.md"]);
    const notesDirNode = treeAfter.tree.find((n) => n.path === "notes");
    expect(notesDirNode?.children?.map((n) => `${n.kind}:${n.name}`)).toEqual(["file:kafka.md"]);
    expect(JSON.stringify(treeAfter)).not.toContain("archive/old-note.md");

    // include_blacklisted=true: frozen doc visible with marks AND its drifted status preserved
    const frozenTree = DocumentsTreeResponseSchema.parse(
      (await jsonRequest(app, "GET", `${API_PATHS.DOCUMENTS_TREE}?include_blacklisted=true`)).json,
    );
    const frozenItem = frozenTree.items.find((i) => i.relative_path === "archive/old-note.md");
    expect(frozenItem?.excluded_by_blacklist).toBe(true);
    expect(frozenItem?.status).toBe("drifted");
    const archiveDirNode = frozenTree.tree.find((n) => n.path === "archive");
    expect(archiveDirNode?.blacklisted).toBe(true);

    // 2. sources.yaml 冻结保留：条目、acknowledged_hash 与 id 不丢
    const sourcesDocs = loadSourcesFile(vault.realDir).file.documents;
    const frozenEntry = sourcesDocs.find((d) => d.relative_path === "archive/old-note.md");
    expect(frozenEntry).toBeDefined();
    expect(frozenEntry?.acknowledged_hash).toBe(frozenItem?.acknowledged_hash);
    expect(sourcesDocs).toHaveLength(2);

    // 3. 概念零删除：既有概念与证据完好（source_exists 仍为 true）
    const conceptsAfter = ListConceptsResponseSchema.parse(
      (await jsonRequest(app, "GET", `${API_PATHS.CONCEPTS}?status=certified`)).json,
    );
    expect(conceptsAfter.counts.certified).toBe(1);
    const kafkaDetail = await jsonRequest(
      app,
      "GET",
      apiPathHelpers.conceptById(confirmedKafka.concept.id),
    );
    expect(kafkaDetail.status).toBe(200);

    // 4. pending 不产：拉黑目录里新放入含 [[双链]] 的笔记不再产生待确认；原归档 pending 消失
    writeVaultFile(
      vault.realDir,
      "archive/new-arrivals.md",
      "# 新归档\n拉黑后放入，含 [[新归档双链]]。\n",
    );
    await jsonRequest(app, "POST", API_PATHS.LIBRARY_SCAN);
    const pendingsAfter = ListConceptsResponseSchema.parse(
      (await jsonRequest(app, "GET", `${API_PATHS.CONCEPTS}?status=pending`)).json,
    );
    expect(pendingsAfter.items).toEqual([]);

    // 5. FTS 不再召回黑名单文档正文（含黑名单后新放入的文档）
    const searchAfter = SearchResponseSchema.parse(
      (await jsonRequest(app, "GET", `${API_PATHS.SEARCH}?q=blacklistTargetTerm`)).json,
    );
    expect(searchAfter.documents).toEqual([]);

    // 6. 黑名单文档详情仍可只读访问（带 excluded_by_blacklist 投影，mentioned 沿用跳过语义）
    const frozenDetail = DocumentDetailResponseSchema.parse(
      (await jsonRequest(app, "GET", apiPathHelpers.documentById(frozenItem!.id))).json,
    );
    expect(frozenDetail.document.excluded_by_blacklist).toBe(true);
    expect(frozenDetail.document.status).toBe("drifted");
    expect(frozenDetail.content_markdown).toContain("blacklistTargetTerm");
    expect(frozenDetail.mentioned_concepts).toEqual([]);
    expect(frozenDetail.wikilinks).toEqual([]);

    // sync_logs 出现 blacklist_change ok 流水，drifted 计数在 status 中被剔除
    const statusAfter = SystemStatusResponseSchema.parse(
      (await jsonRequest(app, "GET", API_PATHS.SYSTEM_STATUS)).json,
    );
    expect(statusAfter.counts.drifted_docs).toBe(0);
    expect(statusAfter.counts.docs).toBe(1);
    expect(
      statusAfter.recent_sync_events.some(
        (e) => e.trigger === "blacklist_change" && e.status === "ok",
      ),
    ).toBe(true);
  });

  it("does NOT swallow drift edited during the blacklist window: DELETE restores the doc as drifted with restored_docs_count > 0", async () => {
    const vault = createTempVault();
    writeVaultFile(vault.realDir, "notes/keep.md", "# 保留笔记\n提及 [[保留概念]]。\n");
    const archivedOriginal = "# 待恢复笔记\n提及 [[待恢复概念]]。\n";
    writeVaultFile(vault.realDir, "archive/resume.md", archivedOriginal);

    const { app, services } = createApp({ libraryRealDir: vault.realDir });
    await services.system.initializeOnBoot();

    // Baseline: synced. Blacklist archive/, then edit the file during the frozen window.
    await jsonRequest(app, "POST", API_PATHS.SETTINGS_IGNORE_PATHS, { path_prefix: "archive" });
    writeVaultFile(
      vault.realDir,
      "archive/resume.md",
      `${archivedOriginal}\n拉黑期间的手改内容，移出后必须恢复为 drifted。\n`,
    );

    // DELETE blacklist -> auto blacklist_change sync -> restored_docs_count > 0
    const removeRes = await jsonRequest(app, "DELETE", API_PATHS.SETTINGS_IGNORE_PATHS, {
      path_prefix: "archive",
    });
    expect(removeRes.status).toBe(200);
    const removed = IgnorePathsResponseSchema.parse(removeRes.json);
    expect(removed.restored_docs_count).toBe(1);
    expect(removed.ignore_paths).toHaveLength(0);

    // 不吞漂移：磁盘哈希精确重算 -> drifted（acknowledged_hash 仍是拉黑前的旧基线）
    const restoredTree = DocumentsTreeResponseSchema.parse(
      (await jsonRequest(app, "GET", API_PATHS.DOCUMENTS_TREE)).json,
    );
    expect(restoredTree.total).toBe(2);
    expect(restoredTree.drifted_count).toBe(1);
    const restored = restoredTree.items.find((i) => i.relative_path === "archive/resume.md");
    expect(restored?.status).toBe("drifted");
    expect(restored?.excluded_by_blacklist).toBe(false);
    expect(restored?.acknowledged_hash).not.toBe(restored?.content_hash);

    // 重新纳管：[[待恢复概念]] pending 恢复产出（发现结果恢复）
    const pendings = ListConceptsResponseSchema.parse(
      (await jsonRequest(app, "GET", `${API_PATHS.CONCEPTS}?status=pending`)).json,
    );
    expect(pendings.items.map((i) => i.name)).toContain("待恢复概念");
  });

  it("enforces VAL-06 on ignore-paths writes (traversal / system dir / duplicate -> 422) and 404 on unknown removal", async () => {
    const vault = createTempVault();
    writeVaultFile(vault.realDir, "notes/a.md", "# A\n提及 [[概念甲]]。\n");

    const { app, services } = createApp({ libraryRealDir: vault.realDir });
    await services.system.initializeOnBoot();

    await jsonRequest(app, "POST", API_PATHS.SETTINGS_IGNORE_PATHS, { path_prefix: "archive" });

    for (const forbidden of ["../escape", "ontology", "concepts", "notes/../notes", ".hidden"]) {
      const res = await jsonRequest(app, "POST", API_PATHS.SETTINGS_IGNORE_PATHS, {
        path_prefix: forbidden,
      });
      expect(res.status, `path_prefix "${forbidden}" 应被 VAL-06 拦截`).toBe(422);
      const env = ApiErrorEnvelopeSchema.parse(res.json);
      expect(env.error.code).toBe("VALIDATION_ERROR");
    }

    // Duplicate entry -> 422
    const dupRes = await jsonRequest(app, "POST", API_PATHS.SETTINGS_IGNORE_PATHS, {
      path_prefix: "archive/",
    });
    expect(dupRes.status).toBe(422);
    ApiErrorEnvelopeSchema.parse(dupRes.json);

    // Removing a non-existent entry -> 404 NOT_FOUND envelope
    const missingRes = await jsonRequest(app, "DELETE", API_PATHS.SETTINGS_IGNORE_PATHS, {
      path_prefix: "never-blacklisted",
    });
    expect(missingRes.status).toBe(404);
    expect(ApiErrorEnvelopeSchema.parse(missingRes.json).error.code).toBe("NOT_FOUND");

    // Removing an existing entry normalizes the trailing slash and succeeds
    const removeRes = await jsonRequest(app, "DELETE", API_PATHS.SETTINGS_IGNORE_PATHS, {
      path_prefix: "archive/",
    });
    expect(removeRes.status).toBe(200);
    const removed = IgnorePathsResponseSchema.parse(removeRes.json);
    expect(removed.ignore_paths).toHaveLength(0);
  });

  it("handles trailing-slash ignore_paths in YAML, reports blacklist_rule_prefix on nested dirs, and safely skips escaping symlinks inside blacklisted dirs (P1 #1/#3/#4)", async () => {
    const vault = createTempVault();
    writeVaultFile(vault.realDir, "notes/normal.md", "# 正常笔记\n正文。\n");
    writeVaultFile(vault.realDir, "archive/sub/deep.md", "# 嵌套归档\n含 [[嵌套归档词]]。\n");

    // 1) 预置含尾斜杠的 ontology.yaml#ignore_paths（按契约 06 §2.1 手写示例 `archive/`）
    const { app, services } = createApp({ libraryRealDir: vault.realDir });
    await services.system.initializeOnBoot();
    await jsonRequest(app, "POST", API_PATHS.SETTINGS_IGNORE_PATHS, { path_prefix: "archive" });
    // 手工把持久化值改成带尾斜杠 `"archive/"` 验证读侧匹配、查重与删除均兼容
    const ontologyFilePath = path.join(vault.realDir, "ontology/ontology.yaml");
    const rawOnto = fs.readFileSync(ontologyFilePath, "utf8");
    fs.writeFileSync(
      ontologyFilePath,
      rawOnto.replace("path_prefix: archive", 'path_prefix: "archive/"'),
      "utf8",
    );
    await jsonRequest(app, "POST", API_PATHS.LIBRARY_SCAN);

    // 尾斜杠黑名单必须仍生效，且嵌套子目录节点必须返回实际命中的规则前缀 `"archive"`
    const treeInc = DocumentsTreeResponseSchema.parse(
      (await jsonRequest(app, "GET", `${API_PATHS.DOCUMENTS_TREE}?include_blacklisted=true`)).json,
    );
    expect(treeInc.total).toBe(1);
    const archiveDir = treeInc.tree.find((n) => n.path === "archive");
    expect(archiveDir?.blacklisted).toBe(true);
    expect(archiveDir?.blacklist_rule_prefix).toBe("archive");
    const subDir = archiveDir?.children?.find((n) => n.path === "archive/sub");
    expect(subDir?.blacklisted).toBe(true);
    expect(subDir?.blacklist_rule_prefix).toBe("archive");

    // 2) 在黑名单目录放越界符号链接后删除正常笔记，扫盘不得抛 403 崩溃且正常清退
    const outsideVault = createTempVault("cheeses-outside-");
    const outsideFile = path.join(outsideVault.realDir, "secret.md");
    fs.writeFileSync(outsideFile, "# 库外文件\n", "utf8");
    try {
      fs.symlinkSync(outsideFile, path.join(vault.realDir, "archive/escape.md"));
    } catch (err) {
      // Windows 无管理员/开发者模式时文件 symlink 返 EPERM，保留删除正常笔记后的扫盘清退断言
      if (process.platform !== "win32" || (err as NodeJS.ErrnoException).code !== "EPERM") {
        throw err;
      }
    }
    fs.unlinkSync(path.join(vault.realDir, "notes/normal.md"));

    const scanRes = await jsonRequest(app, "POST", API_PATHS.LIBRARY_SCAN);
    expect(scanRes.status).toBe(200);
    const treeAfterDelete = DocumentsTreeResponseSchema.parse(
      (await jsonRequest(app, "GET", API_PATHS.DOCUMENTS_TREE)).json,
    );
    expect(treeAfterDelete.items).toEqual([]);

    // 3) 针对手写带尾斜杠的条目：重复添加 422、DELETE 正常移出不 404
    const dupTrailing = await jsonRequest(app, "POST", API_PATHS.SETTINGS_IGNORE_PATHS, {
      path_prefix: "archive",
    });
    expect(dupTrailing.status).toBe(422);
    const delTrailing = await jsonRequest(app, "DELETE", API_PATHS.SETTINGS_IGNORE_PATHS, {
      path_prefix: "archive",
    });
    expect(delTrailing.status).toBe(200);
    expect(IgnorePathsResponseSchema.parse(delTrailing.json).ignore_paths).toHaveLength(0);
  });
});
