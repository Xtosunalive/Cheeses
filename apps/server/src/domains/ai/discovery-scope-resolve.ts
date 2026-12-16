import { CheesesError, type DiscoveryRunRequest } from "@cheeses/shared";
import { isBlacklistedRelPath } from "../../core/ignore-paths.js";
import { type PolicyEgress, evaluatePolicy } from "../../core/policy.js";
import type { ReadModelStore, RuntimeDocument } from "../../core/read-model.js";

/**
 * 范围解析（document/directory/incremental_authorized；拉黑冻结与缺失文档剔除）+
 * 统一策略裁决（v1.3 ADR-073：全部经 `core/policy.evaluatePolicy`）。
 */
export function resolveAuthorizedScopeDocuments(
  store: Pick<
    ReadModelStore,
    "getOntology" | "getAccessPolicyState" | "getDocumentById" | "listDocuments"
  >,
  input: DiscoveryRunRequest,
  options: { readonly egress: PolicyEgress },
): { readonly documents: RuntimeDocument[]; readonly consentedDocIds: readonly string[] } {
  const ignorePaths = store.getOntology().ignore_paths;
  const ignorePrefixes = ignorePaths.map((entry) => entry.path_prefix);
  const isActive = (doc: {
    document: { excluded_by_blacklist: boolean; relative_path: string };
  }): boolean =>
    !doc.document.excluded_by_blacklist &&
    !isBlacklistedRelPath(doc.document.relative_path, ignorePaths);
  let documents: RuntimeDocument[];
  if (input.scope === "document") {
    if (!input.document_id) {
      throw new CheesesError(422, "VALIDATION_ERROR", "单篇发现必须指定 document_id。");
    }
    const doc = store.getDocumentById(input.document_id);
    if (!doc || !isActive(doc)) {
      throw new CheesesError(404, "NOT_FOUND", "未找到对应文档，请刷新文档库后重试。");
    }
    documents = [doc];
  } else {
    documents = store.listDocuments().filter(isActive);
  }

  const { access_policy: accessPolicy } = store.getAccessPolicyState();
  const facts = { access_policy: accessPolicy, ignore_path_prefixes: ignorePrefixes };

  if (input.scope === "incremental_authorized") {
    return {
      documents: documents.filter(
        (doc) =>
          evaluatePolicy(
            { kind: "local_owner" },
            "ai.batch_compile",
            {
              kind: "document",
              document_id: doc.document.id,
              relative_path: doc.document.relative_path,
            },
            options.egress,
            facts,
          ).decision === "allow",
      ),
      consentedDocIds: [],
    };
  }

  const admitted: RuntimeDocument[] = [];
  const consentedDocIds: string[] = [];
  for (const doc of documents) {
    const decision = evaluatePolicy(
      { kind: "local_owner" },
      "ai.interactive",
      {
        kind: "document",
        document_id: doc.document.id,
        relative_path: doc.document.relative_path,
      },
      options.egress,
      facts,
    );
    if (decision.decision === "allow") {
      admitted.push(doc);
      continue;
    }
    if (decision.decision === "confirm") {
      if (input.one_time_consent === true) {
        admitted.push(doc);
        consentedDocIds.push(doc.document.id);
        continue;
      }
      throw new CheesesError(
        403,
        "AI_CONSENT_REQUIRED",
        "目标文档尚未加入「语义编译 → 允许范围」，需要你确认后才能发送至云端模型分析（本次未发出任何内容）。",
        {
          details: [{ field: "one_time_consent", message: doc.document.relative_path }],
          remediation: decision.remediation,
        },
      );
    }
    throw new CheesesError(
      403,
      "AI_SCOPE_FORBIDDEN",
      "目标文档位于已排除目录（黑名单），已按安全边界硬拦截本次发现（不会发往云端）。",
      {
        details: [{ field: "scope", message: doc.document.relative_path }],
        remediation: decision.remediation,
      },
    );
  }
  return { documents: admitted, consentedDocIds };
}
