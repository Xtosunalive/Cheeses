import {
  API_PATHS,
  type AiStatusResponse,
  type TestAiModelRequest,
  type TestAiModelResponse,
  type UpdateAiModelsRequest,
  type UpdateAiModelsResponse,
} from "@cheeses/shared";
import { requestJson } from "./api-client-core";

/**
 * AI 域 API 方法分组（模型状态 / 连通实测 / 槽位与偏好配置）。
 */
export const aiApiClient = {
  getAiStatus(): Promise<AiStatusResponse> {
    return requestJson<AiStatusResponse>(API_PATHS.AI_STATUS);
  },

  testAiModel(payload: TestAiModelRequest): Promise<TestAiModelResponse> {
    return requestJson<TestAiModelResponse>(API_PATHS.AI_MODELS_TEST, {
      method: "POST",
      body: JSON.stringify(payload),
    });
  },

  /** PATCH /api/settings/ai-models（ADR-058：页面配置模型，原子写入 0600 local-security.json）。 */
  updateAiModels(payload: UpdateAiModelsRequest): Promise<UpdateAiModelsResponse> {
    return requestJson<UpdateAiModelsResponse>(API_PATHS.SETTINGS_AI_MODELS, {
      method: "PATCH",
      body: JSON.stringify(payload),
    });
  },
};
