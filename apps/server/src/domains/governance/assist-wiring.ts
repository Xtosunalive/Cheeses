import type { CollabSqliteEngine } from "../../core/collab-sqlite-ops.js";
import type { CommandService } from "../../core/command.js";
import type { ReadModelStore } from "../../core/read-model.js";
import { AssistService } from "../assist/index.js";
import { AssistAdoptionService } from "./assist-adoption-service.js";
import type { ChangeProposalService } from "./change-proposal-service.js";

/**
 * v3.0 M23 建库辅助组合根接线工厂（governance → assist 单向，Rule 5c）：
 * 组合根只消费本工厂即可同时获得只读探测器（assist 物理零写权，Rule 3）与采纳编排器，
 * 并保持 app.ts 在薄组合根行数红线内（AGENTS §3）。M24：透传 `libraryRealDir`
 * 供 `scanCleanupList` 的 `stale_updated` 判定使用。
 */
export function createAssistStack(
  store: ReadModelStore,
  collab: CollabSqliteEngine,
  command: CommandService,
  proposals: ChangeProposalService,
  libraryRealDir: string,
): { readonly assist: AssistService; readonly assistAdoption: AssistAdoptionService } {
  const assist = new AssistService(store, collab, libraryRealDir);
  return {
    assist,
    assistAdoption: new AssistAdoptionService(store, assist, command, proposals, collab),
  };
}
