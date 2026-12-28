import type {
  AccessPolicy,
  IgnorePathEntry,
  ProblemFileIssueKind,
  ProblemFileItem,
  ProblemFilePiiHit,
  ProblemFilesResponse,
} from "@cheeses/shared";
import { isBlacklistedRelPath } from "../../core/ignore-paths.js";
import { type ActorFilter, canActorSeeAuthor } from "../../core/member-source-dirs.js";
import { isPassageDocAuthorizedForMcp } from "../../core/passage-exposure.js";
import type { ReadModelStore, RuntimeDocument } from "../../core/read-model.js";

/**
 * 「数据源 → 问题文件」聚合服务（v3.6 M36 / R23 / D22）：
 * - 按文件汇总收录失败与 PII（点击时实时计算命中行号直达原段），已退役旧手工关联失配；
 * - 区分授权元数据与可读正文（`readable`）：未挂载/无正文的收录失败仍可报告，但不提供虚假跳转；
 * - 对外状态取现有知识域级 MCP 授权状态（`exposed_via_domain | not_exposed | restricted`）。
 */

export type PiiLineScanner = (markdown: string) => ProblemFilePiiHit[];

export class PassageIssuesService {
  constructor(
    private readonly store: ReadModelStore,
    private readonly scanPiiLines?: PiiLineScanner,
  ) {}

  listProblemFiles(actor?: ActorFilter): ProblemFilesResponse {
    const accessPolicy = this.store.getAccessPolicyState().access_policy;
    const allowedDomainIds = new Set(accessPolicy.mcp_exposure.allowed_domain_ids);
    const ontology = this.store.getOntology();
    const ignorePaths = ontology.ignore_paths;
    const domainNameById = new Map(ontology.domains.map((d) => [d.id, d.name] as const));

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

    const items: ProblemFileItem[] = [];
    for (const doc of this.store.documentsById.values()) {
      if (!canActorSeeAuthor(actor, doc.document.author_user_id)) continue;
      if (doc.document.excluded_by_blacklist) continue;
      if (isBlacklistedRelPath(doc.document.relative_path, ignorePaths)) continue;

      const issues: ProblemFileIssueKind[] = [];
      let ingestError: string | null = null;
      const isMounted = doc.document.mount_status === "mounted";
      if (!isMounted) {
        issues.push("ingest_failure");
        ingestError = "文件未挂载或读取失败";
      }

      const readable = isMounted && typeof doc.content_markdown === "string";
      const piiHits: ProblemFilePiiHit[] = [];
      if (doc.pii_tagged) {
        issues.push("pii");
        if (readable && this.scanPiiLines) {
          piiHits.push(...this.scanPiiLines(doc.content_markdown!));
        }
      }

      if (issues.length === 0) continue;

      const exposure = this.computeExposure(
        doc,
        docDomainIds,
        allowedDomainIds,
        domainNameById,
        accessPolicy,
        ignorePaths,
      );
      items.push({
        document_id: doc.document.id,
        relative_path: doc.document.relative_path,
        title: doc.document.title,
        issues,
        readable,
        ingest_error: ingestError,
        pii_hits: piiHits,
        external_exposure_status: exposure.status,
        exposed_domains: exposure.domains,
      });
    }

    items.sort((a, b) => a.relative_path.localeCompare(b.relative_path));
    return { items, total: items.length };
  }

  private computeExposure(
    doc: RuntimeDocument,
    docDomainIds: Map<string, Set<string>>,
    allowedDomainIds: Set<string>,
    domainNameById: Map<string, string>,
    accessPolicy: AccessPolicy,
    ignorePaths: readonly IgnorePathEntry[],
  ): {
    status: ProblemFileItem["external_exposure_status"];
    domains: string[];
  } {
    if (doc.pii_tagged) {
      return { status: "restricted", domains: [] };
    }
    const primaryOwnerUserId = this.store.getDefaultOwnerUserId?.() ?? null;
    const exposedNames: string[] = [];
    const docDomains = docDomainIds.get(doc.document.id);
    if (docDomains) {
      for (const dId of docDomains) {
        if (allowedDomainIds.has(dId)) {
          exposedNames.push(domainNameById.get(dId) ?? dId);
        }
      }
    }
    const passageLabel = "MCP 目录原段授权";
    if (
      isPassageDocAuthorizedForMcp(doc.document, accessPolicy, ignorePaths, primaryOwnerUserId) &&
      !exposedNames.includes(passageLabel)
    ) {
      exposedNames.push(passageLabel);
    }
    if (exposedNames.length === 0) {
      return { status: "not_exposed", domains: [] };
    }
    return { status: "exposed_via_domain", domains: exposedNames };
  }
}
