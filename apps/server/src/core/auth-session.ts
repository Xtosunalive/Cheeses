import crypto from "node:crypto";
import type Database from "better-sqlite3";
import type { CookieSecureMode } from "../boot/config.js";

export const SESSION_COOKIE_NAME = "cheeses_sid";
const DEFAULT_TTL_SECONDS = 7 * 24 * 3600;
const RATE_LIMIT_WINDOW_MS = 5 * 60 * 1000;
const RATE_LIMIT_MAX_FAILURES = 10;

export class LoginRateLimiter {
  private readonly failures = new Map<string, number[]>();

  isBlocked(key: string, nowMs = Date.now()): boolean {
    const timestamps = this.prune(key, nowMs);
    return timestamps.length >= RATE_LIMIT_MAX_FAILURES;
  }

  recordFailure(key: string, nowMs = Date.now()): void {
    const timestamps = this.prune(key, nowMs);
    timestamps.push(nowMs);
    this.failures.set(key, timestamps);
  }

  clear(key: string): void {
    this.failures.delete(key);
  }

  private prune(key: string, nowMs: number): number[] {
    const cutoff = nowMs - RATE_LIMIT_WINDOW_MS;
    const recent = (this.failures.get(key) ?? []).filter((ts) => ts > cutoff);
    if (recent.length === 0) {
      this.failures.delete(key);
    } else {
      this.failures.set(key, recent);
    }
    return recent;
  }
}

export class SessionManager {
  private readonly getDb: () => Database.Database;
  private readonly secret: string;

  constructor(
    dbOrProvider: Database.Database | { readonly db: Database.Database },
    configuredSecret: string,
  ) {
    this.getDb = "db" in dbOrProvider ? () => dbOrProvider.db : () => dbOrProvider;
    this.secret = configuredSecret || crypto.randomBytes(32).toString("hex");
  }

  private get db(): Database.Database {
    return this.getDb();
  }

  createSession(accountId: string, ttlSeconds = DEFAULT_TTL_SECONDS): string {
    const sessionId = crypto.randomUUID();
    const nowSec = Math.floor(Date.now() / 1000);
    const expiresAt = nowSec + ttlSeconds;
    this.db
      .prepare(
        `INSERT INTO auth_sessions (session_id, account_id, expires_at, revoked_at, created_at)
         VALUES (?, ?, ?, NULL, ?)`,
      )
      .run(sessionId, accountId, expiresAt, nowSec);
    return this.signSessionId(sessionId);
  }

  verifySignedCookie(rawCookieValue: string): { sessionId: string; accountId: string } | null {
    const dotIdx = rawCookieValue.indexOf(".");
    if (dotIdx <= 0) {
      return null;
    }
    const sessionId = rawCookieValue.slice(0, dotIdx);
    const sig = rawCookieValue.slice(dotIdx + 1);
    const expectedSig = this.computeHmac(sessionId);
    const sigBuf = Buffer.from(sig, "utf8");
    const expectedBuf = Buffer.from(expectedSig, "utf8");
    if (sigBuf.length !== expectedBuf.length || !crypto.timingSafeEqual(sigBuf, expectedBuf)) {
      return null;
    }
    const nowSec = Math.floor(Date.now() / 1000);
    const row = this.db
      .prepare(
        `SELECT session_id, account_id, expires_at, revoked_at
         FROM auth_sessions WHERE session_id = ?`,
      )
      .get(sessionId) as
      | { session_id: string; account_id: string; expires_at: number; revoked_at: number | null }
      | undefined;
    if (!row || row.revoked_at !== null || row.expires_at <= nowSec) {
      return null;
    }
    return { sessionId: row.session_id, accountId: row.account_id };
  }

  revokeSession(rawCookieValue: string): void {
    const verified = this.verifySignedCookie(rawCookieValue);
    if (!verified) {
      return;
    }
    const nowSec = Math.floor(Date.now() / 1000);
    this.db
      .prepare("UPDATE auth_sessions SET revoked_at = ? WHERE session_id = ?")
      .run(nowSec, verified.sessionId);
  }

  buildSetCookieHeader(
    signedValue: string,
    secureMode: CookieSecureMode,
    isHttpsRequest: boolean,
  ): string {
    const useSecure = secureMode === "true" || (secureMode === "auto" && isHttpsRequest);
    const parts = [
      `${SESSION_COOKIE_NAME}=${encodeURIComponent(signedValue)}`,
      "HttpOnly",
      "SameSite=Lax",
      "Path=/",
      `Max-Age=${DEFAULT_TTL_SECONDS}`,
    ];
    if (useSecure) {
      parts.push("Secure");
    }
    return parts.join("; ");
  }

  buildClearCookieHeader(secureMode: CookieSecureMode, isHttpsRequest: boolean): string {
    const useSecure = secureMode === "true" || (secureMode === "auto" && isHttpsRequest);
    const parts = [`${SESSION_COOKIE_NAME}=`, "HttpOnly", "SameSite=Lax", "Path=/", "Max-Age=0"];
    if (useSecure) {
      parts.push("Secure");
    }
    return parts.join("; ");
  }

  private signSessionId(sessionId: string): string {
    return `${sessionId}.${this.computeHmac(sessionId)}`;
  }

  private computeHmac(sessionId: string): string {
    return crypto.createHmac("sha256", this.secret).update(sessionId).digest("hex");
  }
}

export function extractCookieValue(cookieHeader: string | undefined, name: string): string | null {
  if (!cookieHeader) return null;
  for (const segment of cookieHeader.split(";")) {
    const trimmed = segment.trim();
    const eqIdx = trimmed.indexOf("=");
    if (eqIdx <= 0) continue;
    const key = trimmed.slice(0, eqIdx).trim();
    if (key === name) {
      return decodeURIComponent(trimmed.slice(eqIdx + 1).trim());
    }
  }
  return null;
}
