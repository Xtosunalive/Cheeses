import type {
  ProblemFileIssueKind,
  ProblemFileItem,
  ProblemFileNeedsReviewLink,
  ProblemFilePiiHit,
  ProblemFilesResponse,
} from "@cheeses/shared";
import { type ActorFilter, canActorSeeAuthor } from "../../core/member-source-dirs.js";
import type { PassageLinksStore } from "../../core/passage-links-store.js";
import type { ReadModelStore, RuntimeDocument } from "../../core/read-model.js";
import { isDocReadable } from "./read-gate.js";

/**
 * 「数据源 → 问题文件」聚合服务（v3.6 M36 / R23 / `domains/passages/issues-service.ts`）：
 * - 按文件汇总收录失败、PII（点击时实时计算命中行号直达原段）、关联失配 `needs_review`；
 * - 对外状态取现有知识域级 MCP 授权状态（`exposed_via_domain | not_exposed | restricted`）。
 */

export type PiiLineScanner = (markdown: string) => ProblemFilePiiHit[];

export class PassageIssuesService {
  constructor(
    private readonly store: ReadModelStore,
    private readonly linksStore: PassageLinksStore,
    private readonly scanPiiLines?: PiiLineScanner,
  ) {}

  listProblemFiles(actor?: ActorFilter): ProblemFilesResponse {
    const { links, corruptError } = this.linksStore.readAllLinksSafe();
    const accessPolicy = this.store.getAccessPolicyState().access_policy;
    const allowedDomainIds = new Set(accessPolicy.mcp_exposure.allowed_domain_ids);
    const domainNameById = new Map(
      this.store.getOntology().domains.map((d) => [d.id, d.name] as const),
    );

    // 建立 document_id -> 关联已确认概念所属知识域集合
    const docDomainIds = new Map<string, Set<string>>();
    for (const { concept } of this.store.conceptsById.values()) {
      for (const ev of concept.evidence) {
        let set = docDomainIds.get(ev.document_id);
        if (!set) {
          set = new Set();
          docDomainIds.set(ev.document_id, set);
        }
        for (const dId of concept.domain_ids) {
          set.add(dId);
        }
      }
    }

    const needsReviewByDoc = new Map<string, ProblemFileNeedsReviewLink[]>();
    for (const link of links) {
      if (link.status !== "needs_review") continue;
      const srcDoc = this.store.documentsById.get(link.source.document_id);
      const tgtDoc = this.store.documentsById.get(link.target.document_id);

      if (srcDoc && canActorSeeAuthor(actor, srcDoc.document.author_user_id)) {
        const peerReadable = isDocReadable(tgtDoc, actor);
        const list = needsReviewByDoc.get(link.source.document_id) ?? [];
        list.push({
          link_id: link.id,
          side: "source",
          relation_type: link.relation_type,
          exact: link.source.selector.exact,
          last_start_line: link.source.last_start_line,
          last_end_line: link.source.last_end_line,
          peer_document_id: peerReadable ? link.target.document_id : null,
          peer_relative_path: peerReadable
            ? (tgtDoc?.document.relative_path ?? link.target.relative_path)
            : null,
          peer_hidden: !peerReadable,
        });
        needsReviewByDoc.set(link.source.document_id, list);
      }

      if (tgtDoc && canActorSeeAuthor(actor, tgtDoc.document.author_user_id)) {
        const peerReadable = isDocReadable(srcDoc, actor);
        const list = needsReviewByDoc.get(link.target.document_id) ?? [];
        list.push({
          link_id: link.id,
          side: "target",
          relation_type: link.relation_type,
          exact: link.target.selector.exact,
          last_start_line: link.target.last_start_line,
          last_end_line: link.target.last_end_line,
          peer_document_id: peerReadable ? link.source.document_id : null,
          peer_relative_path: peerReadable
            ? (srcDoc?.document.relative_path ?? link.source.relative_path)
            : null,
          peer_hidden: !peerReadable,
        });
        needsReviewByDoc.set(link.target.document_id, list);
      }
    }

    const items: ProblemFileItem[] = [];
    for (const doc of this.store.documentsById.values()) {
      if (!canActorSeeAuthor(actor, doc.document.author_user_id)) continue;
      if (doc.document.excluded_by_blacklist) continue;

      const issues: ProblemFileIssueKind[] = [];
      let ingestError: string | null = null;
      if (doc.document.mount_status !== "mounted") {
        issues.push("ingest_failure");
        ingestError = "文件未挂载或读取失败";
      }

      const piiHits: ProblemFilePiiHit[] = [];
      if (doc.pii_tagged) {
        issues.push("pii");
        if (doc.content_markdown && this.scanPiiLines) {
          piiHits.push(...this.scanPiiLines(doc.content_markdown));
        }
      }

      const nrLinks = needsReviewByDoc.get(doc.document.id) ?? [];
      if (nrLinks.length > 0) {
        issues.push("needs_review");
      }

      if (issues.length === 0) continue;

      const exposure = this.computeExposure(doc, docDomainIds, allowedDomainIds, domainNameById);
      items.push({
        document_id: doc.document.id,
        relative_path: doc.document.relative_path,
        title: doc.document.title,
        issues,
        ingest_error: ingestError,
        pii_hits: piiHits,
        needs_review_links: nrLinks,
        external_exposure_status: exposure.status,
        exposed_domains: exposure.domains,
      });
    }

    items.sort((a, b) => a.relative_path.localeCompare(b.relative_path));
    if (corruptError) {
      console.warn("[PassageIssuesService] passage-links.json corrupt:", corruptError);
      items.unshift({
        document_id: "__cheeses_passage_links__",
        relative_path: ".cheeses/passage-links.json",
        title: "原段关联索引文件",
        issues: ["ingest_failure"],
        ingest_error:
          "关联文件已损坏，无法解析；原段检索已降级为无关联模式，请修复该文件或从备份恢复",
        pii_hits: [],
        needs_review_links: [],
        external_exposure_status: "not_exposed",
        exposed_domains: [],
        target_action: "backup_restore",
      });
    }
    return { items, total: items.length };
  }

  private computeExposure(
    doc: RuntimeDocument,
    docDomainIds: Map<string, Set<string>>,
    allowedDomainIds: Set<string>,
    domainNameById: Map<string, string>,
  ): {
    status: ProblemFileItem["external_exposure_status"];
    domains: string[];
  } {
    if (doc.pii_tagged) {
      return { status: "restricted", domains: [] };
    }
    const docDomains = docDomainIds.get(doc.document.id);
    if (!docDomains || docDomains.size === 0) {
      return { status: "not_exposed", domains: [] };
    }
    const exposedNames: string[] = [];
    for (const dId of docDomains) {
      if (allowedDomainIds.has(dId)) {
        exposedNames.push(domainNameById.get(dId) ?? dId);
      }
    }
    if (exposedNames.length === 0) {
      return { status: "not_exposed", domains: [] };
    }
    return { status: "exposed_via_domain", domains: exposedNames };
  }
}
