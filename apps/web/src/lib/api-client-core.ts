import {
  ApiErrorEnvelopeSchema,
  CHEESES_ACTIVE_LIBRARY_HEADER,
  CHEESES_LIBRARY_ID_HEADER,
  type ConflictPayload,
  type ErrorCode,
  type ErrorDetail,
  isLibraryScopedWriteRequest,
} from "@cheeses/shared";

/**
 * API 客户端共享底座（api-client.ts 拆分）：
 * 错误类型与请求/查询串工具的唯一真身，供 api-client.ts 与 api-client-ai.ts 共同引用，
 * 避免两者互相 import 造成循环依赖。调用方仍从 "@/lib/api-client" 导入 ApiClientError。
 */

export class ApiClientError extends Error {
  readonly status: number;
  readonly code: ErrorCode | "NETWORK_ERROR";
  readonly details?: ErrorDetail[];
  readonly remediation?: string;
  readonly conflict?: ConflictPayload;

  constructor(
    status: number,
    code: ErrorCode | "NETWORK_ERROR",
    message: string,
    options?: {
      details?: ErrorDetail[];
      remediation?: string;
      conflict?: ConflictPayload;
    },
  ) {
    super(message);
    this.name = "ApiClientError";
    this.status = status;
    this.code = code;
    this.details = options?.details;
    this.remediation = options?.remediation;
    this.conflict = options?.conflict;
  }
}

let unauthorizedHandler: (() => void) | null = null;
let libraryGeneration = 0;
let expectedLibraryId: string | null = null;

/** 当前知识库代际计数（切库时递增，用于丢弃旧库晚到响应）。 */
export function getLibraryGeneration(): number {
  return libraryGeneration;
}

/** 递增知识库代际计数并返回新代际值。 */
export function bumpLibraryGeneration(): number {
  libraryGeneration += 1;
  return libraryGeneration;
}

/** 读取当前标签页绑定的预期激活知识库 ID。 */
export function getExpectedLibraryId(): string | null {
  return expectedLibraryId;
}

/** 更新当前标签页绑定的预期激活知识库 ID（仅首次加载或本页主动切库时更新）。 */
export function setExpectedLibraryId(id: string | null): void {
  expectedLibraryId = id;
}

/** 注册全局 401 回调（由 AuthProvider 绑定，非认证接口 401 时立即失效登录态缓存）。 */
export function registerUnauthorizedHandler(handler: (() => void) | null): void {
  unauthorizedHandler = handler;
}

async function readJson(response: Response): Promise<unknown> {
  if (!response.headers.get("content-type")?.includes("application/json")) return null;
  try {
    return await response.json();
  } catch {
    return null;
  }
}

export function requestJson<T>(url: string, init?: RequestInit): Promise<T> {
  return requestWithResponse(url, init, readJson) as Promise<T>;
}

/** 成功响应按传输格式读取，错误、认证与切库保护共用同一条路径。 */
export async function requestWithResponse<T>(
  url: string,
  init: RequestInit | undefined,
  readSuccess: (response: Response) => Promise<T>,
): Promise<T> {
  const requestGeneration = getLibraryGeneration();
  const isFormData = typeof FormData !== "undefined" && init?.body instanceof FormData;
  const attachLibraryId =
    expectedLibraryId !== null && isLibraryScopedWriteRequest(init?.method, url);
  let response: Response;
  try {
    response = await fetch(url, {
      ...init,
      headers: {
        ...(init?.body && !isFormData ? { "Content-Type": "application/json" } : {}),
        ...(attachLibraryId && expectedLibraryId
          ? { [CHEESES_LIBRARY_ID_HEADER]: expectedLibraryId }
          : {}),
        ...(init?.headers ?? {}),
      },
    });
  } catch {
    if (getLibraryGeneration() !== requestGeneration) {
      throw new DOMException("知识库已切换，已丢弃旧库晚到响应。", "AbortError");
    }
    throw new ApiClientError(0, "NETWORK_ERROR", "无法连接本地服务，请确认服务正在运行后重试。", {
      remediation: "检查本地服务状态后点击重试。",
    });
  }

  const responseActiveId = response.headers?.get?.(CHEESES_ACTIVE_LIBRARY_HEADER)?.trim() || null;
  if (expectedLibraryId === null && responseActiveId !== null) {
    expectedLibraryId = responseActiveId;
  }

  if (getLibraryGeneration() !== requestGeneration) {
    throw new DOMException("知识库已切换，已丢弃旧库晚到响应。", "AbortError");
  }

  const payload = response.ok ? await readSuccess(response) : await readJson(response);
  if (getLibraryGeneration() !== requestGeneration) {
    throw new DOMException("知识库已切换，已丢弃旧库晚到响应。", "AbortError");
  }

  if (!response.ok) {
    if (response.status === 401 && !url.startsWith("/api/auth/")) {
      unauthorizedHandler?.();
    }
    const parsed = ApiErrorEnvelopeSchema.safeParse(payload);
    if (parsed.success) {
      throw new ApiClientError(response.status, parsed.data.error.code, parsed.data.error.message, {
        details: parsed.data.error.details,
        remediation: parsed.data.error.remediation,
        conflict: parsed.data.error.conflict,
      });
    }
    throw new ApiClientError(
      response.status,
      "INTERNAL_ERROR",
      `请求失败（状态码 ${response.status}）`,
    );
  }

  return payload as T;
}

export function withQuery(
  path: string,
  params: Record<string, string | boolean | undefined>,
): string {
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined && value !== "") {
      search.set(key, String(value));
    }
  }
  const qs = search.toString();
  return qs ? `${path}?${qs}` : path;
}
