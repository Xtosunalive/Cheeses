const SECRET_PATTERNS: readonly RegExp[] = [
  /Bearer\s+[A-Za-z0-9._-]+/gi,
  /\bsk-[A-Za-z0-9]{12,}\b/g,
  /\bghp_[A-Za-z0-9]{16,}\b/g,
  /(password|secret|token|api_key)\s*[:=]\s*\S+/gi,
];

/**
 * 审计日志脱敏器（模式参考，ADR-089）：清除密钥、Bearer 令牌与口令片段，
 * 避免敏感凭据进入 `hash_audit_entries`。
 */
export function sanitizeAuditDetail(raw: string): string {
  let result = raw.trim();
  for (const pattern of SECRET_PATTERNS) {
    result = result.replace(pattern, "[REDACTED]");
  }
  return result.length > 500 ? `${result.slice(0, 497)}...` : result;
}
