import fs from "node:fs";
import path from "node:path";
import {
  type Concept,
  type IgnorePathEntry,
  MAX_SOURCE_FILE_BYTES,
  isCertifiedValidConcept,
} from "@cheeses/shared";
import {
  assertPathInSandbox,
  isExcludedSourceRelPath,
  toSafeRelativePath,
} from "../../boot/sandbox.js";
import { splitMarkdownFrontmatter } from "../../core/block-patcher.js";
import { isBlacklistedRelPath } from "../../core/ignore-paths.js";
import type { ReadModelStore } from "../../core/read-model.js";
import type { DiscovererPort } from "../discovery/index.js";
import { createDocumentLinkTargetPredicate } from "./document-link-predicate.js";

/**
 * Scanning kernel of the documents domain: eligible-file walk (with user blacklist),
 * content-hash move tracking, and the AST discovery refresh. All disk access stays
 * read-only (writes go exclusively through `CommandService`).
 */

export interface SkippedScanFile {
  readonly relative_path: string;
  readonly reason: "non_markdown" | "too_large" | "excluded_or_unsafe" | "blacklisted";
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
    if (isCertifiedValidConcept(rec.concept)) {
      out.push(rec.concept);
    }
  }
  return out;
}

/**
 * Re-runs read-only AST discovery across all active documents currently loaded in the store,
 * updating each document's wikilinks and replacing `store.pendingConcepts` while respecting
 * `decisions.yaml` permanent rejection fingerprints.
 *
 * ADR-039 三维正交（AC-R1-05）：黑名单文档被完全跳过——不进发现输入、不产 wikilinks、
 * 不产 pending（防止拉黑目录里的新 `[[双链]]` 产生待确认），运行时记录原样保留。
 * ADR-071 ②：用户排除目录（`ontology.yaml#ignore_paths`）与系统黑名单同口径——发现输入
 * 实时叠加前缀判定（对齐 tree.ts AC-R1-05 窗口期红线），已排除目录的 `[[双链]]` 不再
 * 生成待确认候选（存量 wikilink 行由 `setPendingConcepts` 的 PRUNE 语义随之清退）。
 */
export function refreshDiscoveryForAllActiveDocuments(
  libraryRealDir: string,
  store: ReadModelStore,
  discoverer: DiscovererPort,
): void {
  const ignorePaths = store.getOntology().ignore_paths;
  const activeDocs = store.listDocuments();
  const discoverInputs: Array<{ runtimeDoc: (typeof activeDocs)[number]; markdown: string }> = [];
  for (const runtimeDoc of activeDocs) {
    if (
      runtimeDoc.document.excluded_by_blacklist ||
      isBlacklistedRelPath(runtimeDoc.document.relative_path, ignorePaths)
    ) {
      continue;
    }
    let markdown = runtimeDoc.content_markdown;
    if (markdown === undefined) {
      const absPath = assertPathInSandbox(libraryRealDir, runtimeDoc.document.relative_path);
      markdown = fs.existsSync(absPath) ? fs.readFileSync(absPath, "utf8") : "";
    }
    discoverInputs.push({ runtimeDoc, markdown });
  }

  const output = discoverer.discover({
    documents: discoverInputs.map(({ runtimeDoc, markdown }) => ({
      document: runtimeDoc.document,
      content_markdown: markdown,
    })),
    certifiedConcepts: listValidCertifiedConcepts(store),
    decisions: store.getDecisions(),
    isDocumentLinkTarget: createDocumentLinkTargetPredicate(store),
  });

  // wikilinks 仅驻留内存读模型、不落 SQLite 派生表；就地刷新内存映射避免对千篇未变文档重复触发 FTS5 事务写（F8）。
  for (const { runtimeDoc, markdown } of discoverInputs) {
    const discovered = output.documents.get(runtimeDoc.document.id);
    store.documentsById.set(runtimeDoc.document.id, {
      ...runtimeDoc,
      content_markdown: markdown,
      wikilinks: discovered?.wikilinks ?? [],
    });
  }

  store.setPendingConcepts(output.pendingConcepts);
}

/**
 * Recursively collects all eligible `.md` source files outside excluded/hidden directories,
 * gracefully skipping non-`.md` files, unsafe symlinks, and files exceeding 10 MB.
 * ADR-039（EC-05 叠加黑名单）：命中 `ignore_paths` 的子目录整枝剪除不入 eligible，
 * 单独归入 `blacklistedRelPaths`（供扫描核验收发明 Documents 的同哈希改名冻结追踪）。
 */
export function walkEligibleSourceFiles(
  libraryRealDir: string,
  ignorePaths: readonly IgnorePathEntry[] = [],
): {
  eligibleRelPaths: string[];
  blacklistedRelPaths: string[];
  skipped: SkippedScanFile[];
  catalogComplete: boolean;
} {
  const eligibleRelPaths: string[] = [];
  const blacklistedRelPaths: string[] = [];
  const skipped: SkippedScanFile[] = [];
  let catalogComplete = true;

  const walkDir = (currentAbsDir: string): void => {
    let entries: fs.Dirent[];
    try {
      entries = fs
        .readdirSync(currentAbsDir, { withFileTypes: true })
        .sort((a, b) => a.name.localeCompare(b.name));
    } catch {
      catalogComplete = false;
      return;
    }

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

      // EC-05：用户黑名单目录整枝剪除（目录前缀命中任一 ignore_path 即不再深入），
      // 但递归收集其下 .md 身份供同哈希改名冻结追踪（绝不入池）。
      if (isBlacklistedRelPath(relPath, ignorePaths)) {
        if (entry.isDirectory()) {
          collectBlacklistedTree(childAbs, relPath);
        } else {
          collectBlacklistedFile(childAbs, relPath);
        }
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

  /**
   * Registers an existing `.md` file that lives under a blacklisted prefix (read-only:
   * only its identity is needed for move/freeze tracking; escaping symlinks & oversized
   * files are skipped safely so a bad link inside a blacklisted dir never DoSes scans).
   */
  const collectBlacklistedFile = (_absPath: string, relPath: string): void => {
    let targetAbs: string;
    try {
      targetAbs = assertPathInSandbox(libraryRealDir, relPath);
    } catch {
      skipped.push({ relative_path: relPath, reason: "excluded_or_unsafe" });
      return;
    }
    const safeRel = toSafeRelativePath(libraryRealDir, targetAbs);
    if (isExcludedSourceRelPath(safeRel)) {
      skipped.push({ relative_path: relPath, reason: "excluded_or_unsafe" });
      return;
    }
    let stat: fs.Stats;
    try {
      stat = fs.statSync(targetAbs);
    } catch {
      return;
    }
    if (!stat.isFile() || !safeRel.toLowerCase().endsWith(".md")) {
      return;
    }
    if (stat.size > MAX_SOURCE_FILE_BYTES) {
      skipped.push({ relative_path: safeRel, reason: "too_large" });
      return;
    }
    skipped.push({ relative_path: safeRel, reason: "blacklisted" });
    blacklistedRelPaths.push(safeRel);
  };

  /** Recursively collects `.md` identities under a blacklisted directory (no descent into hidden subdirs). */
  const collectBlacklistedTree = (absDir: string, dirRelPath: string): void => {
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(absDir, { withFileTypes: true });
    } catch {
      catalogComplete = false;
      return;
    }
    for (const entry of entries) {
      const childAbs = path.join(absDir, entry.name);
      const childRel = `${dirRelPath}/${entry.name}`;
      if (isExcludedSourceRelPath(childRel)) {
        continue;
      }
      if (entry.isDirectory()) {
        collectBlacklistedTree(childAbs, childRel);
      } else {
        collectBlacklistedFile(childAbs, childRel);
      }
    }
  };

  walkDir(libraryRealDir);
  return { eligibleRelPaths, blacklistedRelPaths, skipped, catalogComplete };
}
