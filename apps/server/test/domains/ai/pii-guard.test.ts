import { afterEach, describe, expect, it } from "vitest";
import { createTempVault } from "../../../../../vitest.setup.js";
import { LocalSecurityManager } from "../../../src/core/local-security.js";
import { PiiGuard, isLoopbackEndpoint } from "../../../src/domains/ai/pii-guard.js";

/**
 * PII 出域守卫镜像单测（ADR-051，契约 06 §2.4）：4 项内置规则 + exact/regex 自定义项
 * + 误报白名单豁免 + 双模式（单次内存可逆脱敏还原 / 命中即跳过）+ 回环端点直通；
 * 还原映射绝不落盘（local-security.json 字节保持不变）。
 */

/** 全部为虚构示例值（示例密钥格式 / 合成校验位证件号 / 运营商示例号段 / example.com）。 */
const SAMPLE_API_KEY = "sk-sample-mock-0123456789abcdef-DO-NOT-USE";
const SAMPLE_ID_CARD = "110101199003077774";
const SAMPLE_PHONE = "13800138000";
const SAMPLE_PRIVATE_EMAIL = "private.user@example.com";
const SAMPLE_ALLOWLIST_EMAIL = "demo@example.com";
const SAMPLE_PERSON_NAME = "柳示例";

const CLOUD_BASE_URL = "https://api.example.com/v1";

const activeManagers: LocalSecurityManager[] = [];

afterEach(() => {
  activeManagers.splice(0);
});

function makeGuard(patch: {
  mode?: "redact_and_restore" | "skip_document";
  enabledForCloud?: boolean;
  allowlist?: string[];
  customItems?: Array<{
    id: string;
    name: string;
    matchType: "exact" | "regex";
    pattern: string;
    placeholder: string;
    enabled?: boolean;
  }>;
}): { guard: PiiGuard; manager: LocalSecurityManager; filePath: string } {
  const vault = createTempVault("cheeses-pii-guard-");
  const manager = new LocalSecurityManager(vault.realDir);
  activeManagers.push(manager);
  manager.load(); // 首次生成默认文件
  if (patch.mode !== undefined || patch.enabledForCloud !== undefined) {
    manager.updatePiiSettings({
      ...(patch.mode !== undefined ? { mode: patch.mode } : {}),
      ...(patch.enabledForCloud !== undefined ? { enabled_for_cloud: patch.enabledForCloud } : {}),
    });
  }
  if (patch.allowlist) {
    manager.setAllowlist(patch.allowlist);
  }
  for (const item of patch.customItems ?? []) {
    manager.createPiiItem({
      name: item.name,
      match_type: item.matchType,
      pattern: item.pattern,
      placeholder: item.placeholder,
      enabled: item.enabled,
    });
  }
  return {
    guard: new PiiGuard(manager),
    manager,
    filePath: `${vault.realDir}/.cheeses/local-security.json`,
  };
}

const CONTAMINATED = [
  `对接示例密钥 ${SAMPLE_API_KEY}。`,
  `负责人：${SAMPLE_PERSON_NAME}；邮箱 ${SAMPLE_PRIVATE_EMAIL}。`,
  `公开示例邮箱 ${SAMPLE_ALLOWLIST_EMAIL} 保持明文。`,
  `证件 ${SAMPLE_ID_CARD}；手机 ${SAMPLE_PHONE}。`,
].join("\n");

describe("PiiGuard（云端出域守卫）", () => {
  it("回环端点直通不拦；enabled_for_cloud=false 直通", () => {
    const { guard } = makeGuard({});
    const loopback = guard.guard(CONTAMINATED, "http://127.0.0.1:8000/v1");
    expect(loopback.action).toBe("allow_plain");
    expect(loopback.text).toBe(CONTAMINATED);
    expect(isLoopbackEndpoint("http://localhost:9/v1")).toBe(true);
    expect(isLoopbackEndpoint(CLOUD_BASE_URL)).toBe(false);

    const { guard: disabledGuard } = makeGuard({ enabledForCloud: false });
    expect(disabledGuard.guard(CONTAMINATED, CLOUD_BASE_URL).action).toBe("allow_plain");
  });

  it("4 项内置规则全部命中（密钥/证件/手机/邮箱）+ exact 自定义姓名，白名单邮箱豁免保持明文", () => {
    const { guard } = makeGuard({
      allowlist: [SAMPLE_ALLOWLIST_EMAIL],
      customItems: [
        {
          id: "it-name",
          name: "示例姓名",
          matchType: "exact",
          pattern: SAMPLE_PERSON_NAME,
          placeholder: "[REDACTED_NAME]",
        },
      ],
    });
    const decision = guard.guard(CONTAMINATED, CLOUD_BASE_URL);
    expect(decision.action).toBe("redact");
    // 占位符替换后 0 明文残留（白名单豁免项除外）
    expect(decision.text).not.toContain(SAMPLE_API_KEY);
    expect(decision.text).not.toContain(SAMPLE_ID_CARD);
    expect(decision.text).not.toContain(SAMPLE_PHONE);
    expect(decision.text).not.toContain(SAMPLE_PRIVATE_EMAIL);
    expect(decision.text).not.toContain(SAMPLE_PERSON_NAME);
    expect(decision.text).toContain(SAMPLE_ALLOWLIST_EMAIL);
    expect(decision.text).toContain("[REDACTED_API_KEY]");
    expect(decision.text).toContain("[REDACTED_ID_CARD]");
    expect(decision.text).toContain("[REDACTED_PHONE]");
    expect(decision.text).toContain("[REDACTED_EMAIL]");
    expect(decision.hit_count).toBe(5);
    expect(decision.hit_summary).not.toContain(SAMPLE_API_KEY);
    // 还原映射单次内存可逆
    const restored = guard.restore(decision.text, decision.restore_map);
    expect(restored).toBe(CONTAMINATED);
  });

  it("exact 与 regex 自定义项命中并使用自定义占位符；禁用项不生效", () => {
    const { guard } = makeGuard({
      customItems: [
        {
          id: "it-1",
          name: "示例姓名",
          matchType: "exact",
          pattern: SAMPLE_PERSON_NAME,
          placeholder: "[REDACTED_NAME]",
        },
        {
          id: "it-2",
          name: "工号码",
          matchType: "regex",
          pattern: "GH-\\d{6}",
          placeholder: "[REDACTED_CODE]",
          enabled: false,
        },
      ],
    });
    const text = `姓名 ${SAMPLE_PERSON_NAME}，工号 GH-123456。`;
    const decision = guard.guard(text, CLOUD_BASE_URL);
    expect(decision.action).toBe("redact");
    expect(decision.text).toContain("[REDACTED_NAME]");
    expect(decision.text).toContain("GH-123456"); // 禁用项不生效
    expect(guard.restore(decision.text, decision.restore_map)).toBe(text);
  });

  it("skip_document 模式：命中即标记跳过（0 出域原文），hit_summary 仅类别计数", () => {
    const { guard } = makeGuard({ mode: "skip_document" });
    const decision = guard.guard(CONTAMINATED, CLOUD_BASE_URL);
    expect(decision.action).toBe("skip");
    expect(decision.text).toBe(CONTAMINATED); // 原文不替换（文档整篇跳过）
    expect(decision.restore_map).toEqual([]);
    expect(decision.hit_count).toBeGreaterThanOrEqual(5);
    expect(decision.hit_summary).toContain("api_key×1");
    expect(decision.hit_summary).not.toContain(SAMPLE_API_KEY);
  });

  it("还原映射绝不落盘：守卫执行后 local-security.json 字节保持不变", () => {
    const { guard, filePath } = makeGuard({ allowlist: [SAMPLE_ALLOWLIST_EMAIL] });
    const fs = require("node:fs") as typeof import("node:fs");
    const before = fs.readFileSync(filePath, "utf8");
    const decision = guard.guard(CONTAMINATED, CLOUD_BASE_URL);
    expect(decision.action).toBe("redact");
    const after = fs.readFileSync(filePath, "utf8");
    expect(after).toBe(before);
    expect(after).not.toContain("[REDACTED_API_KEY]");
    expect(after).not.toContain(SAMPLE_PERSON_NAME);
  });

  it("同类多项不同敏感值（多邮箱 / 正则多命中）分配唯一序号占位符，还原零串值覆盖", () => {
    const { guard } = makeGuard({
      customItems: [
        {
          id: "it-code",
          name: "项目代号",
          matchType: "regex",
          pattern: "PRJ-[A-Z]+",
          placeholder: "[REDACTED_PROJ]",
        },
      ],
    });
    const text =
      "主邮箱 alice@example.com，抄送 bob@example.com，复提 alice@example.com；代号 PRJ-ALPHA 与 PRJ-BETA。";
    const decision = guard.guard(text, CLOUD_BASE_URL);
    expect(decision.action).toBe("redact");
    expect(decision.text).not.toContain("alice@example.com");
    expect(decision.text).not.toContain("bob@example.com");
    expect(decision.text).not.toContain("PRJ-ALPHA");
    expect(decision.text).not.toContain("PRJ-BETA");
    expect(decision.text).toContain("[REDACTED_EMAIL_1]");
    expect(decision.text).toContain("[REDACTED_EMAIL_2]");
    expect(decision.text).toContain("[REDACTED_PROJ_1]");
    expect(decision.text).toContain("[REDACTED_PROJ_2]");
    expect(guard.restore(decision.text, decision.restore_map)).toBe(text);
  });
});
