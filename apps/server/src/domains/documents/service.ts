import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import {
  type AcknowledgeDocumentResponse,
  type AutoMovedDocument,
  CheesesError,
  type Concept,
  type DocumentDetailResponse,
  type DocumentListItem,
  type DocumentMentionedConcept,
  type DocumentTreeNode,
  type InvalidConceptSummary,
  type ListDocumentsQuery,
  type ListDocumentsResponse,
  MAX_SOURCE_FILE_BYTES,
  type RegisterDocumentResponse,
  type ScanLibraryResponse,
  type SourceDocument,
  type SourceDocumentEntry,
} from "@cheeses/shared";
import {
  assertPathInSandbox,
  assertSourceFilePath,
  isExcludedSourceRelPath,
  toSafeRelativePath,
} from "../../boot/sandbox.js";
import { splitMarkdownFrontmatter } from "../../core/block-patcher.js";
import type { CommandService, SourceDocumentBatchUpsert } from "../../core/command.js";
import { loadSourcesFile, sha256Hex } from "../../core/loader-truth.js";
import type { ReadModelStore, RuntimeDocument } from "../../core/read-model.js";
import type { DiscovererPort } from "../discovery/types.js";
import { extractSourceTags } from "./source-tags.js";

function extractDocumentTitle(markdown: string, relPath: string): string {
  const { bodyRaw } = splitMarkdownFrontmatter(markdown);
  const lines = bodyRaw.split(/\r?\n/);
  let inFence = false;
  let fenceChar = "";
  let fenceLen = 0;

  for (const line of lines) {
    const trimmed = line.trim();
    const fenceMatch = /^(`{3,}|~{3,})/.exec(trimmed);
    if (fenceMatch) {
      const marker = fenceMatch[1]!;
      if (!inFence) {
        inFence = true;
        fenceChar = marker[0]!;
        fenceLen = marker.length;
      } else if (marker[0] === fenceChar && marker.length >= fenceLen) {
        inFence = false;
      }
      continue;
    }
    if (inFence) {
      continue;
    }
    const h1Match = /^#\s+(.+?)\s*#*$/.exec(trimmed);
    if (h1Match?.[1]) {
      return h1Match[1].trim();
    }
  }

  return path.basename(relPath, path.extname(relPath));
}

function buildDocumentTree(docs: readonly RuntimeDocument[]): DocumentTreeNode[] {
  interface MutableDirNode {
    name: string;
    path: string;
    dirs: Map<string, MutableDirNode>;
    files: DocumentTreeNode[];
  }

  const root: MutableDirNode = {
    name: "",
    path: "",
    dirs: new Map(),
    files: [],
  };

  for (const runtimeDoc of docs) {
    const doc = runtimeDoc.document;
    const segments = doc.relative_path.split("/").filter((s) => s.length > 0);
    if (segments.length === 0) {
      continue;
    }

    let cursor = root;
    for (let i = 0; i < segments.length - 1; i++) {
      const seg = segments[i]!;
      let childDir = cursor.dirs.get(seg);
      if (!childDir) {
        const dirPath = cursor.path ? `${cursor.path}/${seg}` : seg;
        childDir = {
          name: seg,
          path: dirPath,
          dirs: new Map(),
          files: [],
        };
        cursor.dirs.set(seg, childDir);
      }
      cursor = childDir;
    }

    const fileName = segments[segments.length - 1]!;
    cursor.files.push({
      name: fileName,
      path: doc.relative_path,
      kind: "file",
      document_id: doc.id,
      status: doc.status,
    });
  }

  const finalize = (dir: MutableDirNode): DocumentTreeNode[] => {
    const dirNodes: DocumentTreeNode[] = [...dir.dirs.values()]
      .sort((a, b) => a.name.localeCompare(b.name))
      .map((sub) => ({
        name: sub.name,
        path: sub.path,
        kind: "dir" as const,
        children: finalize(sub),
      }));

    const fileNodes = [...dir.files].sort((a, b) => a.name.localeCompare(b.name));
    return [...dirNodes, ...fileNodes];
  };

  return finalize(root);
}

export interface SkippedScanFile {
  readonly relative_path: string;
  readonly reason: "non_markdown" | "too_large" | "excluded_or_unsafe";
}

export class DocumentService {
  private readonly libraryRealDir: string;
  private readonly store: ReadModelStore;
  private readonly command: CommandService;
  private readonly discoverer: DiscovererPort;

  constructor(
    libraryRealDir: string,
    store: ReadModelStore,
    command: CommandService,
    discoverer: DiscovererPort,
  ) {
    this.libraryRealDir = libraryRealDir;
    this.store = store;
    this.command = command;
    this.discoverer = discoverer;
  }

  private listValidCertifiedConcepts(): Concept[] {
    const out: Concept[] = [];
    for (const rec of this.store.conceptsById.values()) {
      if (rec.concept.certification === "certified" && rec.concept.format_status === "valid") {
        out.push(rec.concept);
      }
    }
    return out;
  }

  /**
   * Re-runs read-only AST discovery across all active documents currently loaded in the store,
   * updating each document's wikilinks and replacing `store.pendingConcepts` while respecting
   * `decisions.yaml` permanent rejection fingerprints.
   */
  refreshDiscoveryForAllActiveDocuments(): void {
    const activeDocs = this.store.listDocuments();
    const discoverInputs = activeDocs.map((runtimeDoc) => {
      let markdown = runtimeDoc.content_markdown;
      if (markdown === undefined) {
        const absPath = assertPathInSandbox(this.libraryRealDir, runtimeDoc.document.relative_path);
        markdown = fs.existsSync(absPath) ? fs.readFileSync(absPath, "utf8") : "";
      }
      return {
        document: runtimeDoc.document,
        content_markdown: markdown,
      };
    });

    const output = this.discoverer.discover({
      documents: discoverInputs,
      certifiedConcepts: this.listValidCertifiedConcepts(),
      decisions: this.store.getDecisions(),
    });

    for (const input of discoverInputs) {
      const discovered = output.documents.get(input.document.id);
      this.store.setRuntimeDocument({
        document: input.document,
        content_markdown: input.content_markdown,
        wikilinks: discovered?.wikilinks ?? [],
      });
    }

    this.store.setPendingConcepts(output.pendingConcepts);
  }

  /**
   * Shared atomic capability used by both `POST /api/documents/register` and `POST /api/library/scan`:
   * 1) `assertSourceFilePath` sandbox & product-dir exclusion (403) + `.md` validation (422)
   * 2) Existence check (404) & size limit `<= 10 MB` (413)
   * 3) Read-only `sha256` calculation (NEVER copies or mutates source file)
   * 4) Idempotent registration in `ontology/sources.yaml` via `CommandService`
   */
  private async upsertSingleSourceDocument(relativePath: string): Promise<SourceDocument> {
    const { absPath, relPath } = assertSourceFilePath(this.libraryRealDir, relativePath, {
      requireMarkdown: true,
    });

    if (!fs.existsSync(absPath)) {
      throw new CheesesError(404, "NOT_FOUND", `未找到原始文档 "${relPath}"。`, {
        details: [{ file: relPath, field: "relative_path", message: "文件不存在" }],
        remediation: "请确认该 Markdown 文件存在于知识库目录中。",
      });
    }

    const stat = fs.statSync(absPath);
    if (!stat.isFile()) {
      throw new CheesesError(422, "VALIDATION_ERROR", `目标路径 "${relPath}" 不是普通文件。`, {
        details: [{ file: relPath, field: "relative_path", message: "仅支持登记普通文件" }],
      });
    }

    if (stat.size > MAX_SOURCE_FILE_BYTES) {
      throw new CheesesError(
        413,
        "PAYLOAD_TOO_LARGE",
        `原始文档 "${relPath}" 体积超过 10 MB 上限，无法登记。`,
        {
          details: [
            {
              file: relPath,
              field: "relative_path",
              message: `文件大小 ${stat.size} 字节超过上限 ${MAX_SOURCE_FILE_BYTES} 字节`,
            },
          ],
          remediation: "请拆分大文件至 10 MB 以内后再尝试登记。",
        },
      );
    }

    const rawMarkdown = fs.readFileSync(absPath, "utf8");
    const contentHash = sha256Hex(rawMarkdown);
    const title = extractDocumentTitle(rawMarkdown, relPath);
    const now = new Date().toISOString();

    const existingRuntime = this.store.getDocumentByRelPath(relPath);
    let entry: SourceDocumentEntry;
    let status: "synced" | "drifted";

    if (existingRuntime) {
      const prev = existingRuntime.document;
      status = contentHash === prev.acknowledged_hash ? "synced" : "drifted";
      entry = {
        id: prev.id,
        relative_path: relPath,
        title,
        acknowledged_hash: prev.acknowledged_hash,
        ingested_at: prev.ingested_at,
        acknowledged_at: prev.acknowledged_at,
        last_scanned_at: now,
      };
    } else {
      const movedSourceEntry = this.findMissingSourceByContentHash(contentHash, relPath);
      if (movedSourceEntry) {
        status = contentHash === movedSourceEntry.acknowledged_hash ? "synced" : "drifted";
        entry = {
          id: movedSourceEntry.id,
          relative_path: relPath,
          title,
          acknowledged_hash: movedSourceEntry.acknowledged_hash,
          ingested_at: movedSourceEntry.ingested_at,
          acknowledged_at: movedSourceEntry.acknowledged_at,
          last_scanned_at: now,
        };
      } else {
        status = "synced";
        entry = {
          id: crypto.randomUUID(),
          relative_path: relPath,
          title,
          acknowledged_hash: contentHash,
          ingested_at: now,
          acknowledged_at: now,
          last_scanned_at: now,
        };
      }
    }

    return this.command.upsertSourceDocument(entry, {
      content_hash: contentHash,
      status,
      content_markdown: rawMarkdown,
      wikilinks: [],
    });
  }

  /**
   * Finds a missing entry in `sources.yaml` (whose recorded path no longer exists on disk)
   * matching an identical content hash, preferring an exact basename match when moving folders.
   */
  private findMissingSourceByContentHash(
    contentHash: string,
    newRelPath: string,
  ): SourceDocumentEntry | undefined {
    const loaded = loadSourcesFile(this.libraryRealDir);
    if (!loaded.exists) {
      return undefined;
    }

    const candidates: SourceDocumentEntry[] = [];
    for (const doc of loaded.file.documents) {
      if (doc.relative_path === newRelPath) {
        continue;
      }
      let oldAbs: string;
      try {
        oldAbs = assertPathInSandbox(this.libraryRealDir, doc.relative_path);
      } catch {
        continue;
      }
      if (fs.existsSync(oldAbs)) {
        continue;
      }
      const inMemoryDoc = this.store.getDocumentById(doc.id);
      if (
        doc.acknowledged_hash === contentHash ||
        inMemoryDoc?.document.content_hash === contentHash
      ) {
        candidates.push(doc);
      }
    }

    if (candidates.length === 0) {
      return undefined;
    }

    const targetBase = path.basename(newRelPath);
    const sameBase = candidates.find((c) => path.basename(c.relative_path) === targetBase);
    return sameBase ?? candidates[0];
  }

  /**
   * Registers a single existing `.md` source file in place (zero copy) and refreshes AST discovery.
   */
  async registerAndScanDocument(relativePath: string): Promise<RegisterDocumentResponse> {
    const previousPendingKeys = new Set(this.store.pendingConcepts.keys());

    const document = await this.upsertSingleSourceDocument(relativePath);
    this.refreshDiscoveryForAllActiveDocuments();

    let newlyDiscoveredPendingCount = 0;
    for (const key of this.store.pendingConcepts.keys()) {
      if (!previousPendingKeys.has(key)) {
        newlyDiscoveredPendingCount++;
      }
    }

    return {
      document,
      newly_discovered_pending_count: newlyDiscoveredPendingCount,
    };
  }

  /**
   * Recursively collects all eligible `.md` source files outside excluded/hidden directories,
   * gracefully skipping non-`.md` files, unsafe symlinks, and files exceeding 10 MB.
   */
  private walkEligibleSourceFiles(): {
    eligibleRelPaths: string[];
    skipped: SkippedScanFile[];
  } {
    const eligibleRelPaths: string[] = [];
    const skipped: SkippedScanFile[] = [];

    const walkDir = (currentAbsDir: string): void => {
      const entries = fs
        .readdirSync(currentAbsDir, { withFileTypes: true })
        .sort((a, b) => a.name.localeCompare(b.name));

      for (const entry of entries) {
        const childAbs = path.join(currentAbsDir, entry.name);
        let relPath: string;
        try {
          relPath = toSafeRelativePath(this.libraryRealDir, childAbs);
        } catch {
          skipped.push({ relative_path: entry.name, reason: "excluded_or_unsafe" });
          continue;
        }

        if (isExcludedSourceRelPath(relPath)) {
          continue;
        }

        if (entry.isDirectory()) {
          walkDir(childAbs);
          continue;
        }

        let targetAbs: string;
        try {
          targetAbs = assertPathInSandbox(this.libraryRealDir, relPath);
        } catch {
          skipped.push({ relative_path: relPath, reason: "excluded_or_unsafe" });
          continue;
        }

        const safeRel = toSafeRelativePath(this.libraryRealDir, targetAbs);
        if (isExcludedSourceRelPath(safeRel)) {
          skipped.push({ relative_path: relPath, reason: "excluded_or_unsafe" });
          continue;
        }

        let stat: fs.Stats;
        try {
          stat = fs.statSync(targetAbs);
        } catch {
          skipped.push({ relative_path: relPath, reason: "excluded_or_unsafe" });
          continue;
        }

        if (stat.isDirectory()) {
          // Only recurse non-symlink directories (already handled above) to avoid symlink cycles
          continue;
        }

        if (!stat.isFile()) {
          continue;
        }

        if (!safeRel.toLowerCase().endsWith(".md")) {
          skipped.push({ relative_path: safeRel, reason: "non_markdown" });
          continue;
        }

        if (stat.size > MAX_SOURCE_FILE_BYTES) {
          skipped.push({ relative_path: safeRel, reason: "too_large" });
          continue;
        }

        eligibleRelPaths.push(safeRel);
      }
    };

    walkDir(this.libraryRealDir);
    return { eligibleRelPaths, skipped };
  }

  /**
   * Full library scan (`POST /api/library/scan`):
   * 1) Reloads all truth files & concepts (including `invalid`), cascade-cleaning dangling relations via Command
   * 2) Evicts missing documents from `ontology/sources.yaml` via Command
   * 3) Scans all non-product `.md` files (reusing `upsertSingleSourceDocument`), skipping non-md & >10MB
   * 4) Refreshes AST wikilink discovery for all active documents (filtering `decisions.yaml`)
   */
  /**
   * Full library scan (`POST /api/library/scan`):
   * Executes end-to-end inside `CommandService.runExclusive(...)` serial queue so scans never
   * interleave with concept/relation writes or concurrent scans, and commits all source changes
   * via a single atomic `ontology/sources.yaml` batch replacement.
   */
  async scanLibrary(): Promise<ScanLibraryResponse> {
    return this.command.runExclusive(async (ctx) => {
      const previousDocHashes = new Map<string, string>();
      for (const [id, runtimeDoc] of this.store.documentsById) {
        previousDocHashes.set(id, runtimeDoc.document.content_hash);
      }

      const rebuildResult = await this.store.rebuildFromDisk({
        cleanDanglingRelations: (danglingIds) => ctx.cleanDanglingRelations(danglingIds),
      });

      if (rebuildResult.load_error) {
        throw new CheesesError(422, "VALIDATION_ERROR", rebuildResult.load_error);
      }

      const { eligibleRelPaths } = this.walkEligibleSourceFiles();
      const handledRelPaths = new Set<string>();
      const autoMovedDocs: AutoMovedDocument[] = [];
      const batchUpserts: SourceDocumentBatchUpsert[] = [];
      let remainingMissingIds = [...rebuildResult.missing_document_ids];
      const scanNow = new Date().toISOString();

      // Before evicting missing documents, detect moved/renamed files with identical content hash
      // so document UUID, decisions.yaml rejections, and certified concept evidence stay intact.
      if (remainingMissingIds.length > 0) {
        const sourcesLoaded = loadSourcesFile(this.libraryRealDir);
        const missingIdSet = new Set(remainingMissingIds);
        const missingEntries = sourcesLoaded.exists
          ? sourcesLoaded.file.documents.filter((entry) => missingIdSet.has(entry.id))
          : [];

        const unregisteredDiskFiles: Array<{
          readonly relPath: string;
          readonly rawMarkdown: string;
          readonly contentHash: string;
        }> = [];
        for (const relPath of eligibleRelPaths) {
          if (this.store.getDocumentByRelPath(relPath)) {
            continue;
          }
          const absPath = assertPathInSandbox(this.libraryRealDir, relPath);
          const rawMarkdown = fs.readFileSync(absPath, "utf8");
          unregisteredDiskFiles.push({
            relPath,
            rawMarkdown,
            contentHash: sha256Hex(rawMarkdown),
          });
        }

        const claimedDiskPaths = new Set<string>();
        const matchedPairs = new Map<
          string,
          {
            readonly entry: SourceDocumentEntry;
            readonly diskFile: (typeof unregisteredDiskFiles)[number];
          }
        >();

        const matchesHash = (entry: SourceDocumentEntry, diskHash: string): boolean => {
          if (diskHash === entry.acknowledged_hash) {
            return true;
          }
          const prevHash = previousDocHashes.get(entry.id);
          return prevHash !== undefined && diskHash === prevHash;
        };

        // Pass 1: exact basename + content hash match (moving file to another directory)
        for (const entry of missingEntries) {
          const oldBase = path.basename(entry.relative_path);
          const found = unregisteredDiskFiles.find(
            (f) =>
              !claimedDiskPaths.has(f.relPath) &&
              path.basename(f.relPath) === oldBase &&
              matchesHash(entry, f.contentHash),
          );
          if (found) {
            claimedDiskPaths.add(found.relPath);
            matchedPairs.set(entry.id, { entry, diskFile: found });
          }
        }

        // Pass 2: content hash match regardless of filename (file renamed with unchanged content)
        for (const entry of missingEntries) {
          if (matchedPairs.has(entry.id)) {
            continue;
          }
          const found = unregisteredDiskFiles.find(
            (f) => !claimedDiskPaths.has(f.relPath) && matchesHash(entry, f.contentHash),
          );
          if (found) {
            claimedDiskPaths.add(found.relPath);
            matchedPairs.set(entry.id, { entry, diskFile: found });
          }
        }

        if (matchedPairs.size > 0) {
          for (const { entry, diskFile } of matchedPairs.values()) {
            const status = diskFile.contentHash === entry.acknowledged_hash ? "synced" : "drifted";
            const title = extractDocumentTitle(diskFile.rawMarkdown, diskFile.relPath);
            batchUpserts.push({
              entry: {
                id: entry.id,
                relative_path: diskFile.relPath,
                title,
                acknowledged_hash: entry.acknowledged_hash,
                ingested_at: entry.ingested_at,
                acknowledged_at: entry.acknowledged_at,
                last_scanned_at: scanNow,
              },
              runtimeInfo: {
                content_hash: diskFile.contentHash,
                status,
                content_markdown: diskFile.rawMarkdown,
                wikilinks: [],
              },
            });
            autoMovedDocs.push({
              from_path: entry.relative_path,
              to_path: diskFile.relPath,
            });
            handledRelPaths.add(diskFile.relPath);
          }
          remainingMissingIds = remainingMissingIds.filter((id) => !matchedPairs.has(id));
        }
      }

      const scannedRelPathSet = new Set<string>(handledRelPaths);

      for (const relPath of eligibleRelPaths) {
        if (handledRelPaths.has(relPath)) {
          continue;
        }
        const { absPath, relPath: safeRelPath } = assertSourceFilePath(
          this.libraryRealDir,
          relPath,
          { requireMarkdown: true },
        );
        const rawMarkdown = fs.readFileSync(absPath, "utf8");
        const contentHash = sha256Hex(rawMarkdown);
        const title = extractDocumentTitle(rawMarkdown, safeRelPath);
        const existingRuntime = this.store.getDocumentByRelPath(safeRelPath);

        if (existingRuntime) {
          const prev = existingRuntime.document;
          const status = contentHash === prev.acknowledged_hash ? "synced" : "drifted";
          batchUpserts.push({
            entry: {
              id: prev.id,
              relative_path: safeRelPath,
              title,
              acknowledged_hash: prev.acknowledged_hash,
              ingested_at: prev.ingested_at,
              acknowledged_at: prev.acknowledged_at,
              last_scanned_at: scanNow,
            },
            runtimeInfo: {
              content_hash: contentHash,
              status,
              content_markdown: rawMarkdown,
              wikilinks: [],
            },
          });
        } else {
          batchUpserts.push({
            entry: {
              id: crypto.randomUUID(),
              relative_path: safeRelPath,
              title,
              acknowledged_hash: contentHash,
              ingested_at: scanNow,
              acknowledged_at: scanNow,
              last_scanned_at: scanNow,
            },
            runtimeInfo: {
              content_hash: contentHash,
              status: "synced",
              content_markdown: rawMarkdown,
              wikilinks: [],
            },
          });
        }
        scannedRelPathSet.add(safeRelPath);
      }

      // Single atomic write of ontology/sources.yaml for the entire scan
      const { removedPaths: autoRemovedDocs } = await ctx.syncSourcesBatch({
        upserts: batchUpserts,
        removeIds: remainingMissingIds,
      });

      this.refreshDiscoveryForAllActiveDocuments();
      this.store.setLastScannedAt(scanNow);

      const activeDocs = this.store.listDocuments();
      const driftedCount = activeDocs.filter((d) => d.document.status === "drifted").length;

      const invalidConcepts: InvalidConceptSummary[] = [];
      for (const rec of this.store.conceptsById.values()) {
        if (rec.concept.format_status === "invalid" && rec.format_error) {
          invalidConcepts.push({
            id: rec.concept.id,
            note_path: rec.concept.note_path,
            name: rec.concept.name,
            error: rec.format_error,
          });
        }
      }
      invalidConcepts.sort((a, b) => a.note_path.localeCompare(b.note_path));

      return {
        scanned_docs: scannedRelPathSet.size,
        drifted_count: driftedCount,
        auto_removed_docs: autoRemovedDocs,
        auto_removed_concepts: rebuildResult.auto_removed_concepts,
        auto_moved_docs: autoMovedDocs,
        auto_cleaned_relations: rebuildResult.auto_cleaned_relations,
        invalid_concepts: invalidConcepts,
        pending_count: this.store.pendingConcepts.size,
      };
    });
  }

  /**
   * Acknowledges drift on a source document (`POST /api/documents/:id/acknowledge`):
   * updates `acknowledged_hash` to current disk sha256 (`drifted -> synced`).
   */
  async acknowledgeDocument(id: string): Promise<AcknowledgeDocumentResponse> {
    const runtimeDoc = this.store.getDocumentById(id);
    if (!runtimeDoc) {
      throw new CheesesError(404, "NOT_FOUND", `未找到原始文档 "${id}"。`);
    }

    const absPath = assertPathInSandbox(this.libraryRealDir, runtimeDoc.document.relative_path);
    if (!fs.existsSync(absPath)) {
      throw new CheesesError(
        404,
        "NOT_FOUND",
        `原始文档 "${runtimeDoc.document.relative_path}" 已在磁盘上不存在。`,
        {
          remediation: "请点击「扫描目录」自动清退已缺失文档。",
        },
      );
    }

    const stat = fs.statSync(absPath);
    if (stat.size > MAX_SOURCE_FILE_BYTES) {
      throw new CheesesError(
        413,
        "PAYLOAD_TOO_LARGE",
        `原始文档 "${runtimeDoc.document.relative_path}" 体积超过 10 MB 上限。`,
      );
    }

    const rawMarkdown = fs.readFileSync(absPath, "utf8");
    const currentHash = sha256Hex(rawMarkdown);
    const updatedDoc = await this.command.acknowledgeSourceDocument(id, currentHash);

    this.store.setRuntimeDocument({
      document: updatedDoc,
      content_markdown: rawMarkdown,
      wikilinks: runtimeDoc.wikilinks,
    });
    this.refreshDiscoveryForAllActiveDocuments();

    return { document: updatedDoc };
  }

  listDocuments(query?: ListDocumentsQuery): ListDocumentsResponse {
    const driftedOnly = query?.drifted_only === true || query?.drifted_only === "true";
    const allDocs = this.store.listDocuments();
    const driftedCount = allDocs.filter((d) => d.document.status === "drifted").length;

    const filteredDocs = this.store.listDocuments({
      drifted_only: driftedOnly,
      q: query?.q,
    });

    // Build per-document certified concept & pending concept sets
    const certifiedByDocId = new Map<string, Set<string>>();
    for (const rec of this.store.conceptsById.values()) {
      if (rec.concept.certification !== "certified" || rec.concept.format_status !== "valid") {
        continue;
      }
      for (const ev of rec.concept.evidence) {
        let set = certifiedByDocId.get(ev.document_id);
        if (!set) {
          set = new Set<string>();
          certifiedByDocId.set(ev.document_id, set);
        }
        set.add(rec.concept.id);
      }
    }

    const pendingByDocId = new Map<string, Set<string>>();
    for (const pending of this.store.pendingConcepts.values()) {
      for (const ev of pending.evidence) {
        let set = pendingByDocId.get(ev.document_id);
        if (!set) {
          set = new Set<string>();
          pendingByDocId.set(ev.document_id, set);
        }
        set.add(pending.pending_key);
      }
    }

    const certifiedConcepts = this.listValidCertifiedConcepts();
    const decisions = this.store.getDecisions();

    const items: DocumentListItem[] = filteredDocs.map((runtimeDoc) => {
      const doc = runtimeDoc.document;
      const certifiedSet = new Set<string>(certifiedByDocId.get(doc.id) ?? []);
      const pendingSet = new Set<string>(pendingByDocId.get(doc.id) ?? []);

      if (runtimeDoc.content_markdown !== undefined && runtimeDoc.wikilinks.length > 0) {
        const discovered = this.discoverer
          .discover({
            documents: [{ document: doc, content_markdown: runtimeDoc.content_markdown }],
            certifiedConcepts,
            decisions,
          })
          .documents.get(doc.id);
        if (discovered) {
          for (const mention of discovered.mentioned_concepts) {
            if (mention.kind === "certified" && mention.id) {
              certifiedSet.add(mention.id);
            } else if (mention.kind === "pending" && mention.pending_key) {
              pendingSet.add(mention.pending_key);
            }
          }
        }
      }

      return {
        ...doc,
        concepts_count: certifiedSet.size,
        pending_count: pendingSet.size,
      };
    });

    const tree = buildDocumentTree(filteredDocs);

    return {
      items,
      tree,
      total: allDocs.length,
      drifted_count: driftedCount,
    };
  }

  getDocumentDetail(id: string): DocumentDetailResponse {
    const runtimeDoc = this.store.getDocumentById(id);
    if (!runtimeDoc) {
      throw new CheesesError(404, "NOT_FOUND", `未找到原始文档 "${id}"。`);
    }

    let contentMarkdown = runtimeDoc.content_markdown;
    if (contentMarkdown === undefined) {
      const absPath = assertPathInSandbox(this.libraryRealDir, runtimeDoc.document.relative_path);
      if (fs.existsSync(absPath)) {
        contentMarkdown = fs.readFileSync(absPath, "utf8");
      } else {
        contentMarkdown = "";
      }
    }

    const certifiedConcepts = this.listValidCertifiedConcepts();
    const discovered = this.discoverer
      .discover({
        documents: [{ document: runtimeDoc.document, content_markdown: contentMarkdown }],
        certifiedConcepts,
        decisions: this.store.getDecisions(),
      })
      .documents.get(runtimeDoc.document.id);

    const mergedMentions: DocumentMentionedConcept[] = (discovered?.mentioned_concepts ?? []).map(
      (item) => ({
        ...item,
        match_source: "wikilink" as const,
      }),
    );
    const certifiedMentionById = new Map<string, DocumentMentionedConcept>();
    for (const mention of mergedMentions) {
      if (mention.kind === "certified" && mention.id) {
        certifiedMentionById.set(mention.id, mention);
      }
    }

    // Also include certified concepts linked to this document via explicit evidence[]
    // (e.g. created via text selection in Document View without modifying the source .md file)
    for (const concept of certifiedConcepts) {
      const matchingEvidences = concept.evidence.filter(
        (ev) => ev.document_id === runtimeDoc.document.id,
      );
      if (matchingEvidences.length === 0) continue;

      const parsedLines = matchingEvidences
        .map((ev) => {
          const m = /^L?(\d+)$/i.exec(ev.locator.trim());
          return m?.[1] ? Number.parseInt(m[1], 10) : null;
        })
        .filter((n): n is number => typeof n === "number" && Number.isFinite(n) && n > 0);

      const existing = certifiedMentionById.get(concept.id);
      if (existing) {
        const lineSet = new Set<number>([...(existing.lines ?? []), ...parsedLines]);
        existing.lines = [...lineSet].sort((a, b) => a - b);
        const evLineSet = new Set<number>([...(existing.evidence_lines ?? []), ...parsedLines]);
        existing.evidence_lines = [...evLineSet].sort((a, b) => a - b);
        const targetSet = new Set<string>([
          ...(existing.matched_targets ?? []),
          concept.name,
          ...concept.aliases,
        ]);
        existing.matched_targets = [...targetSet];
      } else {
        const firstEv = matchingEvidences[0]!;
        const sortedLines = [...new Set(parsedLines)].sort((a, b) => a - b);
        const targets = [...new Set([concept.name, ...concept.aliases].filter(Boolean))];
        mergedMentions.push({
          kind: "certified",
          id: concept.id,
          name: concept.name,
          locator: firstEv.locator,
          excerpt: firstEv.excerpt,
          lines: sortedLines.length > 0 ? sortedLines : undefined,
          matched_targets: targets,
          match_source: "evidence",
          evidence_lines: sortedLines.length > 0 ? sortedLines : undefined,
        });
      }
    }

    return {
      document: runtimeDoc.document,
      content_markdown: contentMarkdown,
      wikilinks: discovered?.wikilinks ?? runtimeDoc.wikilinks,
      mentioned_concepts: mergedMentions,
      source_tags: extractSourceTags(contentMarkdown),
    };
  }
}
