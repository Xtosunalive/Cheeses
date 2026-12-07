import type { AuditChainVerifyResponse } from "@cheeses/shared";
import type { AuditChainManager } from "../../core/audit-chain.js";

/**
 * 哈希审计链完整性核验服务门面（AC-R15-03）。
 */
export class AuditChainService {
  constructor(private readonly auditChain: AuditChainManager) {}

  verifyChain(): AuditChainVerifyResponse {
    return this.auditChain.verifyChain();
  }
}
