import type { Evidence } from "@cheeses/shared";
import type { ReadModelStore, RuntimeDocument } from "../../core/read-model.js";
import {
  type EvaluatedEvidenceFreshness,
  evaluateEvidenceFreshnessPure,
} from "./evidence-freshness-pure.js";

const MAX_ANCHOR_CACHE_ENTRIES = 4096;
const anchorCacheByStore = new WeakMap<ReadModelStore, Map<string, EvaluatedEvidenceFreshness>>();

function getStoreAnchorCache(store: ReadModelStore): Map<string, EvaluatedEvidenceFreshness> {
  let cache = anchorCacheByStore.get(store);
  if (!cache) {
    cache = new Map();
    anchorCacheByStore.set(store, cache);
  }
  return cache;
}

function readRuntimeDocLines(
  runtimeDoc: RuntimeDocument,
  lineCache?: Map<string, readonly string[] | null>,
): readonly string[] | undefined {
  const docId = runtimeDoc.document.id;
  if (lineCache?.has(docId)) {
    return lineCache.get(docId) ?? undefined;
  }
  const markdown = runtimeDoc.content_markdown;
  if (typeof markdown === "string") {
    const lines = markdown.split(/\r?\n/);
    lineCache?.set(docId, lines);
    return lines;
  }
  lineCache?.set(docId, null);
  return undefined;
}

function buildAnchorCacheKey(runtimeDoc: RuntimeDocument, evidence: Evidence): string {
  return JSON.stringify([
    runtimeDoc.document.id,
    runtimeDoc.document.content_hash,
    runtimeDoc.document.relative_path,
    evidence.locator,
    evidence.content_hash,
    evidence.excerpt,
  ]);
}

/**
 * v3.14（ADR-134）：按 `(store, docId, docContentHash, locator, content_hash, excerpt)` 缓存
 * 读时内容寻址解析结果；`WeakMap<ReadModelStore, ...>` 按运行态实例隔离并在切库时自动释放。
 */
export function evaluateEvidenceWithCache(
  store: ReadModelStore,
  evidence: Evidence,
  runtimeDoc: RuntimeDocument | undefined,
  lineCache?: Map<string, readonly string[] | null>,
): EvaluatedEvidenceFreshness {
  if (!runtimeDoc || runtimeDoc.document.mount_status !== "mounted") {
    return evaluateEvidenceFreshnessPure({ evidence, docExists: false });
  }
  if (
    runtimeDoc.document.content_hash &&
    runtimeDoc.document.content_hash === evidence.content_hash
  ) {
    return { status: "fresh", resolvedLocator: evidence.locator };
  }

  const storeCache = getStoreAnchorCache(store);
  const key = buildAnchorCacheKey(runtimeDoc, evidence);
  const cached = storeCache.get(key);
  if (cached) {
    storeCache.delete(key);
    storeCache.set(key, cached);
    return cached;
  }

  const docLines = readRuntimeDocLines(runtimeDoc, lineCache);
  const evaluated = evaluateEvidenceFreshnessPure({
    evidence,
    docExists: true,
    docRelativePath: runtimeDoc.document.relative_path,
    docContentHash: runtimeDoc.document.content_hash,
    ...(docLines ? { docLines } : {}),
  });

  if (docLines === undefined) {
    return evaluated;
  }

  if (storeCache.size >= MAX_ANCHOR_CACHE_ENTRIES) {
    const oldestKey = storeCache.keys().next().value;
    if (oldestKey !== undefined) {
      storeCache.delete(oldestKey);
    }
  }
  storeCache.set(key, evaluated);
  return evaluated;
}
