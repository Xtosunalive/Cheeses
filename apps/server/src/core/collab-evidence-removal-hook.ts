import { invalidateEventsForChangedDocumentInTx } from "./collab-evidence-event-invalidate.js";
import { createPassageEventDateResolver } from "./collab-evidence-event-ops.js";
import { resolveBoundLibraryId } from "./collab-evidence-read-ops.js";
import type { CommandKernel } from "./command.js";
import { logger } from "./logger.js";

/**
 * v3.7 W5（AC-R24-05 / UI-R24-04）：来源删除（文件消失被扫描移除）后的即时持久失效。
 * 与作者归属变更钩子同一顺序语义：sources.yaml 先行提交，本函数在其后于 collab.sqlite
 * 独立事务逐文档执行——事务自身原子，失败整体回滚零残留并记警告日志（既有读路径
 * 逐请求重核可见性：知识包按运行态成员过滤、MCP/对照原文同口径，安全降级），绝不使
 * 已提交的删除回滚或误报失败。事件转 stale（终态）并按 depends_on 精确级联，独立部分
 * 保留并按当前事实重验；同名重建/内容回退不得自动恢复旧结论（终态不重写）。
 * 零观察库跳过（无失效对象）。自 command-sources 两条移除路径一行调用，守该文件红线。
 */
export function invalidateEventsOnSourceRemoval(
  kernel: CommandKernel,
  documentIds: readonly string[],
): void {
  const collab = kernel.collab;
  if (!collab || documentIds.length === 0) return;
  const boundLibraryId = resolveBoundLibraryId(collab);
  if (boundLibraryId == null) return;
  const now = new Date().toISOString();
  const resolveEventDate = createPassageEventDateResolver(kernel.store.passages);
  for (const documentId of documentIds) {
    try {
      collab.db.transaction(() => {
        invalidateEventsForChangedDocumentInTx(
          collab,
          boundLibraryId,
          documentId,
          "source_deleted",
          now,
          { resolveEventDate },
        );
      })();
    } catch (error) {
      logger.warn(
        { documentId, reason: error instanceof Error ? error.message : "unknown" },
        "来源删除后的历史事件失效未完成；已按请求级可见性重核安全降级",
      );
    }
  }
}
