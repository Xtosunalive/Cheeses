import {
  type AuthContext,
  CheesesError,
  type KnowledgePack,
  KnowledgePackSchema,
  isOwnerAuth,
  isUserAuth,
} from "@cheeses/shared";
import type { EvidenceEventDateResolver } from "../../core/collab-evidence-event-ops.js";
import { isExcludedMaskedPath } from "../../core/collab-evidence-ops.js";
import {
  type EvidenceEventReadRow,
  type EvidenceGroupMemberReadRow,
  getEvidenceGroupRows,
  getEvidenceHistoryStart,
  latestSequenceByDocument,
  listEvidenceGroupEvents,
  listEvidenceGroupMembers,
  listGroupIdsContainingDocument,
} from "../../core/collab-evidence-read-ops.js";
import type { CollabSqliteEngine } from "../../core/collab-sqlite-ops.js";
import { isDocumentVisibleToActor } from "../../core/document-visibility.js";
import { loadCurrentSource } from "../../core/loader-current-source.js";
import { parseDocumentPassages } from "../../core/passage-parser.js";
import type { ReadModelStore } from "../../core/read-model.js";
import { hashRangeLines } from "./evidence-capture.js";
import {
  latestOrganizeRunFailed,
  memberIdentityKey,
  recomputedGroupStatus,
  scrubReason,
  visibleEventsFor,
  visibleGroupTopic,
} from "./evidence-pack-projection.js";

/**
 * v3.7 W5 F3 只读动态知识包（`knowledge.pack` 能力真身；契约 07 §五 / UI-R21-01 /
 * UI-R22-01 / UI-R22-03 / ADR-120）：
 * - **先核读者再取材**：仅本机登录用户（含各角色）；当前文档与每名成员逐个过
 *   `isDocumentVisibleToActor`（挂载、作者隔离、实时 ignore_paths），全部不可见与
 *   从无结果表现一致（整组不出现，AC-R22-04）；
 * - **当前对象锚定（SQL 定位，禁止全库扫描）**：只投影「含当前文档证据记录」的组；
 *   原段范围进一步只列含该范围的组。过滤后再确认当前定位仍在——当前文档没有通过
 *   实时核验的成员的组一律不带出（材料已改写未扫描或失权时绝不带出别组）；
 * - **重新验原文**：成员须仍为所在文档**最新观察**（旧序号剔除）、非排除脱敏、
 *   当前路径一致，并实时回读核全文哈希 + 多行范围哈希（失配成员剔除，绝不回改存储）；
 *   摘录按装配注入的 PII 脱敏器遮蔽后仅存于本次响应（零落盘）；
 * - **过滤后重算与省略（UI-R22-03「重算组名、理由、状态、计数；无法安全重写的省略」）**：
 *   存储成员集与可见成员集不一致（含隐藏成员或失配剔除）的组为「已过滤组」，其组级语义
 *   全部按可见内容重算——主题以可见成员共同可核短语或可读文名组成（绝不外发含隐藏材料
 *   衍生描述的存量自由文本）、理由与状态原因省略、目标角色统一不外泄（`target_ref` 置空，
 *   不区分可见/不可见目标，也绝不伪造编号）、状态按可见事件重算（隐藏成员引起的
 *   stale/待核迁移绝不带出）、事件理由一并省略；
 * - **锚位残留吸收**：已过滤组若所有可见成员都已被其他组带出，则整组不再投影——只剩
 *   重复的「所选原段」行与组计数信号（隐藏成员加入前后组数与提示不变，AC-R9-16 /
 *   AC-R22-04），仅剩锚位自身的已过滤组照常按单段呈现；跨显式项目与被拒绝的事件不外发；
 *   同一可见成员集合的重复组只投影一次（隐藏成员不产生额外提示或重复组）；
 * - 事件保留其源与目标均为可见成员者，`depends_on` 悬空连带剔除；输出经共享
 *   `KnowledgePackSchema` 严校后返回（跨记录一致性由程序保证）。
 */

interface EvidencePackQueryRange {
  readonly startLine?: number;
  readonly endLine?: number;
}

export interface EvidenceKnowledgePackService {
  /** 按当前读者构造知识包（含原段范围时只聚合含该原段证据记录的组）。 */
  getPack(auth: AuthContext, documentId: string, range?: EvidencePackQueryRange): KnowledgePack;
  /**
   * UI-R9-01「整理失败」：仅本人可得 true（当前文档最近一次自动整理作业失败）；须在
   * `getPack` 完成读者与文档核验之后调用，非本人恒为 false。
   */
  isOrganizeFailed(auth: AuthContext, documentId: string): boolean;
}

/** 「整理失败」回看的最近运行条数（ai_runs 按开始时间倒序，覆盖近期作业即可）。 */
const ORGANIZE_FAILURE_LOOKBACK = 50;

/** 单名成员的实时回读装配结果（excerpt/project 已脱敏或带出处，仅存于本次响应）。 */
interface ResolvedPackMember {
  readonly evidenceId: string;
  readonly documentId: string;
  readonly relativePath: string;
  readonly sourceSequence: number;
  readonly startLine: number;
  readonly endLine: number;
  readonly rangeHash: string;
  readonly eventDate: string | null;
  readonly excerpt: string;
  readonly projectScope: string | null;
}

/** 当前文档显式 project（成员出处标注用；仅取显式 frontmatter.project）。 */
function explicitProjectOfDoc(store: ReadModelStore, documentId: string): string | null {
  const doc = store.getDocumentById(documentId);
  if (!doc) return null;
  const contentHash = doc.document.content_hash ?? doc.document.acknowledged_hash ?? "";
  const parsed = parseDocumentPassages({
    documentId,
    relativePath: doc.document.relative_path,
    contentHash,
    markdown: doc.content_markdown ?? "",
  });
  const project = parsed[0]?.anchors.project_scope;
  return project != null && project !== "" ? project : null;
}

/** 单名成员实时核验与脱敏摘录装配；任何失配返回 null（剔除，绝不回改存储）。 */
function resolvePackMember(
  deps: {
    readonly store: ReadModelStore;
    readonly libraryRealDir: string;
    readonly maskText: (text: string) => string;
    readonly resolveEventDate?: EvidenceEventDateResolver;
    readonly latestSeqByDoc: ReadonlyMap<string, number>;
    readonly getProject: (documentId: string) => string | null;
  },
  auth: AuthContext,
  member: EvidenceGroupMemberReadRow,
): ResolvedPackMember | null {
  const { store, libraryRealDir, maskText, resolveEventDate, latestSeqByDoc, getProject } = deps;
  if (isExcludedMaskedPath(member.relative_path)) return null;
  if (latestSeqByDoc.get(member.document_id) !== Number(member.source_sequence)) return null;
  const doc = store.getDocumentById(member.document_id);
  if (!doc || !isDocumentVisibleToActor(doc, auth, store.getOntology().ignore_paths)) return null;
  if (doc.document.relative_path !== member.relative_path) return null;
  let raw: string;
  try {
    const source = loadCurrentSource(libraryRealDir, member.relative_path);
    if (source.hash !== member.content_hash) return null;
    const lines = source.raw.split("\n");
    if (hashRangeLines(lines, member.start_line, member.end_line) !== member.range_hash) {
      return null;
    }
    raw = lines.slice(member.start_line - 1, member.end_line).join("\n");
    source.assertUnchanged();
  } catch {
    return null;
  }
  const eventDate = resolveEventDate
    ? resolveEventDate(member.document_id, member.start_line, member.end_line)
    : null;
  return {
    evidenceId: member.evidence_id,
    documentId: member.document_id,
    relativePath: member.relative_path,
    sourceSequence: Number(member.source_sequence),
    startLine: member.start_line,
    endLine: member.end_line,
    rangeHash: member.range_hash,
    eventDate: eventDate ?? null,
    excerpt: maskText(raw),
    projectScope: getProject(member.document_id),
  };
}

export function createEvidenceKnowledgePackService(deps: {
  readonly store: ReadModelStore;
  readonly collab: CollabSqliteEngine;
  readonly libraryId: string;
  readonly libraryRealDir: string;
  readonly maskText: (text: string) => string;
  readonly resolveEventDate?: EvidenceEventDateResolver;
}): EvidenceKnowledgePackService {
  const { store, collab, libraryId, libraryRealDir, maskText, resolveEventDate } = deps;
  return {
    isOrganizeFailed(auth, documentId) {
      if (!isOwnerAuth(auth)) return false;
      return latestOrganizeRunFailed(store.listRecentAiRuns(ORGANIZE_FAILURE_LOOKBACK), documentId);
    },
    getPack(auth, documentId, range) {
      // 对照原文仅限本机登录用户（与 W2 readBack 同口径；匿名 / AI 身份一律拒绝）。
      if (!isUserAuth(auth)) {
        throw new CheesesError(403, "ROLE_FORBIDDEN", "对照原文仅限本机登录用户。");
      }
      const currentDoc = store.getDocumentById(documentId);
      if (
        !currentDoc ||
        !isDocumentVisibleToActor(currentDoc, auth, store.getOntology().ignore_paths)
      ) {
        // 直访他人私有或不存在同样 404（UI-R22-03）。
        throw new CheesesError(404, "NOT_FOUND", "未找到对应文档。");
      }
      const latestSeqByDoc = latestSequenceByDocument(collab, libraryId);
      const projectCache = new Map<string, string | null>();
      const getProject = (docId: string): string | null => {
        if (!projectCache.has(docId)) projectCache.set(docId, explicitProjectOfDoc(store, docId));
        return projectCache.get(docId) ?? null;
      };
      // SQL 先定位含当前文档记录的组（禁止全库逐组/逐文件扫描）。
      const candidateGroupIds = listGroupIdsContainingDocument(collab, libraryId, documentId);
      const groupRows = getEvidenceGroupRows(collab, libraryId, candidateGroupIds);
      const groups: KnowledgePack["groups"] = [];
      const events: KnowledgePack["events"] = [];
      const eventIdsInPack = new Set<string>();
      const memberDocIdsInPack = new Set<string>();
      type GroupRowWithTime = ReturnType<typeof getEvidenceGroupRows> extends Map<string, infer R>
        ? R
        : never;
      type Draft = {
        readonly row: GroupRowWithTime;
        readonly members: KnowledgePack["groups"][number]["members"];
        readonly memberMap: Map<string, number>;
        readonly projectByMember: Map<string, string | null>;
        /** 存储成员集与可见成员集不一致（隐藏成员或失配剔除）：组级语义按可见内容重算。 */
        readonly reduced: boolean;
        readonly events: EvidenceEventReadRow[];
      };
      const draftsByIdentity = new Map<string, Draft>();
      const currentProject = explicitProjectOfDoc(store, documentId);
      for (const [groupId, groupRow] of groupRows) {
        // 排除清理降级组（topic/target_ref 已按 W2 口径清空）无内容可投影。
        if (groupRow.topic === "" || groupRow.target_ref === "") continue;
        const rawMembers = listEvidenceGroupMembers(collab, libraryId, groupId);
        const memberMap = new Map<string, number>();
        const projectByMember = new Map<string, string | null>();
        const packMembers: KnowledgePack["groups"][number]["members"] = [];
        let currentDocAnchor: ResolvedPackMember | null = null;
        for (const member of rawMembers) {
          const resolved = resolvePackMember(
            { store, libraryRealDir, maskText, resolveEventDate, latestSeqByDoc, getProject },
            auth,
            member,
          );
          if (!resolved) continue;
          memberMap.set(resolved.evidenceId, resolved.sourceSequence);
          projectByMember.set(resolved.evidenceId, resolved.projectScope);
          packMembers.push({
            evidence_id: resolved.evidenceId,
            document_id: resolved.documentId,
            relative_path: resolved.relativePath,
            source_sequence: resolved.sourceSequence,
            start_line: resolved.startLine,
            end_line: resolved.endLine,
            range_hash: resolved.rangeHash,
            event_date: resolved.eventDate,
            excerpt: resolved.excerpt,
            project_scope: resolved.projectScope,
          });
          if (resolved.documentId === documentId) {
            // 过滤后再确认当前定位仍在（范围查询还须落在该范围）。
            const inRange =
              range?.startLine == null ||
              range.endLine == null ||
              (resolved.startLine === range.startLine && resolved.endLine === range.endLine);
            if (inRange) currentDocAnchor = resolved;
          }
        }
        // 全不可见与从无结果表现一致；当前文档自身成员未通过核验的组绝不带出别组。
        if (packMembers.length === 0 || currentDocAnchor == null) continue;
        // 可见成员身份完全相同的重复组只投影一次（A→B→A 平行组、隐藏成员不造重复）；
        // 若先遇到含隐藏成员的降级组、后遇到同可见成员全可见组，必须用非降级组覆盖，
        // 避免隐藏成员抹掉合法组的真实主题/目标或造成遍历序侧信号（AC-R22-04）。
        const identity = [...packMembers].map(memberIdentityKey).sort().join("|");
        const reduced = rawMembers.length !== packMembers.length;
        const existing = draftsByIdentity.get(identity);
        if (existing && (!existing.reduced || reduced)) continue;
        const draftEvents = visibleEventsFor(
          listEvidenceGroupEvents(collab, libraryId, groupId),
          memberMap,
          { projectByMember, currentProject },
        );
        draftsByIdentity.set(identity, {
          row: groupRow,
          members: packMembers,
          memberMap,
          projectByMember,
          reduced,
          events: draftEvents,
        });
      }
      const drafts = [...draftsByIdentity.values()];
      // 锚位残留吸收：已过滤组的组级内容已全部按可见内容重算或省略，若其所有可见成员
      // 都已被其他组带出，整组不再投影——不新增「所选原段」重复行，组计数与提示在隐藏
      // 成员加入前后保持不变（AC-R9-16 / AC-R22-04「不能从计数猜出隐藏资料」）。仅剩
      // 锚位自身的已过滤组（无其他组带出）照常投影，按单条原文呈现（AC-R22-04）。
      const anchorCountByEvidence = new Map<string, number>();
      for (const draft of drafts) {
        for (const member of draft.members) {
          anchorCountByEvidence.set(
            member.evidence_id,
            (anchorCountByEvidence.get(member.evidence_id) ?? 0) + 1,
          );
        }
      }
      const projected = drafts.filter(
        (draft) =>
          !draft.reduced ||
          !draft.members.every(
            (member) => (anchorCountByEvidence.get(member.evidence_id) ?? 0) >= 2,
          ),
      );
      // 两轮装配：先收集可见事件 ID 与可见文档 ID，再统一脱敏原因（编号不外泄）。
      for (const draft of projected) {
        for (const event of draft.events) eventIdsInPack.add(event.event_id);
        for (const member of draft.members) memberDocIdsInPack.add(member.document_id);
      }
      for (const draft of projected) {
        const reduced = draft.reduced;
        groups.push({
          group_id: draft.row.group_id,
          // 已过滤组：主题按可见成员重算，理由/状态原因/目标角色省略（存量自由文本覆盖）。
          topic: reduced ? visibleGroupTopic(draft.members) : draft.row.topic,
          target_ref:
            reduced || !draft.memberMap.has(draft.row.target_ref) ? "" : draft.row.target_ref,
          rationale: reduced ? "" : draft.row.rationale,
          status: (reduced
            ? recomputedGroupStatus(draft.events)
            : draft.row.status) as KnowledgePack["groups"][number]["status"],
          status_reason: reduced
            ? ""
            : scrubReason(draft.row.status_reason, memberDocIdsInPack, eventIdsInPack),
          analysis_status: draft.row
            .analysis_status as KnowledgePack["groups"][number]["analysis_status"],
          analysis_reason: draft.row.analysis_reason,
          members: draft.members,
        });
        for (const event of draft.events) {
          events.push({
            event_id: event.event_id,
            group_id: draft.row.group_id,
            event_type: event.event_type as KnowledgePack["events"][number]["event_type"],
            status: event.status as KnowledgePack["events"][number]["status"],
            status_reason: reduced
              ? ""
              : scrubReason(event.status_reason, memberDocIdsInPack, eventIdsInPack),
            source_evidence_id: event.source_evidence_id,
            source_sequence: event.source_sequence,
            target_evidence_id: event.target_evidence_id ?? null,
            target_sequence: event.target_sequence ?? null,
            depends_on_event_id: event.depends_on_event_id ?? null,
            rationale: reduced ? "" : event.rationale,
          });
        }
      }
      const pack = {
        library_id: libraryId,
        generated_at: new Date().toISOString(),
        history_started_at: getEvidenceHistoryStart(collab, libraryId),
        groups,
        events,
      };
      // 程序一致性硬保证：跨记录不一致属内部缺陷，fail-closed 拒绝外发。
      const parsed = KnowledgePackSchema.safeParse(pack);
      if (!parsed.success) {
        throw new CheesesError(
          422,
          "EVIDENCE_PACK_INCONSISTENT",
          "知识包投影一致性校验失败，已拒绝返回。",
        );
      }
      return parsed.data;
    },
  };
}
