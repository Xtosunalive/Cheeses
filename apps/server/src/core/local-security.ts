import fs from "node:fs";
import path from "node:path";
import {
  AI_TASKS,
  AUDIT_RETENTION_MAX_DAYS,
  AUDIT_RETENTION_MIN_DAYS,
  type AiTask,
  CheesesError,
  type LocalSecurityFile,
  LocalSecurityFileSchema,
  type PiiBuiltinCategories,
  type PiiConfig,
  type PiiMatchType,
  type PiiMode,
  type StoredAiModelEntry,
  type StoredAiModelsConfig,
  type UpdateAiModelsRequest,
  createDefaultLocalSecurityFile,
  maskBearerToken,
} from "@cheeses/shared";
import writeFileAtomic from "write-file-atomic";
import { chmod0600BestEffort } from "./fs-retry.js";
import { generateBearerToken, mergeStoredAiModelEntry } from "./local-security-helpers.js";
import {
  createPiiItem as createPiiItemHelper,
  removePiiItem as removePiiItemHelper,
  setBuiltinCategoryEnabled as setBuiltinCategoryEnabledHelper,
  setPiiAllowlist as setPiiAllowlistHelper,
  updatePiiItem as updatePiiItemHelper,
} from "./local-security-pii.js";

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

export class LocalSecurityManager {
  private cache: LocalSecurityFile | null = null;
  private preservedLegacyOverrides: Record<string, unknown> | null = null;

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
      return this.persistFile(createDefaultLocalSecurityFile(generateBearerToken()));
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

    const preserved = stripRetiredLocalSecurityKeys(parsedJson);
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
    this.preservedLegacyOverrides = preserved;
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
    this.persistFile({ ...current, session_secret: secret });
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
      for (const task of AI_TASKS) {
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
    this.preservedLegacyOverrides = null;
    this.persistFile({
      ...current,
      ai_models: nextAiModels,
    });
    return nextAiModels;
  }

  maskToken(): string {
    return maskBearerToken(this.load().mcp_bearer_token);
  }

  /** 重置本机 MCP Bearer 令牌（设置页「重置令牌」）。 */
  rotateToken(): LocalSecurityFile {
    return this.persistFile({ ...this.load(), mcp_bearer_token: generateBearerToken() });
  }

  /** 更新 PII 总开关与处置模式（契约 07 §2.2 PATCH /api/settings/pii）。 */
  updatePiiSettings(patch: {
    readonly enabled_for_cloud?: boolean;
    readonly mode?: PiiMode;
  }): LocalSecurityFile {
    const current = this.load();
    return this.persistFile({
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
    return setBuiltinCategoryEnabledHelper(this, key, enabled);
  }

  /** 新建个人敏感项（id 服务端生成；正则写入前校验，非法返 422）。 */
  createPiiItem(input: {
    readonly name: string;
    readonly match_type: PiiMatchType;
    readonly pattern: string;
    readonly placeholder: string;
    readonly enabled?: boolean;
  }): LocalSecurityFile {
    return createPiiItemHelper(this, input);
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
    return updatePiiItemHelper(this, patch);
  }

  /** 删除个人敏感项（未命中返 404）。 */
  removePiiItem(id: string): LocalSecurityFile {
    return removePiiItemHelper(this, id);
  }

  /** 整表替换误报白名单（设置页「+ 添加 / 移除」逐条调用亦可）。 */
  setAllowlist(entries: readonly string[]): LocalSecurityFile {
    return setPiiAllowlistHelper(this, entries);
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
    return this.persistFile({ ...this.load(), audit_retention_days: days });
  }

  /**
   * 原子落盘：`write-file-atomic` + 0600。先确保 `.cheeses/` 目录存在；
   * tmp 文件按 0600 创建，rename 原子替换（中断绝不留半写坏 JSON）。
   */
  /** 原子落盘（0600）。 */
  persistFile(next: LocalSecurityFile): LocalSecurityFile {
    LocalSecurityFileSchema.parse(next); // 写前自校验（防御式：任何路径都绝不落非法配置）
    const abs = this.filePath();
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    let toWrite: unknown = next;
    if (this.preservedLegacyOverrides !== null) {
      const existingAiModels = next.ai_models ?? { overrides: {} };
      toWrite = {
        ...next,
        ai_models: {
          ...existingAiModels,
          overrides: {
            ...this.preservedLegacyOverrides,
            ...existingAiModels.overrides,
          },
        },
      };
    }
    const payload = `${JSON.stringify(toWrite, null, 2)}\n`;
    writeFileAtomic.sync(abs, payload, { encoding: "utf8", mode: 0o600 });
    chmod0600BestEffort(abs); // POSIX 双保险回收 0600；Windows 依赖用户目录 ACL（ADR-108）
    this.cache = next;
    return next;
  }
}

function isNonEmptyAiModelEntry(
  entry: unknown,
): entry is { base_url: string; model: string; api_key?: unknown } {
  if (!entry || typeof entry !== "object" || Array.isArray(entry)) return false;
  const obj = entry as Record<string, unknown>;
  return (
    typeof obj.base_url === "string" &&
    obj.base_url.trim().length > 0 &&
    typeof obj.model === "string" &&
    obj.model.trim().length > 0
  );
}

function stripRetiredLocalSecurityKeys(raw: unknown): Record<string, unknown> | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const obj = raw as Record<string, unknown>;
  Reflect.deleteProperty(obj, "embedding_index_enabled");
  Reflect.deleteProperty(obj, "evidence_auto_organize");
  Reflect.deleteProperty(obj, "evidence_consent_epoch");
  Reflect.deleteProperty(obj, "summary_auto_generate");
  Reflect.deleteProperty(obj, "summary_consent_epoch");
  const aiModels = obj.ai_models;
  if (!aiModels || typeof aiModels !== "object" || Array.isArray(aiModels)) return null;
  const aiModelsObj = aiModels as Record<string, unknown>;
  const overrides = aiModelsObj.overrides;
  if (!overrides || typeof overrides !== "object" || Array.isArray(overrides)) return null;
  const overridesObj = overrides as Record<string, unknown>;
  let preserved: Record<string, unknown> | null = null;
  if (isNonEmptyAiModelEntry(aiModelsObj.default_model)) {
    const captured: Record<string, unknown> = {};
    if ("summary" in overridesObj && overridesObj.summary !== undefined) {
      captured.summary = overridesObj.summary;
    }
    if ("discovery" in overridesObj && overridesObj.discovery !== undefined) {
      captured.discovery = overridesObj.discovery;
    }
    if (Object.keys(captured).length > 0) {
      preserved = captured;
    }
  } else {
    const legacyFallback = isNonEmptyAiModelEntry(overridesObj.summary)
      ? overridesObj.summary
      : isNonEmptyAiModelEntry(overridesObj.discovery)
        ? overridesObj.discovery
        : null;
    if (legacyFallback) {
      aiModelsObj.default_model = {
        base_url: legacyFallback.base_url,
        model: legacyFallback.model,
        api_key: typeof legacyFallback.api_key === "string" ? legacyFallback.api_key : "",
      };
    }
  }
  Reflect.deleteProperty(overridesObj, "summary");
  Reflect.deleteProperty(overridesObj, "discovery");
  Reflect.deleteProperty(overridesObj, "clustering");
  Reflect.deleteProperty(overridesObj, "wiki");
  return preserved;
}
