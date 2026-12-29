import {
  type AuditChainVerifyResponse,
  type AuditEntriesQuery,
  type AuditEntriesResponse,
  type AuthContext,
  CheesesError,
} from "@cheeses/shared";
import type { AuditChainManager } from "../../core/audit-chain.js";
import type { ReadModelStore } from "../../core/read-model.js";

/**
 * 哈希审计链完整性核验服务门面（AC-R15-03）。
 */
export class AuditChainService {
  constructor(
    private readonly auditChain: AuditChainManager,
    private readonly store?: ReadModelStore,
  ) {}

  verifyChain(): AuditChainVerifyResponse {
    return this.auditChain.verifyChain();
  }

  listOperationEntries(query: AuditEntriesQuery, auth: AuthContext): AuditEntriesResponse {
    if (auth.kind !== "user") {
      throw new CheesesError(403, "ROLE_FORBIDDEN", "仅工作台成员可查看操作记录。");
    }
    const rows = this.auditChain.listAllEntries();
    const isOwner = auth.system_role === "owner";
    const isSteward = auth.steward_domain_ids.length > 0;
    const visible = rows.filter((row): row is typeof row & { risk_tier: "L1" | "L2" | "L3" } => {
      if (row.risk_tier !== "L1" && row.risk_tier !== "L2" && row.risk_tier !== "L3") {
        return false;
      }
      if (isOwner) return true;
      if (!isSteward) return row.actor_user_id === auth.user_id;
      return this.resolveTargetDomainIds(row.target_ref).some((domainId) =>
        auth.steward_domain_ids.includes(domainId),
      );
    });
    return {
      items: visible.slice(0, query.limit ?? 50),
      total: visible.length,
      scope: isOwner ? "owner_all" : isSteward ? "steward_domains" : "actor_only",
    };
  }

  private resolveTargetDomainIds(targetRef: string): readonly string[] {
    const store = this.store;
    if (!store) return [];
    const concept = store.getConceptById(targetRef);
    if (concept) return concept.concept.domain_ids;
    const relation = store.getRelationById(targetRef);
    if (relation) {
      return [
        ...new Set([
          ...(store.getConceptById(relation.source_id)?.concept.domain_ids ?? []),
          ...(store.getConceptById(relation.target_id)?.concept.domain_ids ?? []),
        ]),
      ];
    }
    return store.documentsById.get(targetRef)?.resolved_domain_ids ?? [];
  }
}
