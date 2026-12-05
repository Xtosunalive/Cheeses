import {
  type AccessPolicy,
  DEFAULT_DOMAIN_ID,
  type Domain,
  type OntologyFile,
} from "@cheeses/shared";

/**
 * v1.3 旧库保守无损迁移纯函数（ADR-073，契约 06 §2.1 兼容性说明）：
 * - 读路径（`store.setOntology` 装载磁盘真身时）：旧 `ontology.yaml` 缺 `access_policy`
 *   仅在内存派生保守兼容态——`mcp_exposure` 继承旧 `ai_accessible === true` 的**非默认
 *   自定义域**；`ai_processing` 仅收集这些域上**显式绑定**的 `linked_dir_prefixes /
 *   linked_doc_ids`；绝不放大仅 `match_tags` 或默认域开启的旧配置（零静默扩权）。
 *   **启动零磁盘写**。
 * - 写路径（Command 对 `ontology/ontology.yaml` 的正式写盘）：`upgradeOntologyForWrite`
 *   在同一原子写内补写生效态 `access_policy` 并剔除全部 `domains[].ai_accessible`
 *   （旧字段写盘不再产出，零兼容层）。
 * 零 I/O：所有函数只做纯数据变换。
 */

/** 旧库只读兼容字段判定：非默认自定义域且显式 `ai_accessible === true`。 */
function isLegacyAuthorizedCustomDomain(domain: Domain): boolean {
  return domain.id !== DEFAULT_DOMAIN_ID && domain.ai_accessible === true;
}

/** 由旧 `domains[].ai_accessible` 派生保守兼容态 access_policy（绝不放大模糊标签/默认域）。 */
function deriveLegacyAccessPolicy(domains: readonly Domain[]): AccessPolicy {
  const authorized = domains.filter(isLegacyAuthorizedCustomDomain);
  const allowedDirPrefixes = new Set<string>();
  const allowedDocIds = new Set<string>();
  for (const domain of authorized) {
    for (const prefix of domain.linked_dir_prefixes) {
      allowedDirPrefixes.add(prefix);
    }
    for (const docId of domain.linked_doc_ids) {
      allowedDocIds.add(docId);
    }
  }
  return {
    ai_processing: {
      allowed_dir_prefixes: [...allowedDirPrefixes],
      allowed_doc_ids: [...allowedDocIds],
    },
    mcp_exposure: {
      allowed_domain_ids: authorized.map((domain) => domain.id),
    },
  };
}

export interface EffectiveOntologyResult {
  /** 内存生效态：旧库补齐派生 access_policy（仅在内存，绝不写盘）。 */
  readonly ontology: OntologyFile;
  /** true 表示生效态来自旧库（磁盘真身缺 `access_policy` 块）内存保守派生。 */
  readonly migrated_from_legacy: boolean;
}

/**
 * 读路径统一入口：磁盘装载的 ontology → 内存生效态（缺 `access_policy` 时补派生）。
 * 已带 `access_policy` 的文件原样返回（零拷贝、零派生、`migrated_from_legacy=false`）。
 */
export function withEffectiveAccessPolicy(ontology: OntologyFile): EffectiveOntologyResult {
  if (ontology.access_policy !== undefined) {
    return { ontology, migrated_from_legacy: false };
  }
  return {
    ontology: { ...ontology, access_policy: deriveLegacyAccessPolicy(ontology.domains) },
    migrated_from_legacy: true,
  };
}

/**
 * 写路径统一入口：任何经 Command 对 `ontology.yaml` 的正式写盘前调用——在同一原子写内
 * 升级为新格式：补写生效态 `access_policy`（旧库派生态或全空 Fail-Closed）+ 剔除全部
 * `domains[].ai_accessible` 废弃字段（写盘不再产出）。
 */
export function upgradeOntologyForWrite(ontology: OntologyFile): OntologyFile {
  const { ontology: effective } = withEffectiveAccessPolicy(ontology);
  const domains = effective.domains.map((domain) => {
    if (domain.ai_accessible === undefined) {
      return domain;
    }
    const { ai_accessible: _legacy, ...rest } = domain;
    return rest;
  });
  return { ...effective, domains };
}
