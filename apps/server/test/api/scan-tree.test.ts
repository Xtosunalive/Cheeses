import fs from "node:fs";
import path from "node:path";
import {
  API_PATHS,
  ApiErrorEnvelopeSchema,
  ConceptDetailResponseSchema,
  ConceptWriteResponseSchema,
  DocumentsTreeResponseSchema,
  ListConceptsResponseSchema,
  MAX_SOURCE_FILE_BYTES,
  ScanLibraryResponseSchema,
  apiPathHelpers,
  normalizeTerm,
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

async function getTree(
  app: ReturnType<typeof createApp>["app"],
  query = "",
): Promise<ReturnType<typeof DocumentsTreeResponseSchema.parse>> {
  return DocumentsTreeResponseSchema.parse(
    (await jsonRequest(app, "GET", `${API_PATHS.DOCUMENTS_TREE}${query}`)).json,
  );
}

describe("GET /api/documents/tree (三层钻取树 + 过滤矩阵 + 黑名单口径 + 扫描安全语义迁移)", () => {
  it("keeps the full three-layer tree while items honor dir_path/drifted_only/q filters, and applies the blacklist exclusion/marking matrix", async () => {
    const vault = createTempVault();
    writeVaultFile(vault.realDir, "notes/kafka.md", "# Kafka 实践\n提及 [[Kafka]]。\n");
    writeVaultFile(vault.realDir, "notes/tmp/scratch.md", "# 草稿速记\n提及 [[草稿词]]。\n");
    writeVaultFile(vault.realDir, "articles/stream.md", "# 流处理观察\n提及 [[流处理]]。\n");

    const { app, services } = createApp({ libraryRealDir: vault.realDir });
    await services.system.initializeOnBoot();

    // Full three-layer tree: sibling dirs sorted before files
    const full = await getTree(app);
    expect(full.total).toBe(3);
    expect(full.tree.map((n) => `${n.kind}:${n.name}`)).toEqual(["dir:articles", "dir:notes"]);
    const notesNode = full.tree.find((n) => n.path === "notes");
    expect(notesNode?.blacklisted).toBeUndefined();
    expect(notesNode?.children?.map((n) => `${n.kind}:${n.name}`)).toEqual([
      "dir:tmp",
      "file:kafka.md",
    ]);
    const kafkaNode = notesNode?.children?.find((n) => n.kind === "file");
    expect(kafkaNode?.document_id).toBe(
      full.items.find((i) => i.relative_path === "notes/kafka.md")?.id,
    );
    expect(kafkaNode?.blacklisted).toBeUndefined();

    // q 过滤（标题/路径模糊）：q=stream 命中路径 articles/stream.md
    const qTree = await getTree(app, "?q=stream");
    expect(qTree.items.map((i) => i.relative_path)).toEqual(["articles/stream.md"]);
    // 树保持全库结构（q 只作用于 items）
    expect(qTree.tree).toHaveLength(2);

    // dir_path 过滤：仅该目录直接下层文档（子目录文档由 tree 承担）
    const notesTree = await getTree(app, "?dir_path=notes");
    expect(notesTree.items.map((i) => i.relative_path)).toEqual(["notes/kafka.md"]);
    const tmpTree = await getTree(app, "?dir_path=notes/tmp");
    expect(tmpTree.items.map((i) => i.relative_path)).toEqual(["notes/tmp/scratch.md"]);

    // drifted_only 过滤：改文后只返回漂移文档
    writeVaultFile(vault.realDir, "notes/kafka.md", "# Kafka 实践\n提及 [[Kafka]]。\n追加漂移。\n");
    await jsonRequest(app, "POST", API_PATHS.LIBRARY_SCAN);
    const driftedOnly = await getTree(app, "?drifted_only=true");
    expect(driftedOnly.items.map((i) => i.relative_path)).toEqual(["notes/kafka.md"]);
    expect(driftedOnly.drifted_count).toBe(1);
    const driftedCombo = await getTree(app, "?drifted_only=true&dir_path=notes");
    expect(driftedCombo.items.map((i) => i.relative_path)).toEqual(["notes/kafka.md"]);

    // 黑名单默认排除 + include_blacklisted 纳入（AC-R1-05 口径红线）
    const addRes = await jsonRequest(app, "POST", API_PATHS.SETTINGS_IGNORE_PATHS, {
      path_prefix: "notes/tmp",
    });
    expect(addRes.status).toBe(200);

    const afterBlacklist = await getTree(app);
    expect(afterBlacklist.total).toBe(2); // 拉黑冻结期不参与 total 计数
    expect(afterBlacklist.items.map((i) => i.relative_path).sort()).toEqual([
      "articles/stream.md",
      "notes/kafka.md",
    ]);
    expect(JSON.stringify(afterBlacklist)).not.toContain("notes/tmp/scratch.md");

    const withBlacklisted = await getTree(app, "?include_blacklisted=true");
    expect(withBlacklisted.total).toBe(2); // 口径恒为未拉黑文档数
    expect(withBlacklisted.items).toHaveLength(3);
    const scratchItem = withBlacklisted.items.find(
      (i) => i.relative_path === "notes/tmp/scratch.md",
    );
    expect(scratchItem?.excluded_by_blacklist).toBe(true);
    const tmpDirNode = withBlacklisted.tree
      .find((n) => n.path === "notes")
      ?.children?.find((n) => n.path === "notes/tmp");
    expect(tmpDirNode?.blacklisted).toBe(true);
    expect(tmpDirNode?.children?.[0]?.blacklisted).toBe(true);
    const notesDirNode = withBlacklisted.tree.find((n) => n.path === "notes");
    expect(notesDirNode?.blacklisted).toBeUndefined();

    // dir_path 与黑名单正交：拉黑目录的 dir_path 查询在默认面为空
    const blacklistedDirQuery = await getTree(app, "?dir_path=notes/tmp");
    expect(blacklistedDirQuery.items).toHaveLength(0);
    const blacklistedDirQueryAll = await getTree(
      app,
      "?dir_path=notes/tmp&include_blacklisted=true",
    );
    expect(blacklistedDirQueryAll.items.map((i) => i.relative_path)).toEqual([
      "notes/tmp/scratch.md",
    ]);
  });

  it("preserves document UUID, decisions.yaml rejections, and certified concept evidence when an unchanged document is moved to another folder (含移入黑名单目录冻结重挂)", async () => {
    const vault = createTempVault();
    const originalRelPath = "产品架构抽象-对象任务原语卡-2026-11-17.md";
    const movedRelPath = "软件工程管理/产品架构抽象-对象任务原语卡-2026-11-17.md";
    const noteBody = [
      "# 产品架构抽象-对象任务原语卡",
      "核心模型包含 [[对象任务原语]] 与 [[临时忽略词]]。",
    ].join("\n");

    writeVaultFile(vault.realDir, originalRelPath, noteBody);

    const { app, services } = createApp({ libraryRealDir: vault.realDir });
    await services.system.initializeOnBoot();

    // Initial boot sync
    const docsBefore = await getTree(app);
    expect(docsBefore.items).toHaveLength(1);
    const originalDocId = docsBefore.items[0]!.id;

    // Confirm 对象任务原语 and reject 临时忽略词
    const confirmed = ConceptWriteResponseSchema.parse(
      (
        await jsonRequest(app, "POST", API_PATHS.CONCEPTS_CONFIRM, {
          pending_key: normalizeTerm("对象任务原语"),
          name: "对象任务原语",
          summary: "描述系统对象与可执行任务映射关系的核心架构原语。",
          key_points: ["用统一对象状态收敛任务动作与边界"],
          tags: ["产品架构"],
        })
      ).json,
    );

    const rejected = await jsonRequest(app, "POST", API_PATHS.CONCEPTS_REJECT, {
      pending_key: normalizeTerm("临时忽略词"),
    });
    expect(rejected.status).toBe(200);

    // Move file from vault root into 软件工程管理/ WITHOUT modifying a single byte of content
    const oldAbs = path.join(vault.realDir, originalRelPath);
    const newAbs = path.join(vault.realDir, movedRelPath);
    fs.mkdirSync(path.dirname(newAbs), { recursive: true });
    fs.renameSync(oldAbs, newAbs);

    // Re-scan: MUST preserve document UUID, NOT resurrect rejected concept, NOT report doc as removed!
    const scanAfterMove = ScanLibraryResponseSchema.parse(
      (await jsonRequest(app, "POST", API_PATHS.LIBRARY_SCAN)).json,
    );
    expect(scanAfterMove.scanned_docs).toBe(1);
    expect(scanAfterMove.drifted_count).toBe(0);
    expect(scanAfterMove.auto_removed_docs).toEqual([]);
    expect(scanAfterMove.auto_moved_docs).toEqual([
      { from_path: originalRelPath, to_path: movedRelPath },
    ]);
    expect(scanAfterMove.pending_count).toBe(0);

    // Document keeps the EXACT SAME UUID and synced status at its new path (tree surface)
    const docsAfter = await getTree(app);
    expect(docsAfter.items).toHaveLength(1);
    expect(docsAfter.items[0]?.id).toBe(originalDocId);
    expect(docsAfter.items[0]?.relative_path).toBe(movedRelPath);
    expect(docsAfter.items[0]?.status).toBe("synced");

    // Pending list MUST stay empty (ignored concept did NOT require re-confirmation!)
    const pendingAfterMove = ListConceptsResponseSchema.parse(
      (await jsonRequest(app, "GET", `${API_PATHS.CONCEPTS}?status=pending`)).json,
    );
    expect(pendingAfterMove.items).toEqual([]);

    // Certified concept's embedded evidence MUST stay alive with live moved path
    const conceptDetail = ConceptDetailResponseSchema.parse(
      (await jsonRequest(app, "GET", apiPathHelpers.conceptById(confirmed.concept.id))).json,
    );
    expect(conceptDetail.all_sources_removed).toBe(false);
    expect(conceptDetail.evidence).toHaveLength(1);
    expect(conceptDetail.evidence[0]?.source_exists).toBe(true);
    expect(conceptDetail.evidence[0]?.source_status).toBe("synced");
    expect(conceptDetail.evidence[0]?.relative_path).toBe(movedRelPath);
  });

  it("freezes a registered document moved INTO a blacklisted directory (same hash keeps UUID, sources.yaml entry survives), and restores it when moved back out", async () => {
    const vault = createTempVault();
    const noteBody = "# 冻结追踪笔记\n提及 [[冻结概念]]。\n";
    writeVaultFile(vault.realDir, "notes/frozen.md", noteBody);

    const { app, services } = createApp({ libraryRealDir: vault.realDir });
    await services.system.initializeOnBoot();

    const before = await getTree(app);
    const originalDocId = before.items[0]!.id;
    expect(before.items[0]?.content_hash).toBeDefined();

    // Blacklist archive/ then move the file into it
    await jsonRequest(app, "POST", API_PATHS.SETTINGS_IGNORE_PATHS, { path_prefix: "archive" });
    const movedRelPath = "archive/frozen.md";
    fs.mkdirSync(path.join(vault.realDir, "archive"), { recursive: true });
    fs.renameSync(
      path.join(vault.realDir, "notes/frozen.md"),
      path.join(vault.realDir, movedRelPath),
    );

    const scanAfterMoveInto = ScanLibraryResponseSchema.parse(
      (await jsonRequest(app, "POST", API_PATHS.LIBRARY_SCAN)).json,
    );
    // 绝不清退：条目按新路径冻结重挂（保 UUID），不进 auto_removed_docs
    expect(scanAfterMoveInto.auto_removed_docs).toEqual([]);
    expect(scanAfterMoveInto.auto_moved_docs).toEqual([
      { from_path: "notes/frozen.md", to_path: movedRelPath },
    ]);

    const sourcesDocs = loadSourcesFile(vault.realDir).file.documents;
    expect(sourcesDocs).toHaveLength(1);
    expect(sourcesDocs[0]?.id).toBe(originalDocId);
    expect(sourcesDocs[0]?.relative_path).toBe(movedRelPath);

    const afterMoveInto = await getTree(app, "?include_blacklisted=true");
    const frozenItem = afterMoveInto.items.find((i) => i.relative_path === movedRelPath);
    expect(frozenItem?.id).toBe(originalDocId);
    expect(frozenItem?.excluded_by_blacklist).toBe(true);

    // Move back out: same UUID restored, back to managed set
    fs.renameSync(
      path.join(vault.realDir, movedRelPath),
      path.join(vault.realDir, "notes/frozen.md"),
    );
    await jsonRequest(app, "POST", API_PATHS.LIBRARY_SCAN);
    const afterMoveOut = await getTree(app);
    expect(afterMoveOut.total).toBe(1);
    expect(afterMoveOut.items[0]?.id).toBe(originalDocId);
    expect(afterMoveOut.items[0]?.excluded_by_blacklist).toBe(false);
  });

  it("separates deleted concept pages (auto_removed_concepts) from deleted ordinary documents (auto_removed_docs) on scan and rebuild", async () => {
    const vault = createTempVault();
    writeVaultFile(vault.realDir, "notes/normal.md", "# 普通笔记\n引用 [[概念甲]]。\n");

    const { app, services } = createApp({ libraryRealDir: vault.realDir });
    await services.system.initializeOnBoot();
    await jsonRequest(app, "POST", API_PATHS.LIBRARY_SCAN);

    const conceptA = ConceptWriteResponseSchema.parse(
      (
        await jsonRequest(app, "POST", API_PATHS.CONCEPTS_CONFIRM, {
          pending_key: normalizeTerm("概念甲"),
          name: "概念甲",
          summary: "概念甲简介",
          key_points: ["概念甲要点"],
        })
      ).json,
    );
    const conceptB = ConceptWriteResponseSchema.parse(
      (
        await jsonRequest(app, "POST", API_PATHS.CONCEPTS, {
          name: "概念乙",
          summary: "概念乙简介",
          key_points: ["概念乙要点"],
        })
      ).json,
    );

    // Delete ONLY conceptA in Obsidian (ordinary note remains intact)
    fs.rmSync(path.join(vault.realDir, conceptA.concept.note_path));
    const scanAfterConceptDel = ScanLibraryResponseSchema.parse(
      (await jsonRequest(app, "POST", API_PATHS.LIBRARY_SCAN)).json,
    );
    expect(scanAfterConceptDel.auto_removed_docs).toEqual([]);
    expect(scanAfterConceptDel.auto_removed_concepts).toEqual([conceptA.concept.note_path]);

    // Delete BOTH ordinary document and conceptB simultaneously
    fs.rmSync(path.join(vault.realDir, "notes/normal.md"));
    fs.rmSync(path.join(vault.realDir, conceptB.concept.note_path));
    const scanAfterBothDel = ScanLibraryResponseSchema.parse(
      (await jsonRequest(app, "POST", API_PATHS.LIBRARY_SCAN)).json,
    );
    expect(scanAfterBothDel.auto_removed_docs).toEqual(["notes/normal.md"]);
    expect(scanAfterBothDel.auto_removed_concepts).toEqual([conceptB.concept.note_path]);
  });

  it("skips non-.md, oversized, product-dir, and hidden-dir files during scan without failing (EC-05 安全语义迁移)", async () => {
    const vault = createTempVault();
    writeVaultFile(vault.realDir, "notes/keep.md", "# 保留笔记\n提及 [[保留概念]]。\n");
    writeVaultFile(vault.realDir, "notes/image.png", "binary-placeholder");
    writeVaultFile(vault.realDir, "notes/readme.txt", "plain text");
    writeVaultFile(vault.realDir, ".obsidian/app.md", "[[隐藏目录概念]]");
    writeVaultFile(vault.realDir, ".git/info.md", "[[Git目录概念]]");
    fs.writeFileSync(
      path.join(vault.realDir, "notes/oversized.md"),
      Buffer.alloc(MAX_SOURCE_FILE_BYTES + 512, "x"),
    );

    const { app, services } = createApp({ libraryRealDir: vault.realDir });
    await services.system.initializeOnBoot();

    const scan = ScanLibraryResponseSchema.parse(
      (await jsonRequest(app, "POST", API_PATHS.LIBRARY_SCAN)).json,
    );
    expect(scan.scanned_docs).toBe(1);
    expect(scan.pending_count).toBe(1);

    const tree = await getTree(app);
    expect(tree.items.map((i) => i.relative_path)).toEqual(["notes/keep.md"]);
    const treeJson = JSON.stringify(tree);
    expect(treeJson).not.toContain(".obsidian");
    expect(treeJson).not.toContain(".git");
    expect(treeJson).not.toContain("oversized.md");
    expect(treeJson).not.toContain("readme.txt");

    // Unknown route -> 404 ApiErrorEnvelope（沙箱外路径不可达）
    const notFoundRes = await jsonRequest(app, "GET", "/api/does-not-exist");
    expect(notFoundRes.status).toBe(404);
    ApiErrorEnvelopeSchema.parse(notFoundRes.json);
  });

  it("serializes concurrent scanLibrary calls with concept writes cleanly inside CommandService queue", async () => {
    const vault = createTempVault();
    writeVaultFile(vault.realDir, "notes/a.md", "# A\n提及 [[概念甲]]。\n");
    writeVaultFile(vault.realDir, "notes/b.md", "# B\n提及 [[概念乙]]。\n");

    const { app, services } = createApp({ libraryRealDir: vault.realDir });
    await services.system.initializeOnBoot();

    const [scan1, scan2, created] = await Promise.all([
      jsonRequest(app, "POST", API_PATHS.LIBRARY_SCAN),
      jsonRequest(app, "POST", API_PATHS.LIBRARY_SCAN),
      jsonRequest(app, "POST", API_PATHS.CONCEPTS, {
        name: "并发新建概念",
        summary: "验证扫描与写操作串行排队不互相覆盖。",
        key_points: ["扫描与概念写入共享串行写队列"],
      }),
    ]);

    expect(scan1.status).toBe(200);
    expect(scan2.status).toBe(200);
    expect(created.status).toBe(200);

    const parsedScan1 = ScanLibraryResponseSchema.parse(scan1.json);
    const parsedScan2 = ScanLibraryResponseSchema.parse(scan2.json);
    expect(parsedScan1.scanned_docs).toBe(2);
    expect(parsedScan2.scanned_docs).toBe(2);

    const createdConcept = ConceptWriteResponseSchema.parse(created.json);
    const docsAfter = await getTree(app);
    expect(docsAfter.total).toBe(2);

    const conceptAfter = ConceptDetailResponseSchema.parse(
      (await jsonRequest(app, "GET", apiPathHelpers.conceptById(createdConcept.concept.id))).json,
    );
    expect(conceptAfter.concept.name).toBe("并发新建概念");
  });
});
