import fs from "node:fs";
import path from "node:path";
import { AliasGlossaryResponseSchema, CheesesError } from "@cheeses/shared";
import { describe, expect, it } from "vitest";
import { createTempVault } from "../../../../../vitest.setup.js";
import { createApp } from "../../../src/app.js";
import { SqliteFtsReadModelStore } from "../../../src/core/sqlite-store.js";

/**
 * v3.1 M25 别名词典服务门面镜像单测（VAL-17，ADR-104；镜像 ontology-concept-types.test.ts
 * 服务层用例）：Owner 增删改读、非 Owner 403（belt-and-braces 双层）、canonical 404、
 * 重复 canonical / 别名撞规范词 422（VAL-17）、ontology_version 递增与真身落盘。
 */

const LOCAL_OWNER = {
  kind: "user" as const,
  account_id: "local-owner",
  user_id: "local-owner",
  system_role: "owner" as const,
  steward_domain_ids: [],
};

const CONTRIBUTOR_AUTH = {
  kind: "user" as const,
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

describe("AliasGlossaryService 别名词典门面（VAL-17，Owner C 档配置）", () => {
  it("Owner 增改读删闭环：list 契约形态、upsert 递增版本并落盘真身、update 保 canonical 不可变", async () => {
    const vault = createTempVault("cheeses-alias-glossary-crud-");
    const { services } = createApp({ libraryRealDir: vault.realDir, watcherEnabled: false });
    const versionBefore = services.store.getMeta().currentOntologyVersion;

    const emptyList = services.aliasGlossary.listAliasGlossary();
    expect(AliasGlossaryResponseSchema.parse(emptyList).items).toEqual([]);

    const created = await services.aliasGlossary.upsertAliasGlossaryEntry(
      {
        canonical: "Kubernetes",
        aliases: ["K8s 集群", "谷歌容器编排"],
        description: "容器编排平台",
      },
      LOCAL_OWNER,
    );
    expect(created.items).toHaveLength(1);
    expect(created.items[0]).toMatchObject({
      canonical: "Kubernetes",
      description: "容器编排平台",
    });
    expect(created.items[0]!.aliases).toEqual(["K8s 集群", "谷歌容器编排"]);
    expect(created.ontology_version).toBe(versionBefore + 1);
    expect(services.store.getMeta().currentOntologyVersion).toBe(versionBefore + 1);
    const diskText = fs.readFileSync(path.join(vault.realDir, "ontology/ontology.yaml"), "utf8");
    expect(diskText).toContain("alias_glossary");
    expect(diskText).toContain("Kubernetes");

    const listed = services.aliasGlossary.listAliasGlossary();
    expect(AliasGlossaryResponseSchema.parse(listed).items[0]!.canonical).toBe("Kubernetes");

    // PUT：canonical 不可变，仅改 aliases/description；版本再递增
    const updated = await services.aliasGlossary.updateAliasGlossaryEntry(
      "Kubernetes",
      { aliases: ["K8s"], description: "容器编排平台（更新）" },
      LOCAL_OWNER,
    );
    expect(updated.items[0]).toMatchObject({
      canonical: "Kubernetes",
      description: "容器编排平台（更新）",
    });
    expect(updated.items[0]!.aliases).toEqual(["K8s"]);
    expect(updated.ontology_version).toBe(versionBefore + 2);

    // DELETE：移除后全量清单为空
    const removed = await services.aliasGlossary.removeAliasGlossaryEntry(
      "Kubernetes",
      LOCAL_OWNER,
    );
    expect(removed.items).toEqual([]);
    expect(services.aliasGlossary.listAliasGlossary().items).toEqual([]);
    closeStore(services.store);
    vault.cleanup();
  });

  it("重复 canonical 422（VAL-17 语义）且版本零 bump；缺 canonical 404（PUT / DELETE）", async () => {
    const vault = createTempVault("cheeses-alias-glossary-errors-");
    const { services } = createApp({ libraryRealDir: vault.realDir, watcherEnabled: false });
    await services.aliasGlossary.upsertAliasGlossaryEntry(
      { canonical: "K8s", aliases: ["K8s 集群"] },
      LOCAL_OWNER,
    );
    const versionAfterCreate = services.store.getMeta().currentOntologyVersion;

    let dupThrown: unknown = null;
    await services.aliasGlossary
      .upsertAliasGlossaryEntry({ canonical: "K8s", aliases: ["另一别名"] }, LOCAL_OWNER)
      .catch((err) => {
        dupThrown = err;
      });
    expect(dupThrown).toBeInstanceOf(CheesesError);
    const dupError = dupThrown as CheesesError;
    expect(dupError.status).toBe(422);
    expect(JSON.stringify(dupError.toEnvelope())).toContain("VAL-17");
    expect(services.store.getMeta().currentOntologyVersion).toBe(versionAfterCreate);

    for (const call of [
      () =>
        services.aliasGlossary.updateAliasGlossaryEntry(
          "ghost",
          { aliases: ["幽灵别名"] },
          LOCAL_OWNER,
        ),
      () => services.aliasGlossary.removeAliasGlossaryEntry("ghost", LOCAL_OWNER),
    ]) {
      let notFound: unknown = null;
      await call().catch((err) => {
        notFound = err;
      });
      expect(notFound).toBeInstanceOf(CheesesError);
      expect((notFound as CheesesError).status).toBe(404);
    }
    closeStore(services.store);
    vault.cleanup();
  });

  it("别名与既有规范词撞名 422（VAL-17 全表复检），失败零副作用（真身与版本零变化）", async () => {
    const vault = createTempVault("cheeses-alias-glossary-collision-");
    const { services } = createApp({ libraryRealDir: vault.realDir, watcherEnabled: false });
    await services.aliasGlossary.upsertAliasGlossaryEntry(
      { canonical: "Kubernetes", aliases: ["K8s 集群"] },
      LOCAL_OWNER,
    );
    const versionBefore = services.store.getMeta().currentOntologyVersion;
    const diskBefore = fs.readFileSync(path.join(vault.realDir, "ontology/ontology.yaml"), "utf8");

    let thrown: unknown = null;
    await services.aliasGlossary
      .upsertAliasGlossaryEntry(
        { canonical: "容器编排", aliases: ["Kubernetes"] }, // 别名撞既有 canonical
        LOCAL_OWNER,
      )
      .catch((err) => {
        thrown = err;
      });
    expect(thrown).toBeInstanceOf(CheesesError);
    const collision = thrown as CheesesError;
    expect(collision.status).toBe(422);
    expect(JSON.stringify(collision.toEnvelope())).toContain("VAL-17");
    expect(services.store.getMeta().currentOntologyVersion).toBe(versionBefore);
    expect(fs.readFileSync(path.join(vault.realDir, "ontology/ontology.yaml"), "utf8")).toBe(
      diskBefore,
    );
    closeStore(services.store);
    vault.cleanup();
  });

  it("非 Owner 一律 403 ROLE_FORBIDDEN（belt-and-braces）；读侧不设 Owner 门", async () => {
    const vault = createTempVault("cheeses-alias-glossary-403-");
    const { services } = createApp({ libraryRealDir: vault.realDir, watcherEnabled: false });
    for (const auth of [
      CONTRIBUTOR_AUTH,
      { kind: "ai_consumer", token_id: "t1", scoped_domain_ids: [] },
    ] as const) {
      const writers = [
        () =>
          services.aliasGlossary.upsertAliasGlossaryEntry(
            { canonical: "x", aliases: ["x 别名"] },
            auth,
          ),
        () => services.aliasGlossary.updateAliasGlossaryEntry("x", { aliases: ["x 别名"] }, auth),
        () => services.aliasGlossary.removeAliasGlossaryEntry("x", auth),
      ];
      for (const write of writers) {
        let thrown: unknown = null;
        await write().catch((err) => {
          thrown = err;
        });
        expect(thrown).toBeInstanceOf(CheesesError);
        expect((thrown as CheesesError).status).toBe(403);
        expect((thrown as CheesesError).code).toBe("ROLE_FORBIDDEN");
      }
    }
    // 读侧开放（任意已认证身份可读），与 concept-types 同语义
    expect(services.aliasGlossary.listAliasGlossary().items).toEqual([]);
    closeStore(services.store);
    vault.cleanup();
  });
});
