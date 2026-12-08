import {
  API_PATHS,
  CheesesError,
  type DiscoveryJob,
  DiscoveryRunRequestSchema,
  TestAiModelRequestSchema,
  UpdateAiModelsRequestSchema,
  WikiDraftRequestSchema,
} from "@cheeses/shared";
import type { AuthContext } from "@cheeses/shared";
import { Hono } from "hono";
import { logger } from "../core/logger.js";
import { canActorSeeAuthor } from "../core/member-source-dirs.js";
import type { DiscoveryJobRunner } from "../domains/ai/discovery-job-runner.js";
import type { DiscoveryPipeline } from "../domains/ai/discovery-pipeline.js";
import type { AiService } from "../domains/ai/index.js";
import type { WikiDrafter } from "../domains/ai/wiki-drafter.js";
import type { TalosGovernanceGate } from "../domains/governance/index.js";
import { type AppEnv, parseJsonBody } from "./helpers.js";
import { requireLocalOwner } from "./middleware/auth.js";

/**
 * AI 引擎 routes（契约 07 §2.2，仅 LocalOwner 读面 + M9/M22 两阶段发现/异步发现作业/综述起草；AI/PII 严禁写真身）。
 */

/** 非 Owner 视角的作业投影：仅保留请求者可见（作者归属）的失败明细，他人条目整条剔除。 */
function scopeJobForActor(
  job: DiscoveryJob | null,
  auth: AuthContext,
  resolveAuthorUserId: (documentId: string) => string | null | undefined,
): DiscoveryJob | null {
  if (!job || job.doc_errors.length === 0) {
    return job;
  }
  const visibleErrors = job.doc_errors.filter((err) =>
    canActorSeeAuthor(auth, resolveAuthorUserId(err.document_id)),
  );
  if (visibleErrors.length === job.doc_errors.length) {
    return job;
  }
  return { ...job, doc_errors: visibleErrors, failed_docs: visibleErrors.length };
}

export function createAiRoutes(
  ai: AiService,
  discovery: DiscoveryPipeline,
  wiki: WikiDrafter,
  talos?: TalosGovernanceGate,
  discoveryJobs?: DiscoveryJobRunner,
) {
  const resolveVisibleJob = (job: DiscoveryJob | null, auth: AuthContext): DiscoveryJob | null =>
    discoveryJobs
      ? scopeJobForActor(job, auth, (docId) => discoveryJobs.getDocErrorAuthorUserId(docId))
      : job;

  return new Hono<AppEnv>()
    .get(API_PATHS.AI_STATUS, (c) => {
      return c.json(ai.getStatus(), 200);
    })
    .post(API_PATHS.AI_MODELS_TEST, async (c) => {
      const body = await parseJsonBody(c, TestAiModelRequestSchema);
      const result = await ai.testModel(body);
      return c.json(result, 200);
    })
    .patch(API_PATHS.SETTINGS_AI_MODELS, async (c) => {
      requireLocalOwner(c.get("auth"));
      const body = await parseJsonBody(c, UpdateAiModelsRequestSchema);
      const result = ai.updateAiModels(body);
      return c.json(result, 200);
    })
    .post(API_PATHS.AI_DISCOVERY_RUN, async (c) => {
      const auth = requireLocalOwner(c.get("auth"));
      const body = await parseJsonBody(c, DiscoveryRunRequestSchema);
      talos?.assertAiDiscoveryAccess(body, auth);
      const result = await discovery.runDiscovery(body);
      if (talos) {
        try {
          talos.routeCrossAuthorSynonymClusters(auth);
        } catch (err) {
          logger.warn(
            { err, run_id: result.run_id },
            "跨作者同义归并提案路由失败（发现结果不受影响）",
          );
        }
      }
      return c.json(result, 200);
    })
    .post(API_PATHS.AI_DISCOVERY_JOBS, async (c) => {
      const auth = requireLocalOwner(c.get("auth"));
      const body = await parseJsonBody(c, DiscoveryRunRequestSchema);
      talos?.assertAiDiscoveryAccess(body, auth);
      if (!discoveryJobs) {
        throw new CheesesError(500, "INTERNAL_ERROR", "异步发现执行器未初始化。");
      }
      const job = discoveryJobs.startJob(body, {
        onTerminal: () => {
          if (!talos) return;
          try {
            talos.routeCrossAuthorSynonymClusters(auth);
          } catch (err) {
            logger.warn({ err }, "异步发现终态跨作者同义归并提案路由失败");
          }
        },
      });
      return c.json({ job }, 202);
    })
    .get(API_PATHS.AI_DISCOVERY_JOBS, (c) => {
      const auth = requireLocalOwner(c.get("auth"));
      const job = resolveVisibleJob(discoveryJobs?.getLatestJob() ?? null, auth);
      return c.json({ job }, 200);
    })
    .get(API_PATHS.AI_DISCOVERY_JOB_BY_ID, (c) => {
      const auth = requireLocalOwner(c.get("auth"));
      const jobId = c.req.param("job_id");
      const job = resolveVisibleJob(discoveryJobs?.getJob(jobId) ?? null, auth);
      if (!job) {
        throw new CheesesError(404, "NOT_FOUND", "未找到对应的 AI 发现作业。");
      }
      return c.json({ job }, 200);
    })
    .post(API_PATHS.AI_WIKI_DRAFT, async (c) => {
      const auth = requireLocalOwner(c.get("auth"));
      const body = await parseJsonBody(c, WikiDraftRequestSchema);
      talos?.assertAiWikiDraftAccess(body.concept_id, body.one_time_consent, auth);
      const result = await wiki.draftWiki({
        conceptId: body.concept_id,
        oneTimeConsent: body.one_time_consent,
      });
      return c.json(result, 200);
    })
    .delete(API_PATHS.AI_WIKI_DRAFT_BY_CONCEPT, async (c) => {
      const auth = requireLocalOwner(c.get("auth"));
      const conceptId = c.req.param("concept_id");
      talos?.assertAiWikiDraftAccess(conceptId, false, auth);
      return c.json(wiki.discardDraft(conceptId), 200);
    });
}
