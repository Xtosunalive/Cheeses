import { type AccessPolicy, DEFAULT_DOMAIN_ID } from "@cheeses/shared";
import { matchesIgnorePath } from "./ignore-paths.js";
import { isPathExposedToMcpPassages, resolvePassageExposurePolicy } from "./passage-exposure.js";

/**
 * v1.3 统一策略裁决底座（ADR-073，契约 06 §2.1 / 契约 07 §2.1-§2.2）：
 * 零 I/O 纯函数——全部事实（生效态 access_policy 与黑名单前缀集）由入参携带，
 * 本模块绝不读盘、绝不反向依赖 domains/*（守 Rule 1 / Rule 3），是
 * `documents.ai_batch_allowed` 与 `concepts.mcp_accessible` 两张派生门禁列的
 * **唯一投影来源**，也是 AI 三通道与 MCP 只读消费的唯一裁决入口。
 *
 * 三通道语义（ADR-073）：
 * - `ai.batch_compile`（云端后台语义编译）：仅白名单直通；范围外一律 deny（后台任务
 *   静默拦截，绝不弹确认）；
 * - `ai.interactive`（前台单篇发现 / 概念综述）：白名单直通 allow；范围外非黑名单
 *   confirm（路由层落 `403 AI_CONSENT_REQUIRED` 支持 `one_time_consent` 单次确认）；
 *   黑名单 deny（硬拦截，不可被单次确认越过）；
 * - `mcp.read`（本机 MCP 只读消费）：概念所有所属域均在 `mcp_exposure.allowed_domain_ids`
 *   内**且全部非默认域**才 allow，否则 deny（消费端统一伪装 NOT_FOUND 防存在性泄露）。
 *
 * 本机回环模型分流：`egress = "local_loopback"`（端点主机严格 ∈ {127.0.0.1, localhost, ::1}）
 * 免云端目录白名单、仅守黑名单；`cloud_api` 严守白名单。防 SSRF：10.x / 172.16.x /
 * 192.168.x / 169.254.x / 0.0.0.0 等私网地址一律不算本机回环。黑名单命中恒 deny
 * （本机回环也不例外）。
 *
 * 接缝预留（不实现远期逻辑）：`PolicyActor` 判别联合为 `2.0` 三角色（Contributor 等）
 * 预留；`PolicyTarget.kind` 与 `PolicyFacts` 为 `1.1+` 多源（source_root 维度）与
 * TALOS 动态风险档位预留——现役裁决只消费上文列出的字段。
 */

export const POLICY_CAPABILITIES = [
  "ai.batch_compile",
  "ai.interactive",
  "mcp.read",
  "mcp.passages",
] as const;
export type PolicyCapability = (typeof POLICY_CAPABILITIES)[number];

export const POLICY_EGRESS_KINDS = ["local_loopback", "cloud_api"] as const;
export type PolicyEgress = (typeof POLICY_EGRESS_KINDS)[number];

export const POLICY_DECISIONS = ["allow", "confirm", "deny"] as const;
export type PolicyDecisionKind = (typeof POLICY_DECISIONS)[number];

/**
 * 裁决主体（接缝）：`local_owner`（本机 Web 工作台）与 `ai_consumer`（MCP 只读端）现役；
 * `2.0` 三角色沿 `kind` 判别扩展。v1.3 裁决不按主体分叉——写权已在 API 门收口，
 * MCP 读权由通道谓词收口；本参数仅作四元组接缝与审计归属。
 */
export type PolicyActor =
  | { readonly kind: "local_owner" }
  | { readonly kind: "ai_consumer" }
  | { readonly kind: "reserved_role"; readonly role: string };

/** 裁决客体（判别联合，`1.1+` 多源沿 kind 扩展）：文档按路径/ID 裁决，概念按域与证据路径裁决。 */
export type PolicyTarget =
  | {
      readonly kind: "document";
      readonly document_id: string;
      readonly relative_path: string;
    }
  | {
      readonly kind: "concept";
      readonly concept_id: string;
      readonly domain_ids: readonly string[];
      /** 概念证据文档引用集（含可选 document_id 与 relative_path，供 ai 通道核对黑名单与目录/单文档白名单）。 */
      readonly evidence_docs: ReadonlyArray<{
        readonly document_id?: string;
        readonly relative_path: string;
      }>;
    };

/** 裁决事实袋（纯入参携带，零读盘）：生效态策略 + 黑名单前缀集（default 源规范化前缀）。 */
export interface PolicyFacts {
  readonly access_policy: AccessPolicy;
  readonly ignore_path_prefixes: readonly string[];
}

/** 统一裁决结果：`remediation` 供 403 载荷 remediation 与前端引导文案复用。 */
export interface PolicyDecision {
  readonly decision: PolicyDecisionKind;
  readonly reasons: string[];
  readonly remediation: string;
}

const ALLOW: PolicyDecision = {
  decision: "allow",
  reasons: [],
  remediation: "",
};
const DENY_NOT_IN_MCP_SCOPE: PolicyDecision = {
  decision: "deny",
  reasons: ["概念所属知识域未全部对 MCP 开放（未勾选或含默认域）。"],
  remediation: "如需开放，请到「设置 → MCP → 开放范围」勾选对应知识域（默认域不可开放）。",
};
const DENY_NOT_IN_MCP_PASSAGE_SCOPE: PolicyDecision = {
  decision: "deny",
  reasons: ["原段直达 MCP 暴露未开启或目标目录不在开放目录范围内。"],
  remediation: "如需开放原段检索，请到「设置 → MCP → 原段暴露范围」开启并勾选对应目录。",
};
const DENY_BATCH_OUT_OF_SCOPE: PolicyDecision = {
  decision: "deny",
  reasons: ["目标不在云端语义编译允许范围内，后台任务一律静默拦截。"],
  remediation: "请到「设置 → 语义编译 → 允许范围」把目标所在目录加入允许范围后重试。",
};
const CONFIRM_OUT_OF_SCOPE: PolicyDecision = {
  decision: "confirm",
  reasons: ["目标尚未加入「语义编译 → 允许范围」。"],
  remediation:
    "可选择「仅本次分析」单次放行（记入运行与审计流水、不改策略），或到「设置 → 语义编译 → 允许范围」把所在目录加入允许范围。",
};

function denyBlacklist(): PolicyDecision {
  return {
    decision: "deny",
    reasons: ["目标位于已排除目录（黑名单），任何模型通道一律硬拦截。"],
    remediation:
      "黑名单目录对 AI 完全不可见且不可被单次确认越过；如确需处理，请先在「设置」移除对应排除目录。",
  };
}

function allowLoopback(): PolicyDecision {
  return {
    decision: "allow",
    reasons: [
      "模型端点为本机回环服务（127.0.0.1 / localhost / ::1），免云端目录白名单，仅守黑名单。",
    ],
    remediation: "",
  };
}

function allowWhitelist(): PolicyDecision {
  return { decision: "allow", reasons: ["目标在「语义编译 → 允许范围」内。"], remediation: "" };
}

/** 黑名单命中判定（default 源边界匹配；与 ignore_paths 同一口径）。 */
function isPathBlacklisted(relPath: string, facts: PolicyFacts): boolean {
  return facts.ignore_path_prefixes.some((prefix) => matchesIgnorePath(relPath, prefix));
}

/** 文档/证据路径是否落在云端 AI 白名单内（目录前缀边界匹配或显式文档 ID）。 */
function isDocInCloudWhitelist(
  relPath: string,
  documentId: string | undefined,
  policy: AccessPolicy,
): boolean {
  const inDirPrefix = policy.ai_processing.allowed_dir_prefixes.some((prefix) =>
    matchesIgnorePath(relPath, prefix),
  );
  if (inDirPrefix) {
    return true;
  }
  return documentId !== undefined && policy.ai_processing.allowed_doc_ids.includes(documentId);
}

/** 统一策略裁决（唯一入口；零 I/O，全部事实由 `facts` 携带）。 */
export function evaluatePolicy(
  actor: PolicyActor,
  capability: PolicyCapability,
  target: PolicyTarget,
  egress: PolicyEgress,
  facts: PolicyFacts,
): PolicyDecision {
  void actor; // v1.3 不按主体分叉（见 PolicyActor 注）；保留四元组接缝供 2.0 风险档位扩展

  if (capability === "mcp.read") {
    // MCP 本机只读通道：纯域谓词（与 mcp_accessible 派生列严格同口径），与出网通道无关。
    const allowed = new Set(facts.access_policy.mcp_exposure.allowed_domain_ids);
    const domainIds = target.kind === "concept" ? target.domain_ids : [];
    const pass =
      target.kind === "concept" &&
      domainIds.length > 0 &&
      !domainIds.includes(DEFAULT_DOMAIN_ID) &&
      domainIds.every((id) => allowed.has(id));
    return pass ? ALLOW : DENY_NOT_IN_MCP_SCOPE;
  }

  if (capability === "mcp.passages") {
    if (target.kind !== "document") {
      return DENY_NOT_IN_MCP_PASSAGE_SCOPE;
    }
    if (isPathBlacklisted(target.relative_path, facts)) {
      return denyBlacklist();
    }
    const ignorePaths = facts.ignore_path_prefixes.map((path_prefix) => ({
      source_root: "default",
      path_prefix,
    }));
    const allowed = isPathExposedToMcpPassages(
      target.relative_path,
      resolvePassageExposurePolicy(facts.access_policy),
      ignorePaths,
    );
    return allowed ? ALLOW : DENY_NOT_IN_MCP_PASSAGE_SCOPE;
  }

  // ai 双通道：客体收敛为「文档路径 + 文档 ID」事实（概念取其全部证据文档引用，
  // 同时识别目录前缀白名单与根目录单篇 allowed_doc_ids 白名单）。
  const docFacts: ReadonlyArray<{ relPath: string; docId: string | undefined }> =
    target.kind === "document"
      ? [{ relPath: target.relative_path, docId: target.document_id }]
      : target.evidence_docs.map((ev) => ({
          relPath: ev.relative_path,
          docId: ev.document_id,
        }));

  // 黑名单命中恒 deny（本机回环也不例外；概念证据任一命中即整概念硬拦截）。
  if (docFacts.some((doc) => isPathBlacklisted(doc.relPath, facts))) {
    return denyBlacklist();
  }

  if (egress === "local_loopback") {
    return allowLoopback();
  }

  const allInWhitelist = docFacts.every((doc) =>
    isDocInCloudWhitelist(doc.relPath, doc.docId, facts.access_policy),
  );
  if (allInWhitelist && docFacts.length > 0) {
    return allowWhitelist();
  }
  return capability === "ai.batch_compile" ? DENY_BATCH_OUT_OF_SCOPE : CONFIRM_OUT_OF_SCOPE;
}

/**
 * 模型端点 → 出网通道分类（防 SSRF 唯一真身）：主机名严格 ∈ {127.0.0.1, localhost, ::1}
 * 才算本机回环；10.x / 172.16-31.x / 192.168.x / 169.254.x（链路本地）/ 0.0.0.0 等私网
 * 与未指定地址一律按 `cloud_api` 严守云端白名单，绝不因「内网地址」伪装成本机而免白名单。
 * 解析失败（非法 URL / 非 http(s)）一律 Fail-Closed 按 `cloud_api` 处理。
 */
export function classifyEgress(endpointBaseUrl: string): PolicyEgress {
  let hostname: string;
  try {
    const parsed = new URL(endpointBaseUrl);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
      return "cloud_api";
    }
    hostname = parsed.hostname.toLowerCase();
  } catch {
    return "cloud_api";
  }
  // WHATWG URL 对 IPv6 主机返回带方括号形态（如 "[::1]"），两种形态都归一化比较。
  const normalized =
    hostname.startsWith("[") && hostname.endsWith("]") ? hostname.slice(1, -1) : hostname;
  return normalized === "127.0.0.1" || normalized === "localhost" || normalized === "::1"
    ? "local_loopback"
    : "cloud_api";
}

/** `documents.ai_batch_allowed` 唯一投影（core/policy）：云端 batch_compile 口径 allow → 1。 */
export function projectDocumentAiBatchAllowed(input: {
  readonly documentId: string;
  readonly relativePath: string;
  readonly accessPolicy: AccessPolicy;
  readonly ignorePathPrefixes: readonly string[];
}): 0 | 1 {
  const decision = evaluatePolicy(
    { kind: "local_owner" },
    "ai.batch_compile",
    { kind: "document", document_id: input.documentId, relative_path: input.relativePath },
    "cloud_api",
    { access_policy: input.accessPolicy, ignore_path_prefixes: input.ignorePathPrefixes },
  );
  return decision.decision === "allow" ? 1 : 0;
}

/** `concepts.mcp_accessible` 唯一投影（core/policy）：mcp.read 口径 allow → 1。 */
export function projectConceptMcpAccessible(input: {
  readonly conceptId: string;
  readonly domainIds: readonly string[];
  readonly accessPolicy: AccessPolicy;
}): 0 | 1 {
  const decision = evaluatePolicy(
    { kind: "local_owner" },
    "mcp.read",
    {
      kind: "concept",
      concept_id: input.conceptId,
      domain_ids: input.domainIds,
      evidence_docs: [],
    },
    "local_loopback",
    { access_policy: input.accessPolicy, ignore_path_prefixes: [] },
  );
  return decision.decision === "allow" ? 1 : 0;
}
