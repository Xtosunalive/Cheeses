import fs from "node:fs";
import { isDeepStrictEqual } from "node:util";
import type { Evidence } from "@cheeses/shared";
import { isMap, isSeq, parseDocument } from "yaml";
import { assertPathInSandbox } from "../boot/sandbox.js";
import { splitMarkdownFrontmatter } from "./block-patcher.js";
import { recordConceptEvidencePathSyncTx } from "./command-audit.js";
import type { CommandKernel } from "./command.js";
import {
  alignEvidencePaths,
  hasStaleEvidencePath,
  realignPendingEvidencePaths,
} from "./evidence-paths.js";
import { parseConceptFile } from "./loader-concepts.js";
import { sha256Hex } from "./loader-truth.js";
import type { ReadModelStore } from "./read-model.js";

/**
 * 概念页真身的证据路径保鲜（#76）：证据以 `document_id` 关联，`relative_path` 只是写入当时的
 * 路径快照。写入时对齐见 `evidence-paths.ts`；本模块负责扫描对账——应用得知文档新路径的
 * 那一轮扫描，就把概念页里仍可解析到活文档的过期路径定点回写。
 */

const RELATIVE_PATH_LINE = /^\s*relative_path\s*:/;

function splitLinesKeepEnds(text: string): string[] {
  return text.match(/[^\r\n]*(?:\r\n|\n)|[^\r\n]+$/g) ?? [];
}

/** 行级守卫：前后逐行比对，只有 `relative_path` 行可以不同，且不同的行数恰为预期值。 */
function onlyRelativePathLinesChanged(
  before: string,
  after: string,
  expectedChanges: number,
): boolean {
  const beforeLines = splitLinesKeepEnds(before);
  const afterLines = splitLinesKeepEnds(after);
  if (beforeLines.length !== afterLines.length) return false;
  let changed = 0;
  for (const [index, line] of beforeLines.entries()) {
    const nextLine = afterLines[index] ?? "";
    if (line === nextLine) continue;
    if (!RELATIVE_PATH_LINE.test(line) || !RELATIVE_PATH_LINE.test(nextLine)) return false;
    changed += 1;
  }
  return changed === expectedChanges;
}

/**
 * 概念页证据路径定点补丁：只改 frontmatter `evidence[].relative_path` 的值，其余字节
 * （正文、注释、键序、引号风格、行尾）逐字节不变。无法逐行定位时返回 `null`（如流式写法
 * `evidence: [{…}]` 会被 YAML 库展开重排），调用方保持原文件不动、留待下次保存该概念时对齐。
 */
export function patchConceptEvidencePaths(
  raw: string,
  nextEvidence: readonly Evidence[],
): string | null {
  const split = splitMarkdownFrontmatter(raw);
  if (!split.hasFrontmatter) return null;
  const doc = parseDocument(split.frontmatterRaw, { uniqueKeys: true });
  const evidenceNode = doc.getIn(["evidence"], true);
  if (!isSeq(evidenceNode) || evidenceNode.items.length !== nextEvidence.length) return null;

  const before = doc.toJS({ maxAliasCount: 0 }) as { evidence: Array<{ relative_path: string }> };
  const expected = structuredClone(before);
  let changed = 0;
  for (const [index, item] of evidenceNode.items.entries()) {
    if (!isMap(item)) return null;
    const nextPath = nextEvidence[index]!.relative_path;
    const currentPath = item.get("relative_path");
    if (currentPath === nextPath) continue;
    item.set("relative_path", nextPath);
    expected.evidence[index]!.relative_path = nextPath;
    changed += 1;
  }
  if (changed === 0) return raw;

  const patchedFrontmatter = doc.toString().replace(/\r?\n/g, split.eol);
  if (!onlyRelativePathLinesChanged(split.frontmatterRaw, patchedFrontmatter, changed)) {
    return null;
  }
  // 语义守卫：除目标路径外，frontmatter 的语义内容不得有任何变化
  if (!isDeepStrictEqual(doc.toJS({ maxAliasCount: 0 }), expected)) return null;

  const open = /^---[ \t]*(\r\n|\n)/.exec(split.frontmatterPrefix)?.[0];
  if (!open) return null;
  const close = split.frontmatterPrefix.slice(open.length + split.frontmatterRaw.length);
  return (
    (raw.startsWith("\uFEFF") ? "\uFEFF" : "") + open + patchedFrontmatter + close + split.bodyRaw
  );
}

/**
 * 概念页真身证据路径对账（每轮扫描同步文档后调用，须在 Command 串行队列内执行）：把仍可
 * 解析到活文档、但路径快照已过期的证据定点回写成现路径。只动 `relative_path`——版本号、
 * 更新人、正文与其余 frontmatter 一律不变，也不记修订快照（否则会把概念「更新时间」刷成
 * 扫描时刻）；有回写时按扫描类变更留一条审计并推进系统变更游标。返回回写的概念页数。
 */
async function realignConceptEvidencePaths(
  kernel: CommandKernel,
  store: ReadModelStore,
): Promise<number> {
  let rewritten = 0;
  let skipped = 0;
  for (const record of [...store.conceptsById.values()]) {
    const concept = record.concept;
    if (concept.format_status !== "valid") continue;
    if (!hasStaleEvidencePath(concept.evidence, store)) continue;
    const nextEvidence = alignEvidencePaths(concept.evidence, store);

    const absPath = assertPathInSandbox(kernel.libraryRealDir, concept.note_path);
    let diskRaw: string;
    try {
      diskRaw = fs.readFileSync(absPath, "utf8");
    } catch {
      continue; // 磁盘上并发消失：留待本轮扫描的清退逻辑处理
    }
    // 磁盘内容已不是加载到内存的那一版（外部手改）：本轮不动，下一轮扫描再对账
    if (sha256Hex(diskRaw) !== record.file_sha256) continue;

    const patched = patchConceptEvidencePaths(diskRaw, nextEvidence);
    if (patched === null) {
      skipped += 1;
      continue;
    }
    const reparsed = parseConceptFile(patched, concept.note_path);
    if (reparsed.concept.format_status !== "valid") continue;
    await kernel.atomicWriteRel(concept.note_path, patched);
    store.setRuntimeConcept(reparsed);
    rewritten += 1;
  }

  if (rewritten > 0) {
    process.stderr.write(`[cheeses] 本次扫描回写 ${rewritten} 个概念页的证据路径\n`);
    recordConceptEvidencePathSyncTx(
      { collab: kernel.collab, auditChain: kernel.auditChain },
      rewritten,
    );
  }
  if (skipped > 0) {
    process.stderr.write(
      `[cheeses] ${skipped} 个概念页的证据路径无法逐行定点回写，已跳过（下次保存该概念时对齐）\n`,
    );
  }
  return rewritten;
}

/**
 * 扫描对账统一入口：先对账派生层的候选与候选关系，再对账概念页真身。返回回写条数。
 */
export async function realignStoredEvidencePaths(
  store: ReadModelStore,
  kernel: CommandKernel,
): Promise<number> {
  const pendingRows = realignPendingEvidencePaths(store);
  const conceptPages = await realignConceptEvidencePaths(kernel, store);
  return pendingRows + conceptPages;
}
