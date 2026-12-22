import { loadCurrentSource } from "../../core/loader-current-source.js";
import type { ReadModelStore } from "../../core/read-model.js";

/** 结构化最小口（与 `ai.piiGuard.guardIgnoringLoopback` 同形；避免跨域类型耦合）。 */
interface WholeDocPiiGuardPort {
  guardIgnoringLoopback(text: string): {
    action: "allow_plain" | "redact" | "skip";
    text: string;
    hit_summary: string;
  };
}

/**
 * v3.7 W3 fix6：**整篇文档级** skip_document 门（自 `evidence-analyze.ts` 的逐成员
 * 文本守卫升级——单篇内非召回段的 PII 命中同样必须跳过整篇，fix6 跨段负例）：
 * - 以 `loadCurrentSource` 的**最新完整文件原文**调用真实 `guardIgnoringLoopback`
 *   （本机模型也要有同意与策略执行）；skip → 该文档任何段不得进入出站/组/水位；
 * - 失败关闭：回读失败（文件缺失/改动竞态）→ 视为命中跳过；
 * - 按文档内容哈希 + 失效计数缓存判定；发送/落库前经 `assertMembersLiveForSend`
 *   以新鲜 `loadCurrentSource` 逐成员重查真实全文（缓存同哈希即同内容）；
 * - 真实内容不落盘不入日志（判定结果仅布尔）。
 */
export type WholeDocPiiSkipGate = (documentId: string) => boolean;

export function createWholeDocPiiSkipGate(deps: {
  readonly store: ReadModelStore;
  readonly libraryRealDir: string;
  readonly piiGuard: WholeDocPiiGuardPort;
  /** fix5：失效计数（PII 策略持久变化 ++）参与缓存键——策略切换后旧判定不复活。 */
  readonly security: import("../../core/local-security.js").LocalSecurityManager;
}): WholeDocPiiSkipGate {
  const { store, libraryRealDir, piiGuard, security } = deps;
  const cache = new Map<string, boolean>();
  return (documentId: string): boolean => {
    const doc = store.getDocumentById(documentId);
    if (!doc) return true; // fail-closed：文档不可见/不存在 → 不送模
    const hash = doc.document.content_hash ?? doc.document.acknowledged_hash ?? "";
    const key = `${documentId}#${hash}#${security.getEvidenceInvalidationCounter()}`;
    const cached = cache.get(key);
    if (cached !== undefined) return cached;
    let skip: boolean;
    try {
      const source = loadCurrentSource(libraryRealDir, doc.document.relative_path);
      skip = piiGuard.guardIgnoringLoopback(source.raw).action === "skip";
    } catch {
      skip = true; // fail-closed：回读失败视为命中跳过
    }
    cache.set(key, skip);
    return skip;
  };
}
