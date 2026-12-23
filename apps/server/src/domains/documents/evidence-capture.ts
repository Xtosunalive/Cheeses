import { type AuthContext, CheesesError, isUserAuth } from "@cheeses/shared";
import { invalidateEventsForChangedDocumentInTx } from "../../core/collab-evidence-event-invalidate.js";
import { createPassageEventDateResolver } from "../../core/collab-evidence-event-ops.js";
import {
  EVIDENCE_INITIAL_BATCH_ID,
  createEvidenceWriter,
  isExcludedMaskedPath,
} from "../../core/collab-evidence-ops.js";
import type { CollabSqliteEngine } from "../../core/collab-sqlite-ops.js";
import { isDocumentVisibleToActor } from "../../core/document-visibility.js";
import { isBlacklistedRelPath } from "../../core/ignore-paths.js";
import { loadCurrentSource } from "../../core/loader-current-source.js";
import { sha256Hex } from "../../core/loader-truth.js";
import { parseDocumentPassages } from "../../core/passage-parser.js";
import type { ReadModelStore, RuntimeDocument } from "../../core/read-model.js";

/**
 * v3.7 W2 F1 历史证据采集编排（契约 06 §证据留存与恢复 / UI-R24-01 / ADR-118/119）：
 * - 挂接在扫描完成回调列表（先引用刷新 `document-links`、再本采集，派生刷新不采集）；
 * - 主动排除（`excluded_by_blacklist` 或命中 `ignore_paths`）→ 只做排除清理不采集；
 *   未挂载等其他不可见态仅跳过采集，不与主动排除混淆（定位与既有记录原样保留）；
 * - 幂等只比同库同身份**最新**观察的 `content_hash`：同哈希零新增（移动只更新定位），
 *   A→B→A 记新观察（B 零原段也成行，`excerpt_count = 0`），序号与写入同事务；
 * - 排除重开：最新观察 relative_path 为脱敏标识时，即使同哈希也强制重采一次；
 * - 初始批边界在遍历前按库一次性取定并持久化在 `evidence_history_starts`（首次采集
 *   尝试即登记，已有旧包起点沿用其时间，恢复新包按最早观察兜底）——首批全失败也不丢
 *   边界，重启后新文件不会混入初始批；补采按 `ingested_at ≤ 边界` 归回同一初始批；
 * - 扫描→采集竞态：仅新增/更新观察重新 `loadCurrentSource` 读取实时原文，全文哈希须
 *   与扫描登记一致且写入前 `assertUnchanged`，否则本篇跳过、下次实扫补采，绝不记录
 *   缓存旧版本；行切片只 split 一次，避免逐段 O(n²)；
 * - W4 源变化失效：新观察（含哈希变化与排除后重开）与受影响事件的失效降级**同一事务**
 *   提交（`invalidateEventsForChangedDocumentInTx`，级联按 depends_on 精确到对、独立
 *   部分重验、组存活成员不足两成员整组降级，全部程序判定零模型调用）；
 * - W2 全部合法原段只存定位与哈希：`excerpt` 恒空串，范围按原始行含换行取哈希。
 */

export interface EvidenceCaptureSummary {
  readonly observed: number;
  readonly skipped: number;
  readonly moved: number;
  readonly reopened: number;
  readonly sanitized: number;
  readonly failed: number;
  /** v3.7 W3：本次新观察/重开文档 ID（自动整理排队的输入起点来源，派生刷新零采集故恒不含）。 */
  readonly changedDocIds: readonly string[];
}

interface RawRangeLines {
  readonly lines: readonly string[];
}

/**
 * 统一范围哈希口径：原始文本第 `startLine..endLine` 行（1 基）的原字节，行间保留 `\n`，
 * 仅当其后还有更多行时补行尾 `\n`（即按原文精确切片）。行数组由调用方 split 一次复用。
 */
export function hashRangeLines(
  lines: readonly string[],
  startLine: number,
  endLine: number,
): string {
  if (startLine < 1 || endLine < startLine || endLine > lines.length) {
    throw new CheesesError(422, "EVIDENCE_RANGE_INVALID", "证据范围超出原文行数。");
  }
  const slice = lines.slice(startLine - 1, endLine).join("\n");
  const text = endLine < lines.length ? `${slice}\n` : slice;
  return sha256Hex(text);
}

/** 整篇入口：split 一次后按统一口径取范围哈希（避免逐段全文重切 O(n²)）。 */
export function hashSourceRange(rawMarkdown: string, startLine: number, endLine: number): string {
  return hashRangeLines(rawMarkdown.split("\n"), startLine, endLine);
}

/** 按原始行取回读文本（与范围哈希同一切片口径）。 */
function sliceRangeText(lines: readonly string[], startLine: number, endLine: number): string {
  const slice = lines.slice(startLine - 1, endLine).join("\n");
  return endLine < lines.length ? `${slice}\n` : slice;
}

interface EvidenceReadBackInput {
  readonly documentId: string;
  readonly sourceSequence: number;
  readonly startLine: number;
  readonly endLine: number;
  readonly rangeHash: string;
  /** 必须为本机登录用户（`user`）；匿名与 `ai_consumer`（W2 无 AI 消费）一律拒绝。 */
  readonly auth: AuthContext;
}

export type EvidenceReadBack = (input: EvidenceReadBackInput) => { text: string };

/**
 * 定位回读（运行态装配的本机读入口，无新增 HTTP，见 `boot/library-read-services.ts`）：
 * ① 仅本机登录用户（`user` kind）可回读，匿名 / AI 身份一律拒绝（W2 无 AI 消费）；
 * ② 该 (库, 文档, 序号) 须为该文档**最新**观察（A→B→A 的旧序号拒绝），排除脱敏记录拒绝；
 * ③ (文档, 序号, 起止行, 范围哈希, 观察内容哈希) 六元组须在 `evidence_records` 落库
 *    存在——未登记的任意行区间与全文哈希一律拒绝；
 * ④ 复用 `isDocumentVisibleToActor`：当前排除、未挂载、作者隔离统一拦截；
 * ⑤ 实时全文哈希须等于记录 `content_hash`（原文改写拒绝），范围哈希按原始行重算核验，
 *    `assertUnchanged` 保证读取期间源文件稳定；库外路径由沙箱拒绝；
 * ⑥ 输出按装配注入的既有 PII 脱敏器（`ai.piiGuard.maskForDisplay`）遮蔽后返回。
 */
export function createEvidenceReadBack(deps: {
  readonly store: ReadModelStore;
  readonly collab: CollabSqliteEngine;
  readonly libraryId: string;
  readonly libraryRealDir: string;
  readonly maskText: (text: string) => string;
}): EvidenceReadBack {
  const { store, collab, libraryId, libraryRealDir, maskText } = deps;
  const writer = createEvidenceWriter({ collab, libraryId });
  return (input) => {
    if (!isUserAuth(input.auth)) {
      throw new CheesesError(403, "ROLE_FORBIDDEN", "对照原文仅限本机登录用户。");
    }
    const auth = input.auth;
    const observation = writer.getObservationBySequence(input.documentId, input.sourceSequence);
    const latest = writer.getLatestObservation(input.documentId);
    if (
      !observation ||
      !latest ||
      latest.source_sequence !== input.sourceSequence ||
      observation.content_hash !== latest.content_hash
    ) {
      throw new CheesesError(404, "NOT_FOUND", "仅最新观察可对照原文，未找到对应记录。");
    }
    if (isExcludedMaskedPath(observation.relative_path)) {
      throw new CheesesError(422, "VALIDATION_ERROR", "该文档已被主动排除，证据内容不可回读。");
    }
    const record = collab.db
      .prepare(
        `SELECT 1 AS ok FROM evidence_records
         WHERE library_id = ? AND document_id = ? AND source_sequence = ?
           AND content_hash = ? AND start_line = ? AND end_line = ? AND range_hash = ?`,
      )
      .get(
        libraryId,
        input.documentId,
        input.sourceSequence,
        observation.content_hash,
        input.startLine,
        input.endLine,
        input.rangeHash,
      );
    if (!record) {
      throw new CheesesError(404, "NOT_FOUND", "定位未登记为证据片段，拒绝回读。");
    }
    const doc = store.getDocumentById(input.documentId);
    if (
      !doc ||
      !isDocumentVisibleToActor(doc, auth, store.getOntology().ignore_paths) ||
      doc.document.relative_path !== observation.relative_path
    ) {
      throw new CheesesError(404, "NOT_FOUND", "当前身份不可见该证据来源。");
    }
    const { raw, hash, assertUnchanged } = loadCurrentSource(
      libraryRealDir,
      observation.relative_path,
    );
    if (hash !== observation.content_hash) {
      throw new CheesesError(
        422,
        "EVIDENCE_RANGE_CHANGED",
        "原文已改写，与记录的定位不一致，已拒绝回读。",
      );
    }
    const lines = raw.split("\n");
    if (hashRangeLines(lines, input.startLine, input.endLine) !== input.rangeHash) {
      throw new CheesesError(
        422,
        "EVIDENCE_RANGE_CHANGED",
        "原文对应范围已改写，与记录的定位哈希不一致，已拒绝回读。",
      );
    }
    assertUnchanged();
    return { text: maskText(sliceRangeText(lines, input.startLine, input.endLine)) };
  };
}

/** 主动排除口径（ADR-071 ②）：用户排除目录与系统黑名单，未挂载/缺失不算主动排除。 */
function isActivelyExcluded(
  doc: RuntimeDocument,
  ignorePaths: readonly { source_root?: string; path_prefix: string }[],
): boolean {
  return (
    doc.document.excluded_by_blacklist ||
    isBlacklistedRelPath(doc.document.relative_path, ignorePaths)
  );
}

/**
 * 一次实扫的历史证据采集：逐文档判定 排除清理 / 幂等跳过 / 移位更新 / 新观察。
 * 初始批边界在遍历前按库一次性取定；单文档失败不阻断其他文档；存在失败时整体抛错
 * （消息只含文档 ID 与固定描述），由回调隔离层记脱敏 sync_logs，下次成功实扫补缺。
 */
export function captureEvidenceForScan(input: {
  readonly collab: CollabSqliteEngine;
  readonly store: ReadModelStore;
  readonly libraryRealDir: string;
  readonly libraryId: string;
  readonly scanNow?: string;
}): EvidenceCaptureSummary {
  const { collab, store, libraryRealDir, libraryId } = input;
  const writer = createEvidenceWriter({ collab, libraryId });
  writer.assertOpen();
  const scanNow = input.scanNow ?? new Date().toISOString();
  const ignorePaths = store.getOntology().ignore_paths;
  const scanBatchId = `scan-${scanNow}`;
  // W4：事件候选「批内正文日期分先后」的解析器（passages 投影；缺省库零引擎时日期未知，
  // 初始批内更正一律待核对，绝不猜测先后）。
  const eventDateResolver = createPassageEventDateResolver(store.passages);
  // 首批边界按库一次性取定：即使本扫全部失败，边界也已持久化，重启后新文件不混入初始批。
  const initialBoundary = writer.getInitialBoundary(scanNow);

  let observed = 0;
  let skipped = 0;
  let moved = 0;
  let reopened = 0;
  let sanitized = 0;
  let failed = 0;
  const failedDocIds: string[] = [];
  const changedDocIds: string[] = [];

  for (const doc of store.listDocuments()) {
    const documentId = doc.document.id;
    try {
      if (isActivelyExcluded(doc, ignorePaths)) {
        sanitized += writer.sanitizeExcludedDocument(documentId, scanNow, {
          resolveEventDate: eventDateResolver,
        });
        continue;
      }
      // 未挂载等其他不可见态：仅跳过采集，不与主动排除混淆（定位与既有记录原样保留）。
      if (
        doc.document.mount_status !== "mounted" ||
        !isDocumentVisibleToActor(doc, undefined, ignorePaths)
      ) {
        skipped += 1;
        continue;
      }
      const contentHash = doc.document.content_hash ?? doc.document.acknowledged_hash;
      const latest = writer.getLatestObservation(documentId);
      const reOpen = latest != null && isExcludedMaskedPath(latest.relative_path);

      if (latest != null && !reOpen && latest.content_hash === contentHash) {
        if (latest.relative_path !== doc.document.relative_path) {
          writer.updateObservationLocation(documentId, doc.document.relative_path);
          moved += 1;
        } else {
          skipped += 1;
        }
        continue;
      }

      // 扫描与采集之间原文可能已改写——重新读实时原文并全文哈希核验，不一致（含文件
      // 消失 / 越界）即跳过本篇，下次实扫补采，绝不记录缓存旧版本。
      const source = loadCurrentSource(libraryRealDir, doc.document.relative_path);
      if (source.hash !== contentHash) {
        failed += 1;
        failedDocIds.push(documentId);
        continue;
      }
      const rangeLines: RawRangeLines = { lines: source.raw.split("\n") };
      const fragments = collectFragments(documentId, doc, contentHash, rangeLines);
      source.assertUnchanged();

      const joinsInitialBatch = latest == null && doc.document.ingested_at <= initialBoundary;
      // W4：新观察与事件失效降级同一事务（源变化即失效；观察已提交而失效中断会因
      // 同哈希幂等跳过补跑，故必须原子）。
      const recordObservationAndInvalidate = collab.db.transaction(() => {
        writer.recordObservation({
          documentId,
          relativePath: doc.document.relative_path,
          contentHash,
          batchId: joinsInitialBatch ? EVIDENCE_INITIAL_BATCH_ID : scanBatchId,
          initialBatch: joinsInitialBatch,
          fragments,
          observedAt: scanNow,
        });
        invalidateEventsForChangedDocumentInTx(
          collab,
          libraryId,
          documentId,
          "new_observation",
          scanNow,
          { resolveEventDate: eventDateResolver },
        );
      });
      recordObservationAndInvalidate();
      if (reOpen) {
        reopened += 1;
      } else {
        observed += 1;
      }
      changedDocIds.push(documentId);
    } catch {
      failed += 1;
      failedDocIds.push(documentId);
    }
  }

  if (failed > 0) {
    throw new CheesesError(
      422,
      "EVIDENCE_CAPTURE_PARTIAL",
      `历史记录采集部分失败（${failed} 篇：${failedDocIds.join(",")}），将在下次有效扫描按幂等规则补缺。`,
    );
  }
  return { observed, skipped, moved, reopened, sanitized, failed: 0, changedDocIds };
}

/** 用解析器产出全部允许原段并按统一口径取范围哈希（行数组 split 一次复用）。 */
function collectFragments(
  documentId: string,
  doc: RuntimeDocument,
  contentHash: string,
  rangeLines: RawRangeLines,
): Array<{
  documentId: string;
  contentHash: string;
  startLine: number;
  endLine: number;
  rangeHash: string;
  excerptSha256: string;
}> {
  const markdown = rangeLines.lines.join("\n");
  const fragments: Array<{
    documentId: string;
    contentHash: string;
    startLine: number;
    endLine: number;
    rangeHash: string;
    excerptSha256: string;
  }> = [];
  for (const passage of parseDocumentPassages({
    documentId,
    relativePath: doc.document.relative_path,
    contentHash,
    markdown,
  })) {
    const rangeHash = hashRangeLines(rangeLines.lines, passage.start_line, passage.end_line);
    fragments.push({
      documentId,
      contentHash,
      startLine: passage.start_line,
      endLine: passage.end_line,
      rangeHash,
      excerptSha256: rangeHash,
    });
  }
  return fragments;
}
