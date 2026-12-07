import { CheesesError } from "@cheeses/shared";
import * as oidc from "openid-client";
import type { OidcConfig } from "../boot/config.js";

export interface OidcPendingState {
  readonly codeVerifier: string;
  readonly state: string;
  readonly nonce: string;
  readonly createdAt: number;
}

export interface OidcCallbackIdentity {
  readonly subject: string;
  readonly email?: string;
  readonly emailVerified: boolean;
}

const STATE_TTL_MS = 10 * 60 * 1000;

/**
 * 标准 OIDC Discovery + PKCE 封装（`openid-client@^6`，ADR-089）。
 */
export class OidcAuthenticator {
  private readonly config: OidcConfig;
  private cachedClientConfig: oidc.Configuration | null = null;
  private readonly pendingStates = new Map<string, OidcPendingState>();

  constructor(config: OidcConfig) {
    this.config = config;
  }

  private async getClientConfig(): Promise<oidc.Configuration> {
    if (this.cachedClientConfig) {
      return this.cachedClientConfig;
    }
    const issuerUrl = new URL(this.config.issuer);
    const clientAuth = this.config.clientSecret
      ? oidc.ClientSecretPost(this.config.clientSecret)
      : oidc.None();
    this.cachedClientConfig = await oidc.discovery(
      issuerUrl,
      this.config.clientId,
      this.config.clientSecret || undefined,
      clientAuth,
    );
    return this.cachedClientConfig;
  }

  async createAuthorizationUrl(): Promise<{ url: string; state: string }> {
    this.pruneExpiredStates();
    const clientConfig = await this.getClientConfig();
    const codeVerifier = oidc.randomPKCECodeVerifier();
    const codeChallenge = await oidc.calculatePKCECodeChallenge(codeVerifier);
    const state = oidc.randomState();
    const nonce = oidc.randomNonce();
    this.pendingStates.set(state, {
      codeVerifier,
      state,
      nonce,
      createdAt: Date.now(),
    });
    const url = oidc.buildAuthorizationUrl(clientConfig, {
      redirect_uri: this.config.redirectUri,
      scope: "openid email profile",
      code_challenge: codeChallenge,
      code_challenge_method: "S256",
      state,
      nonce,
    });
    return { url: url.toString(), state };
  }

  async handleCallback(callbackUrl: URL): Promise<OidcCallbackIdentity> {
    const state = callbackUrl.searchParams.get("state") ?? "";
    const pending = this.pendingStates.get(state);
    this.pendingStates.delete(state);
    if (!pending || Date.now() - pending.createdAt > STATE_TTL_MS) {
      throw new CheesesError(401, "UNAUTHORIZED", "单点登录状态无效或已过期，请重新发起登录。");
    }
    const clientConfig = await this.getClientConfig();
    const tokens = await oidc.authorizationCodeGrant(clientConfig, callbackUrl, {
      pkceCodeVerifier: pending.codeVerifier,
      expectedState: pending.state,
      expectedNonce: pending.nonce,
    });
    const claims = tokens.claims();
    if (!claims || typeof claims.sub !== "string" || claims.sub.length === 0) {
      throw new CheesesError(401, "UNAUTHORIZED", "单点登录未返回有效的用户标识。");
    }
    return {
      subject: claims.sub,
      email: typeof claims.email === "string" ? claims.email : undefined,
      emailVerified: claims.email_verified === true,
    };
  }

  private pruneExpiredStates(): void {
    const cutoff = Date.now() - STATE_TTL_MS;
    for (const [key, value] of this.pendingStates.entries()) {
      if (value.createdAt < cutoff) {
        this.pendingStates.delete(key);
      }
    }
  }
}
