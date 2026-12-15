import {
  API_PATHS,
  CheesesError,
  CreatePassageLinkRequestSchema,
  PassageContextQuerySchema,
  PassageSearchQuerySchema,
  RebindPassageLinkRequestSchema,
} from "@cheeses/shared";
import { Hono } from "hono";
import type {
  PassageFollowupsService,
  PassageIssuesService,
  PassageLinksService,
  PassageRetrievalService,
} from "../domains/passages/index.js";
import type { AppEnv } from "./helpers.js";

/**
 * 原段取材、自愿关联与问题文件薄路由（v3.6 M36 / ≤ 200 行）：
 * - 严守 Rule 8b-1 / Rule 9：仅经 domains/passages 门面发起读写，零直引 core/passage-links-store；
 * - 全局 AuthStack + `X-Cheeses-Library-Id` 错库 `409` 由组合根 `app.ts` 统一把守。
 */
export function createPassagesRoutes(
  retrieval: PassageRetrievalService,
  followups: PassageFollowupsService,
  links: PassageLinksService,
  issues: PassageIssuesService,
): Hono<AppEnv> {
  const router = new Hono<AppEnv>();

  router.get(API_PATHS.PASSAGES_SEARCH, async (c) => {
    const rawQuery = c.req.query();
    const parsed = PassageSearchQuerySchema.parse(rawQuery);
    const auth = c.get("auth");
    const result = await retrieval.search(parsed, auth);
    return c.json({
      ...result,
      items: followups.attachFollowupCounts(links.attachLinksToPassages(result.items, auth), auth),
    });
  });

  router.get(API_PATHS.PASSAGE_FOLLOWUPS, (c) => {
    const passageId = c.req.param("id");
    const auth = c.get("auth");
    const result = followups.getFollowups(passageId, auth);
    if (!result) {
      throw new CheesesError(404, "NOT_FOUND", `未找到原段或无权访问：${passageId}`);
    }
    return c.json(result);
  });

  router.get(API_PATHS.PASSAGE_CONTEXT, (c) => {
    const passageId = c.req.param("id");
    const parsed = PassageContextQuerySchema.parse(c.req.query());
    const auth = c.get("auth");
    const ctx = retrieval.getContext(passageId, parsed.before, parsed.after, auth);
    if (!ctx) {
      throw new CheesesError(404, "NOT_FOUND", `未找到原段或无权访问：${passageId}`);
    }
    const [target] = links.attachLinksToPassages([ctx.target], auth);
    return c.json({
      target: target ?? ctx.target,
      before: links.attachLinksToPassages(ctx.before, auth),
      after: links.attachLinksToPassages(ctx.after, auth),
    });
  });

  router.post(API_PATHS.PASSAGE_LINKS, async (c) => {
    const body = CreatePassageLinkRequestSchema.parse(await c.req.json());
    const auth = c.get("auth");
    if (!auth) {
      throw new CheesesError(401, "UNAUTHORIZED", "需要登录后才可创建原段关联。");
    }
    const link = await links.createLink(body, auth);
    return c.json({ link }, 201);
  });

  router.delete(API_PATHS.PASSAGE_LINK_BY_ID, async (c) => {
    const id = c.req.param("id");
    const auth = c.get("auth");
    if (!auth) {
      throw new CheesesError(401, "UNAUTHORIZED", "需要登录后才可撤销原段关联。");
    }
    const res = await links.deleteLink(id, auth);
    return c.json(res);
  });

  router.patch(API_PATHS.PASSAGE_LINK_REBIND, async (c) => {
    const id = c.req.param("id");
    const body = RebindPassageLinkRequestSchema.parse(await c.req.json());
    const auth = c.get("auth");
    if (!auth) {
      throw new CheesesError(401, "UNAUTHORIZED", "需要登录后才可重指认原段关联。");
    }
    const link = await links.rebindLink(id, body, auth);
    return c.json({ link });
  });

  router.get(API_PATHS.PASSAGES_PROBLEM_FILES, (c) => {
    const auth = c.get("auth");
    return c.json(issues.listProblemFiles(auth));
  });

  return router;
}
