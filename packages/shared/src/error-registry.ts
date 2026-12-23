import type { ErrorCode } from "./errors.js";

/**
 * Single source of truth mapping every ErrorCode to its HTTP status code and a
 * user-facing Chinese message (contract 07 §2.3). User messages MUST stay free of
 * internal jargon (sha256 / VAL-* / ReadModel etc.).
 *
 * apps/server/test/core/error-registry.test.ts statically cross-checks every
 * `new CheesesError(<status>, "<code>")` literal pair in apps/server/src against
 * this registry, so any drift turns the gate red.
 */
export const ERROR_REGISTRY: Record<ErrorCode, { status: number; userMessage: string }> = {
  PATH_FORBIDDEN: {
    status: 403,
    userMessage: "没有权限访问该位置，本次请求已被安全拦截。",
  },
  NOT_FOUND: {
    status: 404,
    userMessage: "目标内容不存在或已被移除。",
  },
  CONFLICT_DISK_MODIFIED: {
    status: 409,
    userMessage: "该内容刚被其他窗口修改，请先查看最新版本并合并改动后再保存。",
  },
  PAYLOAD_TOO_LARGE: {
    status: 413,
    userMessage: "文件超过 10 MB 大小限制，请拆分后再导入。",
  },
  VALIDATION_ERROR: {
    status: 422,
    userMessage: "提交的内容未通过检查，请按提示修正后重试。",
  },
  UNSUPPORTED_SPEC_VERSION: {
    status: 422,
    userMessage: "该文件的版本格式不受当前应用支持，请升级应用或调整文件版本标记。",
  },
  MCP_UNAUTHORIZED: {
    status: 401,
    userMessage: "本机访问令牌缺失或无效，请求已被严拒（不降级）。请在本机设置页重新复制令牌。",
  },
  ROLE_FORBIDDEN: {
    status: 403,
    userMessage: "当前账号没有执行该操作的权限。",
  },
  AI_SCOPE_FORBIDDEN: {
    status: 403,
    userMessage: "目标内容所属知识域未开放云端处理，已按授权边界拦截本次请求。",
  },
  DEFAULT_DOMAIN_LOCKED: {
    status: 409,
    userMessage: "默认知识域不可删除，仅可编辑其名称与简介。",
  },
  PII_PATTERN_INVALID: {
    status: 422,
    userMessage: "自定义匹配规则的正则表达式语法有误，请修正后重试。",
  },
  AI_ENDPOINT_ERROR: {
    status: 502,
    userMessage: "模型服务返回了无法解析的响应，请检查模型端点配置后重试。",
  },
  AI_ENDPOINT_UNREACHABLE: {
    status: 503,
    userMessage: "暂时无法连接模型服务，请确认服务已启动或网络可用后重试。",
  },
  AI_ENDPOINT_TIMEOUT: {
    status: 504,
    userMessage: "模型服务响应超时，请稍后重试或在配置中调大超时时间。",
  },
  AI_CONSENT_REQUIRED: {
    status: 403,
    userMessage: "本文档尚未加入「语义编译 → 允许范围」，需要你确认后才能发送至云端模型分析。",
  },
  CONFIG_ERROR: {
    status: 500,
    userMessage: "本地服务配置有误，无法继续运行，请检查启动配置。",
  },
  INTERNAL_ERROR: {
    status: 500,
    userMessage: "本地服务遇到内部错误，请稍后重试。",
  },
  UNAUTHORIZED: {
    status: 401,
    userMessage: "未登录或会话已失效，请重新登录。",
  },
  OIDC_ACCOUNT_UNBOUND: {
    status: 403,
    userMessage: "该单点登录账号尚未绑定本系统活跃人员，请联系管理员在后台绑定。",
  },
  BOOTSTRAP_FORBIDDEN: {
    status: 403,
    userMessage: "系统已完成初始化或引导口令无效，无法创建首个所有者账号。",
  },
  RATE_LIMITED: {
    status: 429,
    userMessage: "登录尝试过于频繁，请 5 分钟后再试。",
  },
  LAST_OWNER_LOCKED: {
    status: 409,
    userMessage: "系统必须至少保留一位活跃的所有者账号，不能停用或降级最后一位所有者。",
  },
  BACKUP_INVALID: {
    status: 422,
    userMessage: "备份归档校验失败，请检查归档完整性与安全格式后重试。",
  },
  BACKUP_HASH_MISMATCH: {
    status: 409,
    userMessage: "恢复确认的归档校验指纹与预检结果不一致，请重新预检后再执行恢复。",
  },
  AUDIT_CHAIN_BROKEN: {
    status: 409,
    userMessage: "审计链完整性校验发现断链或异常篡改记录。",
  },
  AUTHOR_LOCKED_BY_MEMBER_DIR: {
    status: 409,
    userMessage: "该文档位于成员私有目录下，归属作者已由目录规则锁定，无法手动更改。",
  },
  MERGE_CONFLICT: {
    status: 409,
    userMessage: "多人同时修改了相同字段，已拦截保存以防覆盖，请查看冲突明细或转为变更提案。",
  },
  PROPOSAL_SUPERSEDED: {
    status: 409,
    userMessage: "该变更提案所基于的内容已被他人更新，已自动标记为过期，请基于最新版本重新提交。",
  },
  PROPOSAL_NOT_FOUND: {
    status: 404,
    userMessage: "目标变更提案不存在或已被清理。",
  },
  PROPOSAL_INVALID_STATE: {
    status: 409,
    userMessage: "当前变更提案状态不允许执行该操作，请刷新后重试。",
  },
  AI_OUTPUT_TRUNCATED: {
    status: 502,
    userMessage: "模型返回的内容不完整（输出被截断），本次草稿已放弃，请缩小范围或稍后重试。",
  },
  DISCOVERY_JOB_ACTIVE: {
    status: 409,
    userMessage: "已有一次批量 AI 发现正在运行，请等待当前任务完成后再试。",
  },
  LIBRARY_CONFLICT: {
    status: 409,
    userMessage: "知识库路径冲突或当前状态不允许执行该操作，请检查后重试。",
  },
  ACTIVE_LIBRARY_CHANGED: {
    status: 409,
    userMessage: "当前服务已切换至其他知识库，本次写入已拦截，请先保存草稿后刷新页面。",
  },
  EVIDENCE_RUNTIME_CLOSED: {
    status: 409,
    userMessage: "历史记录运行态已关闭，本次晚到写入已拒绝，将在下次有效扫描补记。",
  },
  EVIDENCE_RANGE_INVALID: {
    status: 422,
    userMessage: "证据范围超出原文行数，无法按定位核对。",
  },
  EVIDENCE_RANGE_CHANGED: {
    status: 422,
    userMessage: "原文对应范围已改写，与记录的定位哈希不一致，已拒绝回读。",
  },
  EVIDENCE_CAPTURE_PARTIAL: {
    status: 422,
    userMessage: "历史记录采集部分失败，将在下次有效扫描按幂等规则补缺。",
  },
  EVIDENCE_COMPLETION_INVALID: {
    status: 422,
    userMessage: "本次分析缺少完成所需的版本信息，未记录为已完成。",
  },
  EVIDENCE_GROUP_TOO_SMALL: {
    status: 422,
    userMessage: "候选组可用材料不足，已整组作废。",
  },
  EVIDENCE_MEMBER_FORGED: {
    status: 422,
    userMessage: "候选组成员引用了不存在的材料编号，该组已拒绝。",
  },
  EVIDENCE_TARGET_INVALID: {
    status: 422,
    userMessage: "候选组的指向不在其成员范围内，该组已拒绝。",
  },
  EVIDENCE_EVENT_GROUP_MISSING: {
    status: 422,
    userMessage: "事件候选指向的候选组不存在，写入已拒绝。",
  },
  EVIDENCE_EVENT_MEMBER_FORGED: {
    status: 422,
    userMessage: "事件候选的来源或目标不是该组成员，写入已拒绝。",
  },
  EVIDENCE_EVENT_TARGET_REQUIRED: {
    status: 422,
    userMessage: "事件候选缺少成对的目标成员，写入已拒绝。",
  },
  EVIDENCE_PACK_INCONSISTENT: {
    status: 422,
    userMessage: "对照原文知识包一致性校验失败，已拒绝返回。",
  },
};
