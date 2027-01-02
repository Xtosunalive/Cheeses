import type { LocalModelProbeItem, LocalModelProbeResponse } from "@cheeses/shared";

const DEFAULT_OLLAMA_PORT = 11434;
const DEFAULT_LMSTUDIO_PORT = 1234;
const PROBE_TIMEOUT_MS = 1500;
const MAX_PROBE_BODY_BYTES = 256 * 1024;

const EMBEDDING_KEYWORDS =
  "embed,bge-,bge:,e5-,gte-,minilm,jina-embeddings,m3e,text-embedding,arctic-embed,nomic-embed,mxbai-embed,qwen3-embedding".split(
    ",",
  );

const RECOMMENDED_EMBEDDINGS =
  "bge-m3,nomic-embed-text,mxbai-embed-large,qwen3-embedding,snowflake-arctic-embed".split(",");

export interface ProbeLocalModelsOptions {
  readonly fetchImpl?: typeof fetch;
  readonly env?: Readonly<Record<string, string | undefined>>;
}

function resolveLoopbackPort(
  raw: string | undefined,
  defaultPort: number,
  blockPrivate: boolean,
): { readonly enabled: boolean; readonly port: number } {
  if (blockPrivate) return { enabled: false, port: defaultPort };
  const trimmed = raw?.trim();
  if (trimmed === "0") return { enabled: false, port: defaultPort };
  if (trimmed !== undefined && /^\d+$/.test(trimmed)) {
    const parsed = Number(trimmed);
    if (parsed >= 1 && parsed <= 65535) return { enabled: true, port: parsed };
  }
  return { enabled: true, port: defaultPort };
}

async function readBoundedJson(res: Response): Promise<unknown> {
  const lenHeader = res.headers.get("content-length");
  if (lenHeader !== null && /^\d+$/.test(lenHeader) && Number(lenHeader) > MAX_PROBE_BODY_BYTES) {
    await res.body?.cancel();
    return null;
  }
  if (!res.body) return null;
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value) continue;
      total += value.byteLength;
      if (total > MAX_PROBE_BODY_BYTES) {
        await reader.cancel();
        return null;
      }
      chunks.push(value);
    }
    return JSON.parse(Buffer.concat(chunks, total).toString("utf8"));
  } catch {
    return null;
  }
}

function parseProviderModels(
  provider: "ollama" | "lmstudio",
  payload: unknown,
  baseUrl: string,
): LocalModelProbeItem[] {
  if (!payload || typeof payload !== "object") return [];
  const rawList = (payload as Record<string, unknown>)[provider === "ollama" ? "models" : "data"];
  if (!Array.isArray(rawList)) return [];
  const nameKey = provider === "ollama" ? "name" : "id";

  return rawList.flatMap((entry): LocalModelProbeItem[] => {
    if (!entry || typeof entry !== "object") return [];
    const rec = entry as Record<string, unknown>;
    const rawName = rec[nameKey];
    if (typeof rawName !== "string" || rawName.trim().length === 0) return [];
    const model = rawName.trim();
    const lower = model.toLowerCase();
    const kind = EMBEDDING_KEYWORDS.some((kw) => lower.includes(kw)) ? "embedding" : "chat";
    const recommended =
      kind === "embedding" &&
      RECOMMENDED_EMBEDDINGS.some(
        (p) => lower === p || lower.startsWith(`${p}:`) || lower.includes(p),
      );
    const rawSize = provider === "ollama" ? rec.size : undefined;
    const hasSize = typeof rawSize === "number" && Number.isInteger(rawSize) && rawSize >= 0;
    return [
      {
        provider,
        base_url: baseUrl,
        model,
        kind,
        ...(hasSize ? { size_bytes: rawSize } : {}),
        ...(recommended ? { recommended: true } : {}),
      },
    ];
  });
}

async function probeSingleProvider(
  provider: "ollama" | "lmstudio",
  resolution: { readonly enabled: boolean; readonly port: number },
  probePath: "/api/tags" | "/v1/models",
  fetchImpl: typeof fetch,
) {
  const baseUrl = `http://127.0.0.1:${resolution.port}/v1`;
  const unreachable = { provider, base_url: baseUrl, reachable: false, models: [] };
  if (!resolution.enabled) return unreachable;
  try {
    const res = await fetchImpl(`http://127.0.0.1:${resolution.port}${probePath}`, {
      method: "GET",
      redirect: "error",
      signal: AbortSignal.timeout(PROBE_TIMEOUT_MS),
    });
    if (!res.ok || res.body === null) {
      await res.body?.cancel();
      return unreachable;
    }
    const payload = await readBoundedJson(res);
    if (payload === null) return unreachable;
    return {
      provider,
      base_url: baseUrl,
      reachable: true,
      models: parseProviderModels(provider, payload, baseUrl),
    };
  } catch {
    return unreachable;
  }
}

function deduplicateAndSortModels(items: readonly LocalModelProbeItem[]): LocalModelProbeItem[] {
  const seen = new Set<string>();
  return items
    .filter((item) => {
      const key = `${item.provider}\0${item.model}`;
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    })
    .sort((a, b) => {
      if (a.kind !== b.kind) return a.kind === "chat" ? -1 : 1;
      const recDiff = (a.recommended ? 0 : 1) - (b.recommended ? 0 : 1);
      if (recDiff !== 0) return recDiff;
      if (a.provider !== b.provider) return a.provider < b.provider ? -1 : 1;
      return a.model < b.model ? -1 : a.model > b.model ? 1 : 0;
    });
}

/**
 * 硬编码回环探测本机 Ollama / LM Studio 模型（AC-R9-18 / ADR-136）：
 * 物理写死 `http://127.0.0.1:${port}`，禁用重定向与短超时，异常平滑降级为 `reachable: false`。
 */
export async function probeLocalModels(
  options: ProbeLocalModelsOptions = {},
): Promise<LocalModelProbeResponse> {
  const fetchImpl = options.fetchImpl ?? fetch;
  const env = options.env ?? process.env;
  const blockPrivate = env.CHEESES_BLOCK_PRIVATE_AI_ENDPOINTS?.trim().toLowerCase() === "true";
  const ollamaPort = resolveLoopbackPort(
    env.CHEESES_LOCAL_OLLAMA_PORT,
    DEFAULT_OLLAMA_PORT,
    blockPrivate,
  );
  const lmPort = resolveLoopbackPort(
    env.CHEESES_LOCAL_LMSTUDIO_PORT,
    DEFAULT_LMSTUDIO_PORT,
    blockPrivate,
  );
  const results = await Promise.all([
    probeSingleProvider("ollama", ollamaPort, "/api/tags", fetchImpl),
    probeSingleProvider("lmstudio", lmPort, "/v1/models", fetchImpl),
  ]);

  return {
    probed_at: new Date().toISOString(),
    providers: results.map(({ provider, base_url, reachable }) => ({
      provider,
      base_url,
      reachable,
    })),
    models: deduplicateAndSortModels(results.flatMap((r) => r.models)),
  };
}
