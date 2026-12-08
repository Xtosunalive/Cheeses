import fs from "node:fs";
import path from "node:path";
import type { ReadModelStore } from "../../core/read-model.js";
import { isEligibleConcept } from "./assist-shared.js";

/**
 * v3.0 M23 库体清洁度扫描器（AC-R2-12，零模型调用，纯只读派生）：
 * 对「已认证 + 有效 + active」概念按 5 类硬规则产出待办清单项（M24 起 UI/投影消费）：
 * - missing_summary / missing_evidence：字段级空缺；
 * - isolated_node：已确认 active 显式边无向投影中度为 0 的孤立点（size=1 连通分量）；
 * - isolated_subgraph：size≥2 且非最大连通分量的碎片子图（与 isolated_node 严格互斥）；
 * - stale_updated：概念页文件 mtime 超过阈值（默认 STALE_UPDATED_DAYS=90 天）。
 * 仅 statSync 读元数据，绝无任何写盘原语（Rule 2 / Rule 3）。
 */

export const STALE_UPDATED_DAYS = 90;

export type CleanupKind =
  | "missing_summary"
  | "missing_evidence"
  | "isolated_node"
  | "stale_updated"
  | "isolated_subgraph";

export interface CleanupItem {
  readonly kind: CleanupKind;
  readonly concept_id: string;
  readonly name: string;
  readonly note_path: string;
  /** 确定性中文明细（零解释性废话，直接给判定依据）。 */
  readonly detail: string;
}

export interface CleanupScanOptions {
  /** 陈旧阈值天数（默认 90）；传入 0 视为禁用陈旧检测前的除数保护由调用方保证 >0。 */
  readonly staleDays?: number;
  /** 「当前时间」注入以便测试确定性（缺省取系统时钟）。 */
  readonly now?: Date;
  /** 库根目录（真实路径）；缺省时跳过 stale_updated 检测（诚实降级，不猜路径）。 */
  readonly libraryRealDir?: string;
}

const DAY_MS = 24 * 60 * 60 * 1000;
const CLEANUP_KIND_ORDER: readonly CleanupKind[] = [
  "missing_summary",
  "missing_evidence",
  "isolated_node",
  "stale_updated",
  "isolated_subgraph",
];

interface UndirectedComponent {
  readonly members: string[];
}

/** 已确认 + active 显式边的无向连通分量（仅统计两端均为合格概念的边）。
 * v3.1 M25 起导出复用（ADR-104：图谱独立分量投影与远簇提示同一口径，见 graph-insights.ts）。 */
export function buildComponents(
  conceptIds: readonly string[],
  edges: readonly { readonly source_id: string; readonly target_id: string }[],
): UndirectedComponent[] {
  const eligible = new Set(conceptIds);
  const parent = new Map<string, string>();
  for (const id of conceptIds) parent.set(id, id);
  const find = (id: string): string => {
    const root = parent.get(id) ?? id;
    if (root === id) return id;
    const top = find(root);
    parent.set(id, top);
    return top;
  };
  for (const edge of edges) {
    if (!eligible.has(edge.source_id) || !eligible.has(edge.target_id)) continue;
    const a = find(edge.source_id);
    const b = find(edge.target_id);
    if (a !== b) parent.set(a, b);
  }
  const groups = new Map<string, string[]>();
  for (const id of conceptIds) {
    const root = find(id);
    if (!groups.has(root)) groups.set(root, []);
    groups.get(root)!.push(id);
  }
  return [...groups.values()].map((members) => ({ members: members.sort() }));
}

function statNoteMtimeMs(libraryRealDir: string, notePath: string): number | null {
  const cleanRel = notePath.replace(/\\/g, "/").replace(/^\/+/, "");
  const abs = path.resolve(libraryRealDir, cleanRel);
  const realRoot = path.resolve(libraryRealDir);
  if (abs !== realRoot && !abs.startsWith(realRoot + path.sep)) return null; // 越界路径直接跳过
  try {
    return fs.statSync(abs).mtimeMs;
  } catch {
    return null; // 文件已被移除/不可读：跳过陈旧判定（不猜、不造数据）
  }
}

/**
 * 执行一次库体清洁度扫描（纯只读派生；输出按类别序 + concept_id 序稳定排序）。
 */
export function scanCleanupItems(
  store: ReadModelStore,
  options: CleanupScanOptions = {},
): CleanupItem[] {
  const concepts = [...store.conceptsById.values()]
    .map((record) => record.concept)
    .filter(isEligibleConcept)
    .sort((a, b) => a.id.localeCompare(b.id));
  const edges = store
    .listRelations()
    .filter((rel) => rel.certification === "certified" && rel.lifecycle === "active");

  const items: CleanupItem[] = [];
  for (const concept of concepts) {
    if (concept.summary.trim().length === 0) {
      items.push({
        kind: "missing_summary",
        concept_id: concept.id,
        name: concept.name,
        note_path: concept.note_path,
        detail: "概念简介为空",
      });
    }
    if (concept.evidence.length === 0) {
      items.push({
        kind: "missing_evidence",
        concept_id: concept.id,
        name: concept.name,
        note_path: concept.note_path,
        detail: "概念无任何来源证据",
      });
    }
  }

  const componentList = buildComponents(
    concepts.map((concept) => concept.id),
    edges,
  );
  const degreeById = new Map<string, number>();
  for (const concept of concepts) degreeById.set(concept.id, 0);
  for (const edge of edges) {
    degreeById.set(edge.source_id, (degreeById.get(edge.source_id) ?? 0) + 1);
    degreeById.set(edge.target_id, (degreeById.get(edge.target_id) ?? 0) + 1);
  }
  const nameOf = (conceptId: string) =>
    concepts.find((concept) => concept.id === conceptId)?.name ?? conceptId;
  const notePathOf = (conceptId: string) =>
    concepts.find((concept) => concept.id === conceptId)?.note_path ?? "";
  const largestSize = Math.max(0, ...componentList.map((component) => component.members.length));

  for (const component of componentList) {
    if (component.members.length === 1) {
      const conceptId = component.members[0]!;
      if ((degreeById.get(conceptId) ?? 0) === 0) {
        items.push({
          kind: "isolated_node",
          concept_id: conceptId,
          name: nameOf(conceptId),
          note_path: notePathOf(conceptId),
          detail: "无任何已确认显式关系（孤立点）",
        });
      }
      continue; // size=1 与 size≥2 严格互斥
    }
    if (component.members.length < largestSize) {
      items.push({
        kind: "isolated_subgraph",
        concept_id: component.members[0]!,
        name: nameOf(component.members[0]!),
        note_path: notePathOf(component.members[0]!),
        detail: `碎片子图含 ${component.members.length} 个概念，未连入主连通分量（${largestSize} 个概念）`,
      });
    }
  }

  const staleDays = options.staleDays ?? STALE_UPDATED_DAYS;
  const nowMs = (options.now ?? new Date()).getTime();
  if (options.libraryRealDir && staleDays > 0) {
    for (const concept of concepts) {
      const mtimeMs = statNoteMtimeMs(options.libraryRealDir, concept.note_path);
      if (mtimeMs === null) continue;
      const ageDays = Math.floor((nowMs - mtimeMs) / DAY_MS);
      if (ageDays > staleDays) {
        items.push({
          kind: "stale_updated",
          concept_id: concept.id,
          name: concept.name,
          note_path: concept.note_path,
          detail: `概念页已 ${ageDays} 天未更新（阈值 ${staleDays} 天）`,
        });
      }
    }
  }

  return items.sort(
    (a, b) =>
      CLEANUP_KIND_ORDER.indexOf(a.kind) - CLEANUP_KIND_ORDER.indexOf(b.kind) ||
      a.concept_id.localeCompare(b.concept_id),
  );
}
