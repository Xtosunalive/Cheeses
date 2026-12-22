import crypto from "node:crypto";
import type {
  LocalSecurityFile,
  OrgUser,
  PiiOrgDerivedFields,
  PiiOrgDirectoryItem,
} from "@cheeses/shared";
import type { LocalSecurityManager } from "../../core/local-security.js";

const ORG_PII_STOPWORDS = new Set([
  "系统",
  "服务",
  "架构",
  "数据",
  "平台",
  "产品",
  "研发",
  "管理",
  "设计",
  "测试",
  "运营",
  "项目",
  "文档",
  "知识",
  "概念",
  "用户",
  "账号",
  "部门",
  "默认",
  "未知",
  "管理员",
  "负责人",
  "工程师",
  "架构师",
  "admin",
  "user",
  "test",
  "owner",
  "system",
]);

const DEFAULT_FIELDS: PiiOrgDerivedFields = {
  name: true,
  alias: true,
  phone: true,
  email: true,
};

function stableItemId(field: PiiOrgDirectoryItem["field"], pattern: string): string {
  const digest = crypto
    .createHash("sha256")
    .update(`${field}:${pattern}`)
    .digest("hex")
    .slice(0, 12);
  return `org_dir_${field}_${digest}`;
}

function isEligibleNameOrAlias(raw: string): boolean {
  const trimmed = raw.trim();
  if (trimmed.length < 2) {
    return false;
  }
  return !ORG_PII_STOPWORDS.has(trimmed.toLowerCase());
}

/**
 * 组织 PII 自动派生只读词源（ADR-089 / AC-R15-02）：
 * - 仅从 `status === "active"` 人员派生；
 * - 姓名与花名强制长度 >= 2 字符且排除常见停用词，防止误伤正文；
 * - 支持按字段开关（`name / alias / phone / email`）控制启用状态。
 */
function deriveOrgDirectoryPiiItems(
  users: readonly OrgUser[],
  fieldsConfig?: Partial<PiiOrgDerivedFields>,
): PiiOrgDirectoryItem[] {
  const fields: PiiOrgDerivedFields = {
    name: fieldsConfig?.name ?? DEFAULT_FIELDS.name,
    alias: fieldsConfig?.alias ?? DEFAULT_FIELDS.alias,
    phone: fieldsConfig?.phone ?? DEFAULT_FIELDS.phone,
    email: fieldsConfig?.email ?? DEFAULT_FIELDS.email,
  };

  const items: PiiOrgDirectoryItem[] = [];
  const seen = new Set<string>();

  const pushItem = (
    field: PiiOrgDirectoryItem["field"],
    pattern: string,
    label: string,
    placeholder: string,
    enabled: boolean,
  ): void => {
    const trimmed = pattern.trim();
    if (!trimmed) return;
    const dedupKey = `${field}:${trimmed}`;
    if (seen.has(dedupKey)) return;
    seen.add(dedupKey);
    items.push({
      id: stableItemId(field, trimmed),
      name: label,
      match_type: "exact",
      pattern: trimmed,
      placeholder,
      source: "org_directory",
      field,
      enabled,
    });
  };

  for (const user of users) {
    if (user.status !== "active") {
      continue;
    }
    if (user.phone.trim().length >= 5) {
      pushItem("phone", user.phone, `${user.name}·手机`, "[REDACTED_ORG_PHONE]", fields.phone);
    }
    if (user.email.trim().includes("@") && user.email.trim().length >= 5) {
      pushItem("email", user.email, `${user.name}·邮箱`, "[REDACTED_ORG_EMAIL]", fields.email);
    }
    if (isEligibleNameOrAlias(user.name)) {
      pushItem("name", user.name, `${user.name}·姓名`, "[REDACTED_ORG_PERSON]", fields.name);
    }
    for (const alias of user.aliases) {
      if (isEligibleNameOrAlias(alias)) {
        pushItem("alias", alias, `${user.name}·花名`, "[REDACTED_ORG_PERSON]", fields.alias);
      }
    }
  }

  return items;
}

interface LocalSecurityPersister {
  persistFile(next: LocalSecurityFile): LocalSecurityFile;
}

export function syncOrgDirectoryPiiProjection(
  localSecurity: LocalSecurityManager,
  users: readonly OrgUser[],
): PiiOrgDirectoryItem[] {
  const current = localSecurity.getSecurityFile();
  const derived = deriveOrgDirectoryPiiItems(users, current.pii.org_derived_fields);
  const next: LocalSecurityFile = {
    ...current,
    pii: {
      ...current.pii,
      org_directory_items: derived,
    },
  };
  (localSecurity as unknown as LocalSecurityPersister).persistFile(next);
  return derived;
}
