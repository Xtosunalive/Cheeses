import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import {
  AUDIT_RETENTION_MAX_DAYS,
  AUDIT_RETENTION_MIN_DAYS,
  type AiModelEntryPatch,
  type AiTask,
  CheesesError,
  type LocalSecurityFile,
  LocalSecurityFileSchema,
  MCP_BEARER_TOKEN_BYTES,
  type PiiBuiltinCategories,
  type PiiConfig,
  type PiiCustomItem,
  type PiiMatchType,
  type PiiMode,
  type StoredAiModelEntry,
  type StoredAiModelsConfig,
  type UpdateAiModelsRequest,
  createDefaultLocalSecurityFile,
  maskBearerToken,
} from "@cheeses/shared";
import writeFileAtomic from "write-file-atomic";

/**
 * `.cheeses/local-security.json` 读写管理（契约 06 §2.4，ADR-050）：
 * - 首次启动生成 32 字节 hex MCP Bearer 令牌；
 * - 全部写入走 `write-file-atomic` 且物理权限 `0600`（仅当前本机用户可读）；
 * - 读取后经 shared zod strict Schema 校验，坏文件 fail-closed 报清晰错误（绝不静默重置）；
 * - PII 配置读取与原子更新（总开关/模式/内置项开关/custom_items CRUD/白名单/保留天数）；
 * - 非法正则在写入前校验并返回 422（失败零副作用：文件字节保持不变）。
 */

const CHEESES_DIR_NAME = ".cheeses";
const LOCAL_SECURITY_FILE_NAME = "local-security.json";

/** PII 内置规则键（契约 06 §2.4 `builtin_categories` 全字段）。 */
const PII_BUILTIN_KEYS = ["api_key", "cn_id_card", "cn_phone", "email"] as const;
type PiiBuiltinKey = (typeof PII_BUILTIN_KEYS)[number];

function assertPiiPatternValid(pattern: string, matchType: PiiMatchType): void {
  if (pattern.trim().length === 0) {
    throw new CheesesError(422, "PII_PATTERN_INVALID", "个人信息项的匹配内容不能为空。", {
      details: [{ field: "pattern", message: "pattern 不能为空" }],
      remediation: "请填写要匹配的具体内容或合法正则。",
    });
  }
  if (matchType !== "regex") {
    return;
  }
  try {
    new RegExp(pattern);
  } catch (err) {
    throw new CheesesError(422, "PII_PATTERN_INVALID", "个人信息项的正则表达式语法不合法。", {
      details: [
        {
          field: "pattern",
          message: err instanceof Error ? err.message : String(err),
        },
      ],
      remediation: "请修正正则语法后再保存。",
    });
  }
}

export class LocalSecurityManager {
  private cache: LocalSecurityFile | null = null;

  constructor(private readonly libraryRealDir: string) {}

  private filePath(): string {
    return path.join(
      fs.realpathSync(this.libraryRealDir),
      CHEESES_DIR_NAME,
      LOCAL_SECURITY_FILE_NAME,
    );
  }

  /**
   * 读取（缺文件即首次启动：生成随机令牌 + 默认策略并落盘）。
   * 坏 JSON / Schema 不合 fail-closed（CONFIG_ERROR），绝不静默回退默认值（反假零）。
   */
  load(): LocalSecurityFile {
    if (this.cache) {
      return this.cache;
    }
    const abs = this.filePath();
    if (!fs.existsSync(abs)) {
      return this.persist(createDefaultLocalSecurityFile(generateBearerToken()));
    }

    let rawText: string;
    try {
      rawText = fs.readFileSync(abs, "utf8");
    } catch (err) {
      throw new CheesesError(500, "CONFIG_ERROR", "local-security.json 无法读取（fail-closed）。", {
        details: [
          {
            file: `${CHEESES_DIR_NAME}/${LOCAL_SECURITY_FILE_NAME}`,
            message: err instanceof Error ? err.message : String(err),
          },
        ],
        remediation: "请检查文件权限；或删除该文件后重启（将自动重新生成默认配置）。",
      });
    }

    let parsedJson: unknown;
    try {
      parsedJson = JSON.parse(rawText);
    } catch (err) {
      throw new CheesesError(
        500,
        "CONFIG_ERROR",
        "local-security.json 不是合法 JSON（fail-closed），已拒绝启动以保护本机安全配置。",
        {
          details: [
            {
              file: `${CHEESES_DIR_NAME}/${LOCAL_SECURITY_FILE_NAME}`,
              message: err instanceof Error ? err.message : String(err),
            },
          ],
          remediation: "请修正该文件内容；或删除后重启（将自动重新生成默认配置）。",
        },
      );
    }

    const parsed = LocalSecurityFileSchema.safeParse(parsedJson);
    if (!parsed.success) {
      const first = parsed.error.issues[0];
      throw new CheesesError(
        500,
        "CONFIG_ERROR",
        "local-security.json 字段不符合安全配置规范（fail-closed）。",
        {
          details: [
            {
              file: `${CHEESES_DIR_NAME}/${LOCAL_SECURITY_FILE_NAME}`,
              field: first?.path.map(String).join(".") || undefined,
              message: first?.message ?? "schema 校验失败",
            },
          ],
          remediation: "请按设置页规范修正该文件；或删除后重启（将自动重新生成默认配置）。",
        },
      );
    }
    this.cache = parsed.data;
    return this.cache;
  }

  getSecurityFile(): LocalSecurityFile {
    return this.load();
  }

  getPiiConfig(): PiiConfig {
    return this.load().pii;
  }

  getAuditRetentionDays(): number {
    return this.load().audit_retention_days;
  }

  getOrCreateSessionSecret(): string {
    const current = this.load();
    if (current.session_secret) return current.session_secret;
    const secret = generateBearerToken();
    this.persist({ ...current, session_secret: secret });
    return secret;
  }

  /** 读取页面配置的 AI 模型（0600 私有区；缺省返回空配置，兼容 .env）。 */
  getAiModelsConfig(): StoredAiModelsConfig {
    return this.load().ai_models ?? { overrides: {} };
  }

  /** ADR-058：原子更新页面级 AI 模型配置（统一默认模型 + 可选按任务覆盖，0600 落盘）。 */
  updateAiModels(patch: UpdateAiModelsRequest): StoredAiModelsConfig {
    const current = this.load();
    const prev = current.ai_models ?? { overrides: {} };
    const nextDefault =
      patch.default_model !== undefined
        ? mergeStoredAiModelEntry(prev.default_model, patch.default_model, "default_model")
        : prev.default_model;
    const nextOverrides: Partial<Record<AiTask, StoredAiModelEntry>> = { ...prev.overrides };
    if (patch.overrides) {
      for (const task of ["discovery", "clustering", "wiki"] as const) {
        if (!(task in patch.overrides)) continue;
        const entryPatch = patch.overrides[task];
        if (entryPatch === null) {
          delete nextOverrides[task];
        } else if (entryPatch !== undefined) {
          const merged = mergeStoredAiModelEntry(
            prev.overrides[task],
            entryPatch,
            `overrides.${task}`,
          );
          if (
            merged.base_url.length === 0 &&
            merged.model.length === 0 &&
            merged.api_key.length === 0
          ) {
            delete nextOverrides[task];
          } else {
            nextOverrides[task] = merged;
          }
        }
      }
    }
    const nextAiModels: StoredAiModelsConfig = {
      ...(nextDefault ? { default_model: nextDefault } : {}),
      overrides: nextOverrides,
    };
    this.persist({ ...current, ai_models: nextAiModels });
    return nextAiModels;
  }

  maskToken(): string {
    return maskBearerToken(this.load().mcp_bearer_token);
  }

  /** 重置本机 MCP Bearer 令牌（设置页「重置令牌」）。 */
  rotateToken(): LocalSecurityFile {
    return this.persist({ ...this.load(), mcp_bearer_token: generateBearerToken() });
  }

  /** 更新 PII 总开关与处置模式（契约 07 §2.2 PATCH /api/settings/pii）。 */
  updatePiiSettings(patch: {
    readonly enabled_for_cloud?: boolean;
    readonly mode?: PiiMode;
  }): LocalSecurityFile {
    const current = this.load();
    return this.persist({
      ...current,
      pii: {
        ...current.pii,
        ...(patch.enabled_for_cloud !== undefined
          ? { enabled_for_cloud: patch.enabled_for_cloud }
          : {}),
        ...(patch.mode !== undefined ? { mode: patch.mode } : {}),
      },
    });
  }

  /** 开关单条内置规则。 */
  setBuiltinCategoryEnabled(key: PiiBuiltinKey, enabled: boolean): LocalSecurityFile {
    const current = this.load();
    const builtin: PiiBuiltinCategories = { ...current.pii.builtin_categories, [key]: enabled };
    return this.persist({ ...current, pii: { ...current.pii, builtin_categories: builtin } });
  }

  /** 新建个人敏感项（id 服务端生成；正则写入前校验，非法返 422）。 */
  createPiiItem(input: {
    readonly name: string;
    readonly match_type: PiiMatchType;
    readonly pattern: string;
    readonly placeholder: string;
    readonly enabled?: boolean;
  }): LocalSecurityFile {
    assertPiiPatternValid(input.pattern, input.match_type);
    const current = this.load();
    const item: PiiCustomItem = {
      id: `pii-item-${crypto.randomUUID().slice(0, 8)}`,
      name: input.name,
      match_type: input.match_type,
      pattern: input.pattern,
      placeholder: input.placeholder,
      enabled: input.enabled ?? true,
    };
    return this.persist({
      ...current,
      pii: { ...current.pii, custom_items: [...current.pii.custom_items, item] },
    });
  }

  /** 按 id 局部更新单项（改 pattern 时同样先校验正则）。 */
  updatePiiItem(patch: {
    readonly id: string;
    readonly name?: string;
    readonly match_type?: PiiMatchType;
    readonly pattern?: string;
    readonly placeholder?: string;
    readonly enabled?: boolean;
  }): LocalSecurityFile {
    const current = this.load();
    const index = current.pii.custom_items.findIndex((item) => item.id === patch.id);
    if (index === -1) {
      throw new CheesesError(404, "NOT_FOUND", "未找到对应的个人信息项。");
    }
    const existing = current.pii.custom_items[index]!;
    const matchType = patch.match_type ?? existing.match_type;
    const pattern = patch.pattern ?? existing.pattern;
    assertPiiPatternValid(pattern, matchType);
    const updated: PiiCustomItem = {
      ...existing,
      ...(patch.name !== undefined ? { name: patch.name } : {}),
      ...(patch.match_type !== undefined ? { match_type: patch.match_type } : {}),
      ...(patch.pattern !== undefined ? { pattern: patch.pattern } : {}),
      ...(patch.placeholder !== undefined ? { placeholder: patch.placeholder } : {}),
      ...(patch.enabled !== undefined ? { enabled: patch.enabled } : {}),
      match_type: matchType,
      pattern,
    };
    const customItems = [...current.pii.custom_items];
    customItems[index] = updated;
    return this.persist({ ...current, pii: { ...current.pii, custom_items: customItems } });
  }

  /** 删除个人敏感项（未命中返 404）。 */
  removePiiItem(id: string): LocalSecurityFile {
    const current = this.load();
    if (!current.pii.custom_items.some((item) => item.id === id)) {
      throw new CheesesError(404, "NOT_FOUND", "未找到对应的个人信息项。");
    }
    return this.persist({
      ...current,
      pii: {
        ...current.pii,
        custom_items: current.pii.custom_items.filter((item) => item.id !== id),
      },
    });
  }

  /** 整表替换误报白名单（设置页「+ 添加 / 移除」逐条调用亦可）。 */
  setAllowlist(entries: readonly string[]): LocalSecurityFile {
    const current = this.load();
    const unique = [...new Set(entries.map((entry) => entry.trim()).filter((e) => e.length > 0))];
    return this.persist({ ...current, pii: { ...current.pii, allowlist: unique } });
  }

  /** 调整审计保留天数（1–3650；越界由 shared Schema 拦截返 422）。 */
  setAuditRetentionDays(days: number): LocalSecurityFile {
    if (
      !Number.isInteger(days) ||
      days < AUDIT_RETENTION_MIN_DAYS ||
      days > AUDIT_RETENTION_MAX_DAYS
    ) {
      throw new CheesesError(
        422,
        "VALIDATION_ERROR",
        `审计保留天数必须为 ${AUDIT_RETENTION_MIN_DAYS}-${AUDIT_RETENTION_MAX_DAYS} 之间的整数。`,
        {
          details: [{ field: "audit_retention_days", message: `收到 ${String(days)}` }],
          remediation: "请设置 1–3650 天之间的保留期。",
        },
      );
    }
    return this.persist({ ...this.load(), audit_retention_days: days });
  }

  /**
   * 原子落盘：`write-file-atomic` + 0600。先确保 `.cheeses/` 目录存在；
   * tmp 文件按 0600 创建，rename 原子替换（中断绝不留半写坏 JSON）。
   */
  private persist(next: LocalSecurityFile): LocalSecurityFile {
    LocalSecurityFileSchema.parse(next); // 写前自校验（防御式：任何路径都绝不落非法配置）
    const abs = this.filePath();
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    const payload = `${JSON.stringify(next, null, 2)}\n`;
    writeFileAtomic.sync(abs, payload, { encoding: "utf8", mode: 0o600 });
    try {
      fs.chmodSync(abs, 0o600); // 双保险：已存在文件被整体替换后仍强制回收为 0600
    } catch {
      // 个别文件系统不支持 chmod 时不阻断（写入已按 0600 创建）
    }
    this.cache = next;
    return next;
  }
}

function mergeStoredAiModelEntry(
  prev: StoredAiModelEntry | undefined,
  patch: AiModelEntryPatch,
  fieldPrefix: string,
): StoredAiModelEntry {
  const baseUrl = (patch.base_url ?? prev?.base_url ?? "").trim();
  if (baseUrl.length > 0) {
    let parsed: URL | null = null;
    try {
      parsed = new URL(baseUrl);
    } catch {
      parsed = null;
    }
    if (!parsed || (parsed.protocol !== "http:" && parsed.protocol !== "https:")) {
      throw new CheesesError(422, "VALIDATION_ERROR", "模型接口地址必须是合法的 http(s) URL。", {
        details: [{ field: `${fieldPrefix}.base_url`, message: "仅允许合法 http/https URL" }],
        remediation:
          "请填写完整地址，例如 https://api.openai.com/v1 或 http://127.0.0.1:11434/v1。",
      });
    }
  }
  const model = (patch.model ?? prev?.model ?? "").trim();
  const nextKey = patch.api_key?.trim() ?? "";
  const apiKey = patch.clear_api_key ? "" : nextKey.length > 0 ? nextKey : (prev?.api_key ?? "");
  return { base_url: baseUrl, model, api_key: apiKey };
}

function generateBearerToken(): string {
  return crypto.randomBytes(MCP_BEARER_TOKEN_BYTES).toString("hex");
}
