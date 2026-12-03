import fs from "node:fs";
import path from "node:path";
import {
  API_PATHS,
  ApiErrorEnvelopeSchema,
  ConceptDetailResponseSchema,
  ConceptWriteResponseSchema,
  ListConceptsResponseSchema,
  ListDocumentsResponseSchema,
  MAX_SOURCE_FILE_BYTES,
  RegisterDocumentResponseSchema,
  ScanLibraryResponseSchema,
  apiPathHelpers,
  normalizeTerm,
} from "@cheeses/shared";
import { describe, expect, it } from "vitest";
import { createTempVault } from "../../../../vitest.setup.js";
import { createApp } from "../../src/app.js";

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

describe("SPEC register-scan.test.ts (register zero-copy, sandbox 403, size 413, move preservation, concept vs doc deletion)", () => {
  it("enforces POST /api/documents/register zero-copy, 403 sandbox/product dirs/symlinks, 413 >10MB, and scan skipping non-.md/hidden dirs", async () => {
    const vault = createTempVault();
    const outsideVault = createTempVault("cheeses-outside-");
    const outsideNote = path.join(outsideVault.realDir, "outside.md");
    fs.writeFileSync(outsideNote, "# Outside\n[[外部概念]]\n", "utf8");

    const noteContent = "# 原地登记笔记\n内容引用 [[分布式锁]]。\n";
    writeVaultFile(vault.realDir, "notes/lock.md", noteContent);
    writeVaultFile(vault.realDir, "notes/image.png", "binary-placeholder");
    writeVaultFile(vault.realDir, "notes/readme.txt", "plain text");
    writeVaultFile(vault.realDir, "concepts/Existing.md", "# Existing Concept");
    writeVaultFile(vault.realDir, "ontology/sources.yaml", 'spec_version: "1.0"\ndocuments: []\n');
    writeVaultFile(vault.realDir, ".obsidian/app.md", "[[隐藏目录概念]]");
    writeVaultFile(vault.realDir, ".git/info.md", "[[Git目录概念]]");
    fs.symlinkSync(outsideNote, path.join(vault.realDir, "notes/escape-link.md"));

    // Oversized > 10 MB file
    fs.writeFileSync(
      path.join(vault.realDir, "notes/oversized.md"),
      Buffer.alloc(MAX_SOURCE_FILE_BYTES + 512, "x"),
    );

    const { app, services } = createApp({ libraryRealDir: vault.realDir });
    await services.system.initializeOnBoot();

    // 1. Valid register -> zero copy, original bytes untouched, discovers 1 pending concept
    const reg = await jsonRequest(app, "POST", API_PATHS.DOCUMENTS_REGISTER, {
      relative_path: "notes/lock.md",
    });
    expect(reg.status).toBe(200);
    const parsedReg = RegisterDocumentResponseSchema.parse(reg.json);
    expect(parsedReg.document.relative_path).toBe("notes/lock.md");
    expect(parsedReg.newly_discovered_pending_count).toBe(1);
    expect(fs.readFileSync(path.join(vault.realDir, "notes/lock.md"), "utf8")).toBe(noteContent);

    // 0.2 M4：.cheeses/ 内仅允许持久派生索引 index.sqlite（及 WAL/SHM 瞬态文件），
    // 绝不允许出现任何 .md 副本或与原文同字节的文件（AC-R1-02 原文零副本）。
    const cheesesDir = path.join(vault.realDir, ".cheeses");
    expect(fs.existsSync(cheesesDir)).toBe(true);
    const cheesesEntries = fs.readdirSync(cheesesDir);
    const allowedIndexFiles = new Set(["index.sqlite", "index.sqlite-wal", "index.sqlite-shm"]);
    for (const name of cheesesEntries) {
      expect(allowedIndexFiles.has(name), `.cheeses/ 内出现非法文件：${name}`).toBe(true);
    }
    expect(cheesesEntries.filter((name) => name.toLowerCase().endsWith(".md"))).toEqual([]);
    const originalBytes = fs.readFileSync(path.join(vault.realDir, "notes/lock.md"));
    for (const name of cheesesEntries) {
      const derivedBytes = fs.readFileSync(path.join(cheesesDir, name));
      expect(derivedBytes.equals(originalBytes), `派生文件 ${name} 与原文同字节`).toBe(false);
    }

    // 2. 403 for traversal, symlink escape, concepts/, ontology/, hidden dir
    for (const forbidden of [
      "../outside.md",
      "notes/escape-link.md",
      "concepts/Existing.md",
      "ontology/sources.yaml",
      ".obsidian/app.md",
      ".git/info.md",
    ]) {
      const res = await jsonRequest(app, "POST", API_PATHS.DOCUMENTS_REGISTER, {
        relative_path: forbidden,
      });
      expect(res.status).toBe(403);
      expect(ApiErrorEnvelopeSchema.parse(res.json).error.code).toBe("PATH_FORBIDDEN");
    }

    // 3. 413 for > 10 MB
    const oversizedRes = await jsonRequest(app, "POST", API_PATHS.DOCUMENTS_REGISTER, {
      relative_path: "notes/oversized.md",
    });
    expect(oversizedRes.status).toBe(413);
    expect(ApiErrorEnvelopeSchema.parse(oversizedRes.json).error.code).toBe("PAYLOAD_TOO_LARGE");

    // 4. Full scan automatically skips non-.md, hidden dirs, symlinks, and > 10 MB files
    const scanRes = await jsonRequest(app, "POST", API_PATHS.LIBRARY_SCAN);
    expect(scanRes.status).toBe(200);
    const scan = ScanLibraryResponseSchema.parse(scanRes.json);
    expect(scan.scanned_docs).toBe(1);
    expect(scan.pending_count).toBe(1);
  });

  it("preserves document UUID, decisions.yaml rejections, and certified concept evidence when an unchanged document is moved to another folder", async () => {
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

    // Initial scan
    const scan1 = ScanLibraryResponseSchema.parse(
      (await jsonRequest(app, "POST", API_PATHS.LIBRARY_SCAN)).json,
    );
    expect(scan1.scanned_docs).toBe(1);
    expect(scan1.pending_count).toBe(2);

    const docsBefore = ListDocumentsResponseSchema.parse(
      (await jsonRequest(app, "GET", API_PATHS.DOCUMENTS)).json,
    );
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

    // Document keeps the EXACT SAME UUID and synced status at its new path
    const docsAfter = ListDocumentsResponseSchema.parse(
      (await jsonRequest(app, "GET", API_PATHS.DOCUMENTS)).json,
    );
    expect(docsAfter.items).toHaveLength(1);
    expect(docsAfter.items[0]?.id).toBe(originalDocId);
    expect(docsAfter.items[0]?.relative_path).toBe(movedRelPath);
    expect(docsAfter.items[0]?.status).toBe("synced");

    // Pending list MUST stay empty (ignored concept did NOT require re-confirmation!)
    const pendingAfterMove = ListConceptsResponseSchema.parse(
      (await jsonRequest(app, "GET", `${API_PATHS.CONCEPTS}?status=pending`)).json,
    );
    expect(pendingAfterMove.items).toEqual([]);

    // Certified concept's embedded evidence MUST stay alive (`source_exists: true`) with live moved path
    const conceptDetail = ConceptDetailResponseSchema.parse(
      (await jsonRequest(app, "GET", apiPathHelpers.conceptById(confirmed.concept.id))).json,
    );
    expect(conceptDetail.all_sources_removed).toBe(false);
    expect(conceptDetail.evidence).toHaveLength(1);
    expect(conceptDetail.evidence[0]?.source_exists).toBe(true);
    expect(conceptDetail.evidence[0]?.source_status).toBe("synced");
    expect(conceptDetail.evidence[0]?.relative_path).toBe(movedRelPath);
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
    const docsAfter = ListDocumentsResponseSchema.parse(
      (await jsonRequest(app, "GET", API_PATHS.DOCUMENTS)).json,
    );
    expect(docsAfter.total).toBe(2);

    const conceptAfter = ConceptDetailResponseSchema.parse(
      (await jsonRequest(app, "GET", apiPathHelpers.conceptById(createdConcept.concept.id))).json,
    );
    expect(conceptAfter.concept.name).toBe("并发新建概念");
  });
});
