import fs from "node:fs";
import path from "node:path";
import { API_PATHS, ConceptWriteResponseSchema, ListConceptsResponseSchema } from "@cheeses/shared";
import { describe, expect, it } from "vitest";
import { createTempVault } from "../../../../vitest.setup.js";
import { createApp } from "../../src/app.js";

function writeVaultFile(vaultDir: string, relPath: string, content: string): void {
  const abs = path.join(vaultDir, relPath);
  fs.mkdirSync(path.dirname(abs), { recursive: true });
  fs.writeFileSync(abs, content, "utf8");
}

async function jsonRequest(
  app: ReturnType<typeof createApp>["app"],
  method: string,
  urlPath: string,
  body?: unknown,
): Promise<{ status: number; json: unknown }> {
  const init: RequestInit = { method };
  if (body !== undefined) {
    init.headers = { "content-type": "application/json" };
    init.body = JSON.stringify(body);
  }
  const res = await app.request(urlPath, init);
  return { status: res.status, json: await res.json() };
}

describe("SPEC known-property-keys.test.ts (GET /api/concepts 附 known_property_keys，contract 07 §2.2 / AC-R2-06)", () => {
  it("returns an empty key set on an empty library and the deduplicated sorted union after concepts carry free properties", async () => {
    const vault = createTempVault();
    writeVaultFile(vault.realDir, "notes/props.md", "# 属性笔记\n普通笔记，无双链。\n");

    const { app, services } = createApp({ libraryRealDir: vault.realDir });
    await services.system.initializeOnBoot();

    // 1. Empty library: field is present (filled, not omitted) with an empty array
    const emptyRes = await jsonRequest(app, "GET", API_PATHS.CONCEPTS);
    expect(emptyRes.status).toBe(200);
    const emptyList = ListConceptsResponseSchema.parse(emptyRes.json);
    expect(emptyList.known_property_keys).toEqual([]);

    // 2. Two concepts with overlapping free-property keys
    await jsonRequest(app, "POST", API_PATHS.CONCEPTS, {
      name: "令牌交换",
      summary: "描述令牌交换协议的核心流程。",
      key_points: ["交换流程可验证"],
      properties: { 协议: "JWT", 状态: "稳定" },
    });
    const second = ConceptWriteResponseSchema.parse(
      (
        await jsonRequest(app, "POST", API_PATHS.CONCEPTS, {
          name: "签名校验",
          summary: "描述令牌签名校验的验签流程。",
          key_points: ["验签前先解析声明"],
          properties: { 协议: "RS256", 格式: "JWS" },
        })
      ).json,
    );
    expect(second.concept.properties.协议).toBe("RS256");

    const listRes = await jsonRequest(app, "GET", API_PATHS.CONCEPTS);
    expect(listRes.status).toBe(200);
    const list = ListConceptsResponseSchema.parse(listRes.json);
    expect(list.known_property_keys).toBeDefined();
    const keys = list.known_property_keys ?? [];
    // Deduplicated union of {协议, 状态} ∪ {协议, 格式}
    expect(keys).toHaveLength(3);
    expect(keys).toContain("协议");
    expect(keys).toContain("状态");
    expect(keys).toContain("格式");
    // Sorted ascending by the documented comparator
    expect(keys).toEqual([...keys].sort((a, b) => a.localeCompare(b)));
  });
});
