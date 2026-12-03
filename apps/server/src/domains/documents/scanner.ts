import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import {
  CheesesError,
  type Concept,
  MAX_SOURCE_FILE_BYTES,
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
import type { CommandService } from "../../core/command.js";
import { loadSourcesFile, sha256Hex } from "../../core/loader-truth.js";
import type { ReadModelStore } from "../../core/read-model.js";
import type { DiscovererPort } from "../discovery/types.js";

/**
 * Scanning kernel of the documents domain: single-file upsert, eligible-file walk,
 * content-hash move tracking, and the AST discovery refresh. All disk access stays
 * read-only (writes go exclusively through `CommandService`).
 */

export interface SkippedScanFile {
  readonly relative_path: string;
  readonly reason: "non_markdown" | "too_large" | "excluded_or_unsafe";
}

export function extractDocumentTitle(markdown: string, relPath: string): string {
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

export function listValidCertifiedConcepts(store: ReadModelStore): Concept[] {
  const out: Concept[] = [];
  for (const rec of store.conceptsById.values()) {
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
export function refreshDiscoveryForAllActiveDocuments(
  libraryRealDir: string,
  store: ReadModelStore,
  discoverer: DiscovererPort,
): void {
  const activeDocs = store.listDocuments();
  const discoverInputs = activeDocs.map((runtimeDoc) => {
    let markdown = runtimeDoc.content_markdown;
    if (markdown === undefined) {
      const absPath = assertPathInSandbox(libraryRealDir, runtimeDoc.document.relative_path);
      markdown = fs.existsSync(absPath) ? fs.readFileSync(absPath, "utf8") : "";
    }
    return {
      document: runtimeDoc.document,
      content_markdown: markdown,
    };
  });

  const output = discoverer.discover({
    documents: discoverInputs,
    certifiedConcepts: listValidCertifiedConcepts(store),
    decisions: store.getDecisions(),
  });

  for (const input of discoverInputs) {
    const discovered = output.documents.get(input.document.id);
    store.setRuntimeDocument({
      document: input.document,
      content_markdown: input.content_markdown,
      wikilinks: discovered?.wikilinks ?? [],
    });
  }

  store.setPendingConcepts(output.pendingConcepts);
}

/**
 * Shared atomic capability used by both `POST /api/documents/register` and `POST /api/library/scan`:
 * 1) `assertSourceFilePath` sandbox & product-dir exclusion (403) + `.md` validation (422)
 * 2) Existence check (404) & size limit `<= 10 MB` (413)
 * 3) Read-only `sha256` calculation (NEVER copies or mutates source file)
 * 4) Idempotent registration in `ontology/sources.yaml` via `CommandService`
 */
export async function upsertSingleSourceDocument(
  libraryRealDir: string,
  store: ReadModelStore,
  command: CommandService,
  relativePath: string,
): Promise<SourceDocument> {
  const { absPath, relPath } = assertSourceFilePath(libraryRealDir, relativePath, {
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

  const existingRuntime = store.getDocumentByRelPath(relPath);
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
    const movedSourceEntry = findMissingSourceByContentHash(
      libraryRealDir,
      store,
      contentHash,
      relPath,
    );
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

  return command.upsertSourceDocument(entry, {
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
export function findMissingSourceByContentHash(
  libraryRealDir: string,
  store: ReadModelStore,
  contentHash: string,
  newRelPath: string,
): SourceDocumentEntry | undefined {
  const loaded = loadSourcesFile(libraryRealDir);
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
      oldAbs = assertPathInSandbox(libraryRealDir, doc.relative_path);
    } catch {
      continue;
    }
    if (fs.existsSync(oldAbs)) {
      continue;
    }
    const inMemoryDoc = store.getDocumentById(doc.id);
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
 * Recursively collects all eligible `.md` source files outside excluded/hidden directories,
 * gracefully skipping non-`.md` files, unsafe symlinks, and files exceeding 10 MB.
 */
export function walkEligibleSourceFiles(libraryRealDir: string): {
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
        relPath = toSafeRelativePath(libraryRealDir, childAbs);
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
        targetAbs = assertPathInSandbox(libraryRealDir, relPath);
      } catch {
        skipped.push({ relative_path: relPath, reason: "excluded_or_unsafe" });
        continue;
      }

      const safeRel = toSafeRelativePath(libraryRealDir, targetAbs);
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

  walkDir(libraryRealDir);
  return { eligibleRelPaths, skipped };
}
