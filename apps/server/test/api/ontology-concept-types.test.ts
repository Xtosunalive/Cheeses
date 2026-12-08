import fs from "node:fs";
import path from "node:path";
import {
  API_PATHS,
  CheesesError,
  type ConceptTypeUpsertRequest,
  ConceptTypesResponseSchema,
  ConceptTypesWriteResponseSchema,
} from "@cheeses/shared";
import { describe, expect, it } from "vitest";
import { createTempVault } from "../../../../vitest.setup.js";
import { createApp } from "../../src/app.js";
import { SqliteFtsReadModelStore } from "../../src/core/sqlite-store.js";

/**
 * v3.0 M24 概念类型注册表 API 镜像测试（VAL-13，契约 07；disabled 模式走本机 Owner，
 * required 模式补齐多身份 RBAC 镜像）：Owner CRUD 200/404/422、非 Owner 403
 * （路由中间件与服务内 belt-and-braces 双层）、ontology_version 递增与真身落盘。
 */

const CONTRIBUTOR_AUTH = {
  kind: "user",
  account_id: "acc-contrib",
  user_id: "u-contrib",
  system_role: "contributor",
  steward_domain_ids: [],
} as const;

function closeStore(store: ReturnType<typeof createApp>["services"]["store"]): void {
  if (store instanceof SqliteFtsReadModelStore) {
    store.close();
  }
}

async function jsonRequest(
  app: ReturnType<typeof createApp>["app"],
  method: string,
  urlPath: string,
  body?: unknown,
  cookie?: string,
): Promise<{ status: number; json: unknown; headers: Headers }> {
  const init: RequestInit = { method };
  const headers: Record<string, string> = {};
  if (body !== undefined) {
    headers["content-type"] = "application/json";
    init.body = JSON.stringify(body);
  }
  if (cookie) {
    headers.cookie = cookie;
  }
  init.headers = headers;
  const res = await app.request(urlPath, init);
  return { status: res.status, json: await res.json(), headers: res.headers };
}

describe("概念类型注册表路由（VAL-13，disabled 模式本机 Owner）", () => {
  it("GET 空 registry 200 且契约形态成立；POST 注册 bump 版本并落盘真身", async () => {
    const vault = createTempVault("cheeses-concept-types-create-");
    const { app, services } = createApp({ libraryRealDir: vault.realDir, watcherEnabled: false });
    const versionBefore = services.store.getMeta().currentOntologyVersion;

    const emptyRes = await jsonRequest(app, "GET", API_PATHS.ONTOLOGY_CONCEPT_TYPES);
    expect(emptyRes.status).toBe(200);
    expect(ConceptTypesResponseSchema.parse(emptyRes.json).items).toEqual([]);

    const payload: ConceptTypeUpsertRequest = {
      key: "method",
      label: "方法论",
      description: "可复用的方法与流程",
      suggested_property_keys: ["适用场景"],
    };
    const createRes = await jsonRequest(app, "POST", API_PATHS.ONTOLOGY_CONCEPT_TYPES, payload);
    expect(createRes.status).toBe(200);
    const created = ConceptTypesWriteResponseSchema.parse(createRes.json);
    expect(created.items).toHaveLength(1);
    expect(created.items[0]).toMatchObject({ key: "method", label: "方法论" });
    expect(created.ontology_version).toBe(versionBefore + 1);
    expect(services.store.getMeta().currentOntologyVersion).toBe(versionBefore + 1);
    const diskText = fs.readFileSync(path.join(vault.realDir, "ontology/ontology.yaml"), "utf8");
    expect(diskText).toContain("concept_types:");
    expect(diskText).toContain("method");

    const listRes = await jsonRequest(app, "GET", API_PATHS.ONTOLOGY_CONCEPT_TYPES);
    expect(ConceptTypesResponseSchema.parse(listRes.json).items[0]?.key).toBe("method");
    closeStore(services.store);
    vault.cleanup();
  });

  it("POST key 重复 422（VAL-13）且版本零 bump；PUT 更新 200 / 缺 key 404", async () => {
    const vault = createTempVault("cheeses-concept-types-dup-");
    const { app, services } = createApp({ libraryRealDir: vault.realDir, watcherEnabled: false });
    const dupRes = await jsonRequest(app, "POST", API_PATHS.ONTOLOGY_CONCEPT_TYPES, {
      key: "tool",
      label: "工具",
    });
    expect(dupRes.status).toBe(200);
    const versionAfterCreate = services.store.getMeta().currentOntologyVersion;

    const dup2Res = await jsonRequest(app, "POST", API_PATHS.ONTOLOGY_CONCEPT_TYPES, {
      key: "tool",
      label: "同名工具",
    });
    expect(dup2Res.status).toBe(422);
    expect(JSON.stringify(dup2Res.json)).toContain("VAL-13");
    expect(services.store.getMeta().currentOntologyVersion).toBe(versionAfterCreate);

    const missingPut = await jsonRequest(
      app,
      "PUT",
      `${API_PATHS.ONTOLOGY_CONCEPT_TYPE_BY_KEY.replace(":key", "ghost")}`,
      {
        label: "幽灵类型",
      },
    );
    expect(missingPut.status).toBe(404);

    const putRes = await jsonRequest(
      app,
      "PUT",
      `${API_PATHS.ONTOLOGY_CONCEPT_TYPE_BY_KEY.replace(":key", "tool")}`,
      {
        label: "工具箱",
        suggested_property_keys: ["官方链接"],
      },
    );
    expect(putRes.status).toBe(200);
    const updated = ConceptTypesWriteResponseSchema.parse(putRes.json);
    expect(updated.items[0]).toMatchObject({ key: "tool", label: "工具箱" });
    expect(updated.ontology_version).toBe(versionAfterCreate + 1);
    closeStore(services.store);
    vault.cleanup();
  });

  it("DELETE 移除 200 / 缺 key 404；移除后 registry 清空（不回写概念页）", async () => {
    const vault = createTempVault("cheeses-concept-types-delete-");
    const { app, services } = createApp({ libraryRealDir: vault.realDir, watcherEnabled: false });
    await jsonRequest(app, "POST", API_PATHS.ONTOLOGY_CONCEPT_TYPES, {
      key: "person",
      label: "人物",
    });

    const missingDelete = await jsonRequest(
      app,
      "DELETE",
      `${API_PATHS.ONTOLOGY_CONCEPT_TYPE_BY_KEY.replace(":key", "ghost")}`,
    );
    expect(missingDelete.status).toBe(404);

    const deleteRes = await jsonRequest(
      app,
      "DELETE",
      `${API_PATHS.ONTOLOGY_CONCEPT_TYPE_BY_KEY.replace(":key", "person")}`,
    );
    expect(deleteRes.status).toBe(200);
    const removed = ConceptTypesWriteResponseSchema.parse(deleteRes.json);
    expect(removed.items).toEqual([]);

    const listRes = await jsonRequest(app, "GET", API_PATHS.ONTOLOGY_CONCEPT_TYPES);
    expect(ConceptTypesResponseSchema.parse(listRes.json).items).toEqual([]);
    closeStore(services.store);
    vault.cleanup();
  });

  it("服务层 belt-and-braces：contributor / ai_consumer 发起写一律 403 ROLE_FORBIDDEN", async () => {
    const vault = createTempVault("cheeses-concept-types-svc403-");
    const { services } = createApp({ libraryRealDir: vault.realDir, watcherEnabled: false });
    for (const auth of [
      CONTRIBUTOR_AUTH,
      { kind: "ai_consumer", token_id: "t1", scoped_domain_ids: [] },
    ] as const) {
      let thrown: unknown = null;
      await services.conceptTypes
        .upsertConceptType({ key: "x", label: "未知", suggested_property_keys: [] }, auth)
        .catch((err) => {
          thrown = err;
        });
      expect(thrown).toBeInstanceOf(CheesesError);
      expect((thrown as CheesesError).status).toBe(403);
      expect((thrown as CheesesError).code).toBe("ROLE_FORBIDDEN");
    }
    // Owner 直呼服务层成功（读侧不设 Owner 门）
    const listed = services.conceptTypes.listConceptTypes();
    expect(listed.items).toEqual([]);
    closeStore(services.store);
    vault.cleanup();
  });
});

describe("概念类型注册表路由（required 模式 RBAC 镜像）", () => {
  it("contributor：GET 200 / POST 403；Owner cookie POST 200", async () => {
    const vault = createTempVault("cheeses-concept-types-rbac-");
    const { app, services } = createApp({
      libraryRealDir: vault.realDir,
      authMode: "required",
      bootstrapToken: "test-bootstrap-token",
      watcherEnabled: false,
    });
    try {
      const bootRes = await jsonRequest(app, "POST", API_PATHS.AUTH_BOOTSTRAP_OWNER, {
        bootstrap_token: "test-bootstrap-token",
        username: "owner1",
        password: "Password123!",
        name: "主管理员",
      });
      expect(bootRes.status).toBe(200);
      const ownerCookie = bootRes.headers.get("set-cookie")!.split(";")[0]!;

      await jsonRequest(
        app,
        "POST",
        API_PATHS.ORG_SYNC,
        {
          format: "json",
          payload: {
            users: [
              {
                external_ref: "u-contrib",
                name: "张敏",
                department: "研发部",
                role_title: "开发",
                email: "zhangmin@example.com",
              },
            ],
          },
        },
        ownerCookie,
      );
      const usersRes = await jsonRequest(app, "GET", API_PATHS.ORG_USERS, undefined, ownerCookie);
      const contribUser = (
        usersRes.json as { users: { user_id: string; name: string }[] }
      ).users.find((u) => u.name === "张敏")!;
      await jsonRequest(
        app,
        "POST",
        API_PATHS.ORG_ACCOUNTS,
        {
          user_id: contribUser.user_id,
          username: "zhangmin",
          password: "Password123!",
          system_role: "contributor",
        },
        ownerCookie,
      );
      const loginRes = await jsonRequest(app, "POST", API_PATHS.AUTH_LOGIN, {
        username: "zhangmin",
        password: "Password123!",
      });
      expect(loginRes.status).toBe(200);
      const contribCookie = loginRes.headers.get("set-cookie")!.split(";")[0]!;

      // 未认证 401；contributor 读 200、写 403
      expect((await jsonRequest(app, "GET", API_PATHS.ONTOLOGY_CONCEPT_TYPES)).status).toBe(401);
      const readRes = await jsonRequest(
        app,
        "GET",
        API_PATHS.ONTOLOGY_CONCEPT_TYPES,
        undefined,
        contribCookie,
      );
      expect(readRes.status).toBe(200);
      const forbidden = await jsonRequest(
        app,
        "POST",
        API_PATHS.ONTOLOGY_CONCEPT_TYPES,
        { key: "method", label: "方法论" },
        contribCookie,
      );
      expect(forbidden.status).toBe(403);
      expect((forbidden.json as { error?: { code?: string } }).error?.code).toBe("ROLE_FORBIDDEN");

      // Owner cookie 写 200；DELETE 同样限 Owner（contributor 403）
      const ownerPost = await jsonRequest(
        app,
        "POST",
        API_PATHS.ONTOLOGY_CONCEPT_TYPES,
        { key: "method", label: "方法论" },
        ownerCookie,
      );
      expect(ownerPost.status).toBe(200);
      const contribDelete = await jsonRequest(
        app,
        "DELETE",
        `${API_PATHS.ONTOLOGY_CONCEPT_TYPE_BY_KEY.replace(":key", "method")}`,
        undefined,
        contribCookie,
      );
      expect(contribDelete.status).toBe(403);
      const ownerDelete = await jsonRequest(
        app,
        "DELETE",
        `${API_PATHS.ONTOLOGY_CONCEPT_TYPE_BY_KEY.replace(":key", "method")}`,
        undefined,
        ownerCookie,
      );
      expect(ownerDelete.status).toBe(200);
    } finally {
      closeStore(services.store);
      vault.cleanup();
    }
  });
});
