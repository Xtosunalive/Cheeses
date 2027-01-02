import { API_PATHS, BootstrapOwnerRequestSchema, LoginRequestSchema } from "@cheeses/shared";
import { Hono } from "hono";
import { AuthDomainService } from "../domains/org/index.js";
import { type AppEnv, parseJsonBody } from "./helpers.js";

type AuthDeps = ConstructorParameters<typeof AuthDomainService>;

function isHttpsReq(
  headers: (name: string) => string | undefined,
  rawUrl: string,
  trustProxy: boolean,
): boolean {
  if (trustProxy) {
    const proto = headers("x-forwarded-proto")?.toLowerCase();
    if (proto === "https") return true;
  }
  return rawUrl.startsWith("https://");
}

function extractClientIp(
  headers: (name: string) => string | undefined,
  trustProxy: boolean,
  remoteAddress?: string,
): string {
  if (trustProxy) {
    const forwarded = headers("x-forwarded-for");
    if (forwarded) {
      const first = forwarded.split(",")[0]?.trim();
      if (first) return first;
    }
    const realIp = headers("x-real-ip")?.trim();
    if (realIp) return realIp;
  }
  return remoteAddress?.trim() || "127.0.0.1";
}

function readSocketRemoteAddress(env: unknown): string | undefined {
  const incoming = (env as { incoming?: { socket?: { remoteAddress?: string } } } | undefined)
    ?.incoming;
  return incoming?.socket?.remoteAddress;
}

/**
 * 认证与会话路由（契约 07 §4.2 / Rule 8b-1 / Rule 9 豁免 login & logout）。
 */
export function createAuthRoutes(
  authStack: AuthDeps[0],
  collab: AuthDeps[1],
  auditChain: AuthDeps[2],
) {
  const service = new AuthDomainService(authStack, collab, auditChain);
  const getTrustProxy = () => authStack.config.trustProxy;

  return new Hono<AppEnv>()
    .get(API_PATHS.AUTH_STATUS, (c) => {
      return c.json(service.getStatus(c.req.header("cookie")), 200);
    })
    .post(API_PATHS.AUTH_BOOTSTRAP_OWNER, async (c) => {
      const body = await parseJsonBody(c, BootstrapOwnerRequestSchema);
      const result = service.bootstrapOwner(
        body,
        isHttpsReq((n) => c.req.header(n), c.req.url, getTrustProxy()),
      );
      c.header("Set-Cookie", result.setCookieHeader);
      return c.json(result.body, 200);
    })
    .post(API_PATHS.AUTH_LOGIN, async (c) => {
      const body = await parseJsonBody(c, LoginRequestSchema);
      const trustProxy = getTrustProxy();
      const result = service.login(
        body,
        extractClientIp((n) => c.req.header(n), trustProxy, readSocketRemoteAddress(c.env)),
        isHttpsReq((n) => c.req.header(n), c.req.url, trustProxy),
      );
      c.header("Set-Cookie", result.setCookieHeader);
      return c.json(result.body, 200);
    })
    .post(API_PATHS.AUTH_LOGOUT, (c) => {
      const { clearCookieHeader } = service.logout(
        c.req.header("cookie"),
        isHttpsReq((n) => c.req.header(n), c.req.url, getTrustProxy()),
      );
      c.header("Set-Cookie", clearCookieHeader);
      return c.json({ ok: true }, 200);
    })
    .get(API_PATHS.AUTH_OIDC_LOGIN, async (c) => {
      const url = await service.createOidcLoginUrl();
      return c.redirect(url, 302);
    })
    .get(API_PATHS.AUTH_OIDC_CALLBACK, async (c) => {
      const result = await service.completeOidcCallback(
        new URL(c.req.url),
        isHttpsReq((n) => c.req.header(n), c.req.url, getTrustProxy()),
      );
      c.header("Set-Cookie", result.setCookieHeader);
      return c.json(result.body, 200);
    });
}
