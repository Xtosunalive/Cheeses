import fs from "node:fs";
import path from "node:path";
import {
  API_PATHS,
  type AliasGlossaryEntry,
  type AliasGlossaryWriteResponse,
  AliasGlossaryWriteResponseSchema,
  CheesesError,
  type OntologyFile,
} from "@cheeses/shared";
import { describe, expect, it } from "vitest";
import { createTempVault } from "../../../../vitest.setup.js";
import { persistAliasGlossaryUnlocked } from "../../src/core/command-ontology.js";
import { CommandService } from "../../src/core/command.js";
import { SqliteFtsReadModelStore } from "../../src/core/sqlite-store.js";

/**
 * v3.1 M25 别名词典 core 写原语镜像测试（ADR-104 / VAL-17，契约 07 §二）：
 * Owner 经 `persistAliasGlossaryUnlocked` 增/改/删 → 真身落盘、`ontology_version` 递增、
 * 读模型生效；非法表 422 且真身与版本零变化（失败零副作用）；非 Owner 403；
 * 重复 actionId 跟随 command 层既有约定（actionId 仅为审计标签、无按 id 去重，
 * 以幂等 mutate 保证重复提交结果稳定）。
 */

const OWNER = {
  kind: "user",
  account_id: "acc-owner",
  user_id: "u-owner",
  system_role: "owner",
  steward_domain_ids: [],
} as const;

const CONTRIBUTOR = {
  kind: "user",
  account_id: "acc-contrib",
  user_id: "u-contrib",
  system_role: "contributor",
  steward_domain_ids: [],
} as const;

const KAFKA_ENTRY: AliasGlossaryEntry = {
  canonical: "Kafka",
  aliases: ["卡夫卡"],
  description: "消息系统规范词",
};

/** 幂等 upsert mutate：同 canonical 覆盖（重复 actionId 重复提交结果稳定）。 */
function upsertEntry(entry: AliasGlossaryEntry) {
  return (current: OntologyFile): OntologyFile => ({
    ...current,
    alias_glossary: [
      ...current.alias_glossary.filter((e) => e.canonical !== entry.canonical),
      entry,
    ],
  });
}

function diskOntologyText(realDir: string): string {
  return fs.readFileSync(path.join(realDir, "ontology/ontology.yaml"), "utf8");
}

async function setupVault(prefix: string) {
  const vault = createTempVault(prefix);
  const store = new SqliteFtsReadModelStore(vault.realDir);
  const command = new CommandService(vault.realDir, store);
  await command.rebuildIndex();
  return { vault, store, command };
}

describe("core/command-ontology 别名词典写原语（VAL-17）", () => {
  it("Owner 增表项：真身落盘 + ontology_version 递增 + 读模型 getOntology 生效", async () => {
    const { vault, store, command } = await setupVault("cheeses-alias-cmd-create-");
    expect(store.getOntology().alias_glossary).toEqual([]);

    const created = await persistAliasGlossaryUnlocked(command, store, OWNER, {
      actionId: "alias_glossary.create",
      targetCanonical: KAFKA_ENTRY.canonical,
      mutate: upsertEntry(KAFKA_ENTRY),
    });
    const parsed: AliasGlossaryWriteResponse = AliasGlossaryWriteResponseSchema.parse(created);
    expect(parsed.items).toHaveLength(1);
    expect(parsed.items[0]).toMatchObject({ canonical: "Kafka", aliases: ["卡夫卡"] });
    expect(parsed.ontology_version).toBe(2);
    expect(store.getMeta().currentOntologyVersion).toBe(2);
    expect(store.getOntology().alias_glossary[0]?.canonical).toBe("Kafka");

    const disk = diskOntologyText(vault.realDir);
    expect(disk).toContain("alias_glossary:");
    expect(disk).toContain("Kafka");

    // 二次新增（不同 canonical）继续递增
    const second = await persistAliasGlossaryUnlocked(command, store, OWNER, {
      actionId: "alias_glossary.create",
      targetCanonical: "死信队列",
      mutate: upsertEntry({ canonical: "死信队列", aliases: ["DLQ"] }),
    });
    expect(second.items).toHaveLength(2);
    expect(second.ontology_version).toBe(3);
    vault.cleanup();
  });

  it("Owner 改 / 删表项：canonical 不可变仅换别名，版本持续递增且真身同步", async () => {
    const { vault, store, command } = await setupVault("cheeses-alias-cmd-update-");
    await persistAliasGlossaryUnlocked(command, store, OWNER, {
      actionId: "alias_glossary.create",
      targetCanonical: KAFKA_ENTRY.canonical,
      mutate: upsertEntry(KAFKA_ENTRY),
    });

    const updated = await persistAliasGlossaryUnlocked(command, store, OWNER, {
      actionId: "alias_glossary.update",
      targetCanonical: KAFKA_ENTRY.canonical,
      mutate: upsertEntry({ canonical: "Kafka", aliases: ["卡夫卡", "K8S 消息"] }),
    });
    expect(updated.ontology_version).toBe(3);
    expect(updated.items[0]?.aliases).toEqual(["卡夫卡", "K8S 消息"]);
    expect(diskOntologyText(vault.realDir)).toContain("K8S 消息");

    const removed = await persistAliasGlossaryUnlocked(command, store, OWNER, {
      actionId: "alias_glossary.delete",
      targetCanonical: KAFKA_ENTRY.canonical,
      mutate: (current) => ({
        ...current,
        alias_glossary: current.alias_glossary.filter((e) => e.canonical !== "Kafka"),
      }),
    });
    expect(removed.items).toEqual([]);
    expect(removed.ontology_version).toBe(4);
    expect(store.getOntology().alias_glossary).toEqual([]);
    expect(diskOntologyText(vault.realDir)).not.toContain("卡夫卡");
    vault.cleanup();
  });

  it("非法表 422（VAL-17）且真身、版本与读模型零变化（失败零副作用）", async () => {
    const { vault, store, command } = await setupVault("cheeses-alias-cmd-422-");
    await persistAliasGlossaryUnlocked(command, store, OWNER, {
      actionId: "alias_glossary.create",
      targetCanonical: KAFKA_ENTRY.canonical,
      mutate: upsertEntry(KAFKA_ENTRY),
    });
    const diskBefore = diskOntologyText(vault.realDir);
    const versionBefore = store.getMeta().currentOntologyVersion;

    let thrown: unknown = null;
    await persistAliasGlossaryUnlocked(command, store, OWNER, {
      actionId: "alias_glossary.create",
      targetCanonical: "DLQ",
      // 别名与既有规范词 "Kafka" 撞名 → VAL-17 拦截
      mutate: upsertEntry({ canonical: "DLQ", aliases: ["Kafka"] }),
    }).catch((err) => {
      thrown = err;
    });
    expect(thrown).toBeInstanceOf(CheesesError);
    const ce = thrown as CheesesError;
    expect(ce.status).toBe(422);
    expect(
      ce.details?.some((d) => d.rule === "VAL-17" && d.field === "alias_glossary.aliases"),
    ).toBe(true);

    expect(diskOntologyText(vault.realDir)).toBe(diskBefore);
    expect(store.getMeta().currentOntologyVersion).toBe(versionBefore);
    expect(store.getOntology().alias_glossary).toHaveLength(1);
    vault.cleanup();
  });

  it("非 Owner（contributor / ai_consumer）一律 403 ROLE_FORBIDDEN", async () => {
    const { vault, store, command } = await setupVault("cheeses-alias-cmd-403-");
    for (const auth of [
      CONTRIBUTOR,
      { kind: "ai_consumer", token_id: "t1", scoped_domain_ids: [] },
    ] as const) {
      let thrown: unknown = null;
      await persistAliasGlossaryUnlocked(command, store, auth, {
        actionId: "alias_glossary.create",
        targetCanonical: "Kafka",
        mutate: upsertEntry(KAFKA_ENTRY),
      }).catch((err) => {
        thrown = err;
      });
      expect(thrown).toBeInstanceOf(CheesesError);
      expect((thrown as CheesesError).status).toBe(403);
      expect((thrown as CheesesError).code).toBe("ROLE_FORBIDDEN");
    }
    expect(fs.existsSync(path.join(vault.realDir, "ontology/ontology.yaml"))).toBe(false);
    vault.cleanup();
  });

  it("重复 actionId 幂等语义跟随 command 层既有约定：无按 id 去重、幂等 mutate 结果稳定", async () => {
    const { vault, store, command } = await setupVault("cheeses-alias-cmd-idem-");
    const sameActionId = "alias_glossary.create";
    const first = await persistAliasGlossaryUnlocked(command, store, OWNER, {
      actionId: sameActionId,
      targetCanonical: KAFKA_ENTRY.canonical,
      mutate: upsertEntry(KAFKA_ENTRY),
    });
    const second = await persistAliasGlossaryUnlocked(command, store, OWNER, {
      actionId: sameActionId,
      targetCanonical: KAFKA_ENTRY.canonical,
      mutate: upsertEntry({ canonical: "Kafka", aliases: ["卡夫卡"] }),
    });
    expect(first.ontology_version).toBe(2);
    expect(second.ontology_version).toBe(3);
    expect(second.items).toHaveLength(1);
    expect(second.items[0]?.aliases).toEqual(["卡夫卡"]);
    expect(store.getOntology().alias_glossary).toHaveLength(1);
    vault.cleanup();
  });

  it("契约路由常量与写响应合同形态成立（Wave 2 路由镜像基线）", async () => {
    const { vault, store, command } = await setupVault("cheeses-alias-cmd-contract-");
    expect(API_PATHS.ONTOLOGY_ALIAS_GLOSSARY).toBe("/api/ontology/alias-glossary");
    expect(API_PATHS.ONTOLOGY_ALIAS_GLOSSARY_BY_CANONICAL).toBe(
      "/api/ontology/alias-glossary/:canonical",
    );
    const res = await persistAliasGlossaryUnlocked(command, store, OWNER, {
      actionId: "alias_glossary.create",
      targetCanonical: KAFKA_ENTRY.canonical,
      mutate: upsertEntry(KAFKA_ENTRY),
    });
    expect(AliasGlossaryWriteResponseSchema.safeParse(res).success).toBe(true);
    vault.cleanup();
  });
});
