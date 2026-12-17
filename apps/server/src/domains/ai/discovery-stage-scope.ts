import type { DiscoveryRunRequest } from "@cheeses/shared";
import { type PolicyEgress, classifyEgress } from "../../core/policy.js";
import type { ReadModelStore, RuntimeDocument } from "../../core/read-model.js";
import type { DiscoveryRunAuditor } from "./discovery-audit.js";
import { resolveAuthorizedScopeDocuments } from "./discovery-run-types.js";

/** 阶段 1：范围解析 + 统一策略裁决 + 单次确认审计落账。 */
export function resolveDiscoveryScopeStage(input: {
  readonly store: ReadModelStore;
  readonly auditor: DiscoveryRunAuditor;
  readonly request: DiscoveryRunRequest;
  readonly slotBaseUrl: string;
}): {
  readonly egress: PolicyEgress;
  readonly documents: RuntimeDocument[];
} {
  const egress = classifyEgress(input.slotBaseUrl);
  const { documents, consentedDocIds } = resolveAuthorizedScopeDocuments(
    input.store,
    input.request,
    { egress },
  );
  if (consentedDocIds.length > 0) {
    input.auditor.appendConsentAudit(consentedDocIds, egress);
  }
  return { egress, documents };
}
