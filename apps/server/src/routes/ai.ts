import {
  API_PATHS,
  DiscoveryRunRequestSchema,
  TestAiModelRequestSchema,
  UpdateAiModelsRequestSchema,
  WikiDraftRequestSchema,
} from "@cheeses/shared";
import { Hono } from "hono";
import type { DiscoveryPipeline } from "../domains/ai/discovery-pipeline.js";
import type { AiService } from "../domains/ai/index.js";
import type { WikiDrafter } from "../domains/ai/wiki-drafter.js";
import type { TalosGovernanceGate } from "../domains/governance/index.js";
import { type AppEnv, parseJsonBody } from "./helpers.js";
import { requireLocalOwner } from "./middleware/auth.js";

/**
 * AI 引擎 routes（契约 07 §2.2，仅 LocalOwner 读面 + M9 两阶段发现/综述起草；AI/PII 严禁写真身）：
 * - AI 状态查询与模型连通实测（M8）：0 明文密钥、绝不静默回落；
 * - `AI_DISCOVERY_RUN`（M9）：按需两阶段发现，仅写 `.cheeses/index.sqlite`
 *   （授权硬门 403 / PII 策略 / 不可信围栏 / VAL-08 防幻觉门均在管线内闭环）；
 * - `AI_WIKI_DRAFT`（M9）：生成只读预览草稿（磁盘零改动，CAS 双指纹入库）；
 * - `AI_WIKI_DRAFT_BY_CONCEPT`（M9）：放弃草稿（仅改 SQLite）。
 */
export function createAiRoutes(
  ai: AiService,
  discovery: DiscoveryPipeline,
  wiki: WikiDrafter,
  talos?: TalosGovernanceGate,
) {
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
      return c.json(result, 200);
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
