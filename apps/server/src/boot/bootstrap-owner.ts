import crypto from "node:crypto";

/**
 * 首启一次性 Owner 引导口令管理器（D8 / ADR-089）：
 * 当 `accounts` 表为空时生成一次性口令并打印到控制台，首个 Owner 凭此口令
 * 经 `POST /api/auth/bootstrap-owner` 创建账号后立即作废。
 */
export class BootstrapOwnerManager {
  private token: string | null;
  private consumed = false;

  constructor(initialToken?: string) {
    const trimmed = initialToken?.trim();
    this.token = trimmed && trimmed.length > 0 ? trimmed : crypto.randomBytes(24).toString("hex");
  }

  getToken(): string | null {
    return this.consumed ? null : this.token;
  }

  isConsumed(): boolean {
    return this.consumed;
  }

  verifyAndConsume(candidate: string): boolean {
    if (this.consumed || !this.token) {
      return false;
    }
    const expectedBuf = Buffer.from(this.token, "utf8");
    const actualBuf = Buffer.from(candidate.trim(), "utf8");
    if (expectedBuf.length !== actualBuf.length) {
      return false;
    }
    if (!crypto.timingSafeEqual(expectedBuf, actualBuf)) {
      return false;
    }
    this.consumed = true;
    this.token = null;
    return true;
  }
}
