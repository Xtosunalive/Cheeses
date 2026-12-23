import { invalidateEventsForChangedDocumentInTx } from "./collab-evidence-event-invalidate.js";
import { createPassageEventDateResolver } from "./collab-evidence-event-ops.js";
import { resolveBoundLibraryId } from "./collab-evidence-read-ops.js";
import type { CommandKernel } from "./command.js";
import { logger } from "./logger.js";

/**
 * v3.7 W5（AC-R24-05 / UI-R24-04）：作者归属变更的即时失效。可见性只按作者隔离判定
 * （Owner 全见，成员只读本人归属）：撤权/改派使原归属读者失去可读性时，同库受影响
 * 事件即时转 stale 并按 depends_on 精确级联（终态不重写，重新授权绝不复活旧判断）；
 * 保存同值与无主改有主（原可见读者无丢失）不触发失效，重试同值绝不误伤结构有效事件。
 * 顺序语义：sources.yaml 先行提交，本函数在其后于 collab.sqlite 独立事务执行——并非
 * 与 YAML 同一事务；事务自身原子，失败整体回滚零残留并记警告日志（既有证据读路径
 * 逐请求重核可见性，安全降级），绝不使已提交的归属变更回滚或误报失败。
 * 零观察库跳过（无失效对象）。自 command-sources 作者写入路径一行调用，守该文件红线。
 */
export function invalidateEventsOnAuthorChange(
  kernel: CommandKernel,
  documentId: string,
  prevAuthorUserId: string | null,
  nextAuthorUserId: string | null,
): void {
  // 仅在「原归属读者失去可读性」时失效：Owner 全见永不失去可读性（无主文档的运行态
  // 归属默认回落本机 Owner），同值保存与改派给任何读者都不减可见性，零误伤。
  const collab = kernel.collab;
  if (!collab) return;
  const primaryOwnerUserId = collab.getPrimaryOwnerUserId();
  const readabilityLost =
    prevAuthorUserId != null &&
    prevAuthorUserId !== nextAuthorUserId &&
    prevAuthorUserId !== primaryOwnerUserId;
  if (!readabilityLost) return;
  const boundLibraryId = resolveBoundLibraryId(collab);
  if (boundLibraryId == null) return;
  try {
    collab.db.transaction(() => {
      invalidateEventsForChangedDocumentInTx(
        collab,
        boundLibraryId,
        documentId,
        "visibility_revoked",
        new Date().toISOString(),
        { resolveEventDate: createPassageEventDateResolver(kernel.store.passages) },
      );
    })();
  } catch (error) {
    logger.warn(
      { documentId, reason: error instanceof Error ? error.message : "unknown" },
      "作者归属变更后的历史事件失效未完成；已按请求级可见性重核安全降级",
    );
  }
}
