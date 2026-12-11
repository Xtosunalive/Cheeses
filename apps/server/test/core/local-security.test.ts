import fs from "node:fs";
import path from "node:path";
import { CheesesError } from "@cheeses/shared";
import { afterEach, describe, expect, it } from "vitest";
import { createTempVault } from "../../../../vitest.setup.js";
import { LocalSecurityManager } from "../../src/core/local-security.js";

/**
 * `.cheeses/local-security.json` 本机私有安全配置（契约 06 §2.4，ADR-050）：
 * 首次启动生成 32 字节 hex 令牌、物理权限 0600、坏文件 fail-closed、
 * 非法正则写入前 422 且失败零副作用、PII 结构化 CRUD 与保留天数。
 */

const openVaults: string[] = [];

afterEach(() => {
  while (openVaults.length > 0) {
    const dir = openVaults.pop()!;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

function makeManager(prefix = "cheeses-local-security-"): {
  manager: LocalSecurityManager;
  realDir: string;
  filePath: string;
} {
  const vault = createTempVault(prefix);
  openVaults.push(vault.realDir);
  return {
    manager: new LocalSecurityManager(vault.realDir),
    realDir: vault.realDir,
    filePath: path.join(vault.realDir, ".cheeses", "local-security.json"),
  };
}

describe("core/local-security (contract 06 §2.4)", () => {
  it("creates the file on first boot with a fresh 32-byte hex bearer token and 0600 permissions", () => {
    const { manager, filePath } = makeManager();
    const file = manager.load();

    expect(file.schema_version).toBe(1);
    expect(file.mcp_bearer_token).toMatch(/^[0-9a-f]{64}$/);
    expect(file.pii.enabled_for_cloud).toBe(true);
    expect(file.pii.mode).toBe("redact_and_restore");
    expect(file.pii.builtin_categories).toEqual({
      api_key: true,
      cn_id_card: true,
      cn_phone: true,
      email: true,
    });
    expect(file.pii.custom_items).toEqual([]);
    expect(file.pii.allowlist).toEqual([]);
    expect(file.audit_retention_days).toBe(90);

    const stat = fs.statSync(filePath);
    // 0600 = 384（POSIX 下仅当前本机用户可读写；Windows 依赖用户目录 ACL，ADR-108）
    if (process.platform !== "win32") {
      expect(stat.mode & 0o777).toBe(0o600);
    } else {
      expect(stat.isFile()).toBe(true);
    }

    // 重复 load 幂等（同一令牌，不重复生成）
    expect(manager.load().mcp_bearer_token).toBe(file.mcp_bearer_token);
    expect(manager.maskToken()).toContain("••••");
  });

  it("rotates the bearer token on demand and persists it", () => {
    const { manager } = makeManager();
    const before = manager.load().mcp_bearer_token;
    const after = manager.rotateToken().mcp_bearer_token;
    expect(after).toMatch(/^[0-9a-f]{64}$/);
    expect(after).not.toBe(before);
    expect(manager.load().mcp_bearer_token).toBe(after);
  });

  it("fails closed on corrupted JSON with a clear CONFIG_ERROR and never silently resets", () => {
    const { manager, filePath } = makeManager();
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    fs.writeFileSync(filePath, "{ broken json!!", "utf8");

    let thrown: unknown = null;
    try {
      manager.load();
    } catch (err) {
      thrown = err;
    }
    expect(thrown).toBeInstanceOf(CheesesError);
    const error = thrown as CheesesError;
    expect(error.status).toBe(500);
    expect(error.code).toBe("CONFIG_ERROR");
    // 坏文件原样保留（绝不静默重置覆盖）
    expect(fs.readFileSync(filePath, "utf8")).toBe("{ broken json!!");
  });

  it("fails closed on schema-invalid content (e.g. wrong token shape) without resetting", () => {
    const { manager, filePath } = makeManager();
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    fs.writeFileSync(
      filePath,
      JSON.stringify({
        schema_version: 1,
        mcp_bearer_token: "not-hex",
        pii: { enabled_for_cloud: true, mode: "redact_and_restore" },
        audit_retention_days: 90,
      }),
      "utf8",
    );
    expect(() => manager.load()).toThrowError(CheesesError);
    expect(fs.existsSync(filePath)).toBe(true);
  });

  it("rejects invalid regex patterns with 422 PII_PATTERN_INVALID before any disk write (failure leaves bytes untouched)", () => {
    const { manager, filePath } = makeManager();
    manager.load();
    const beforeBytes = fs.readFileSync(filePath, "utf8");

    let thrown: unknown = null;
    try {
      manager.createPiiItem({
        name: "公司代号",
        match_type: "regex",
        pattern: "[unclosed(",
        placeholder: "[REDACTED_CORP]",
      });
    } catch (err) {
      thrown = err;
    }
    expect(thrown).toBeInstanceOf(CheesesError);
    const error = thrown as CheesesError;
    expect(error.status).toBe(422);
    expect(error.code).toBe("PII_PATTERN_INVALID");
    // 失败零副作用：文件字节保持不变
    expect(fs.readFileSync(filePath, "utf8")).toBe(beforeBytes);
    expect(manager.load().pii.custom_items).toHaveLength(0);
  });

  it("supports structured PII item CRUD, builtin toggles, mode switch, allowlist and retention days atomically", () => {
    const { manager, filePath } = makeManager();

    const withItem = manager.createPiiItem({
      name: "我的真实姓名",
      match_type: "exact",
      pattern: "示例姓名",
      placeholder: "[REDACTED_NAME]",
    });
    expect(withItem.pii.custom_items).toHaveLength(1);
    const item = withItem.pii.custom_items[0]!;
    expect(item.id).toMatch(/^pii-item-/);
    expect(item.enabled).toBe(true);

    const disabled = manager.updatePiiItem({
      id: item.id,
      enabled: false,
      placeholder: "[NAME_X]",
    });
    expect(disabled.pii.custom_items[0]?.enabled).toBe(false);
    expect(disabled.pii.custom_items[0]?.placeholder).toBe("[NAME_X]");

    const switched = manager.updatePiiSettings({ mode: "skip_document", enabled_for_cloud: false });
    expect(switched.pii.mode).toBe("skip_document");
    expect(switched.pii.enabled_for_cloud).toBe(false);

    const builtinOff = manager.setBuiltinCategoryEnabled("cn_phone", false);
    expect(builtinOff.pii.builtin_categories.cn_phone).toBe(false);
    expect(builtinOff.pii.builtin_categories.email).toBe(true);

    const allowed = manager.setAllowlist(["demo@example.com", "demo@example.com", "  "]);
    expect(allowed.pii.allowlist).toEqual(["demo@example.com"]);

    const retention = manager.setAuditRetentionDays(30);
    expect(retention.audit_retention_days).toBe(30);

    // 每步更新后文件始终是完整合法 JSON（原子性：绝不留半写状态）
    const reread = JSON.parse(fs.readFileSync(filePath, "utf8")) as {
      audit_retention_days: number;
    };
    expect(reread.audit_retention_days).toBe(30);
    expect(manager.load().pii.custom_items).toHaveLength(1);

    const removed = manager.removePiiItem(item.id);
    expect(removed.pii.custom_items).toHaveLength(0);
    expect(() => manager.removePiiItem("pii-item-missing")).toThrowError(CheesesError);
  });

  it("rejects out-of-range audit retention days with 422", () => {
    const { manager } = makeManager();
    expect(() => manager.setAuditRetentionDays(0)).toThrowError(CheesesError);
    expect(() => manager.setAuditRetentionDays(3651)).toThrowError(CheesesError);
    expect(() => manager.setAuditRetentionDays(7.5)).toThrowError(CheesesError);
    expect(manager.setAuditRetentionDays(3650).audit_retention_days).toBe(3650);
  });

  it("updates preserve unknown extra bytes safety: file always passes strict schema after every mutation", () => {
    const { manager, filePath } = makeManager();
    manager.createPiiItem({
      name: "项目代号",
      match_type: "regex",
      pattern: "PROJ-[0-9]{4}",
      placeholder: "[REDACTED_PROJ]",
    });
    manager.updatePiiSettings({ enabled_for_cloud: false });
    const raw = JSON.parse(fs.readFileSync(filePath, "utf8")) as Record<string, unknown>;
    // 严格 Schema 全字段在位（strict：无多余键，也不会丢字段）
    expect(Object.keys(raw).sort()).toEqual([
      "audit_retention_days",
      "mcp_bearer_token",
      "pii",
      "schema_version",
    ]);
  });
});
