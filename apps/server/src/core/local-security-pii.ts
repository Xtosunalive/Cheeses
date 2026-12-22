import type {
  LocalSecurityFile,
  PiiBuiltinCategories,
  PiiCustomItem,
  PiiMatchType,
} from "@cheeses/shared";
import { CheesesError } from "@cheeses/shared";
import type { LocalSecurityManager } from "./local-security.js";

/**
 * `.cheeses/local-security.json` PII 项 CRUD 与白名单（自 `core/local-security.ts` 拆出
 * 以守单文件 400 行红线；读写仍经 LocalSecurityManager 的 0600 原子通道，行为不变）。
 */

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

export function createPiiItem(
  security: LocalSecurityManager,
  input: {
    readonly name: string;
    readonly match_type: PiiMatchType;
    readonly pattern: string;
    readonly placeholder: string;
    readonly enabled?: boolean;
  },
): LocalSecurityFile {
  assertPiiPatternValid(input.pattern, input.match_type);
  const current = security.getSecurityFile();
  const item: PiiCustomItem = {
    id: `pii-item-${cryptoId()}`,
    name: input.name,
    match_type: input.match_type,
    pattern: input.pattern,
    placeholder: input.placeholder,
    enabled: input.enabled ?? true,
  };
  return security.persistFile({
    ...current,
    pii: { ...current.pii, custom_items: [...current.pii.custom_items, item] },
  });
}

export function updatePiiItem(
  security: LocalSecurityManager,
  patch: {
    readonly id: string;
    readonly name?: string;
    readonly match_type?: PiiMatchType;
    readonly pattern?: string;
    readonly placeholder?: string;
    readonly enabled?: boolean;
  },
): LocalSecurityFile {
  const current = security.getSecurityFile();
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
  return security.persistFile({ ...current, pii: { ...current.pii, custom_items: customItems } });
}

export function removePiiItem(security: LocalSecurityManager, id: string): LocalSecurityFile {
  const current = security.getSecurityFile();
  if (!current.pii.custom_items.some((item) => item.id === id)) {
    throw new CheesesError(404, "NOT_FOUND", "未找到对应的个人信息项。");
  }
  return security.persistFile({
    ...current,
    pii: {
      ...current.pii,
      custom_items: current.pii.custom_items.filter((item) => item.id !== id),
    },
  });
}

export function setPiiAllowlist(
  security: LocalSecurityManager,
  entries: readonly string[],
): LocalSecurityFile {
  const current = security.getSecurityFile();
  const unique = [...new Set(entries.map((entry) => entry.trim()).filter((e) => e.length > 0))];
  return security.persistFile({ ...current, pii: { ...current.pii, allowlist: unique } });
}

export function setBuiltinCategoryEnabled(
  security: LocalSecurityManager,
  key: keyof PiiBuiltinCategories,
  enabled: boolean,
): LocalSecurityFile {
  const current = security.getSecurityFile();
  const builtin: PiiBuiltinCategories = { ...current.pii.builtin_categories, [key]: enabled };
  return security.persistFile({ ...current, pii: { ...current.pii, builtin_categories: builtin } });
}

function cryptoId(): string {
  const bytes = new Uint8Array(4);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}
