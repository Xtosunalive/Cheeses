import fs from "node:fs";
import path from "node:path";
import { AI_CONSUMER_AUTH_CONTEXT, CheesesError, LOCAL_OWNER_AUTH_CONTEXT } from "@cheeses/shared";
import { describe, expect, it } from "vitest";
import { createTempVault } from "../../../../vitest.setup.js";
import { CommandService } from "../../src/core/command.js";
import { SqliteFtsReadModelStore } from "../../src/core/sqlite-store.js";

/**
 * LocalOwner 写门（契约 07 §2.1 API 门，ADR-050）：`CommandService.runExclusive`
 * 传入非 local_owner 身份（AIConsumer）一律 403 拒绝；LocalOwner 放行；不传 auth
 * 时保持既有调用行为完全不变（M8 Server 步接线前的临缝形态）。
 */

describe("core/command runExclusive auth gate (ADR-050)", () => {
  it("rejects AIConsumer (and any non-local_owner role) with 403 ROLE_FORBIDDEN before enqueueing", async () => {
    const vault = createTempVault("cheeses-cmd-auth-");
    const store = new SqliteFtsReadModelStore(vault.realDir);
    const command = new CommandService(vault.realDir, store);
    try {
      await command.rebuildIndex();

      let thrown: unknown = null;
      await command
        .runExclusive(async () => "不应执行", AI_CONSUMER_AUTH_CONTEXT)
        .catch((err) => {
          thrown = err;
        });
      expect(thrown).toBeInstanceOf(CheesesError);
      const error = thrown as CheesesError;
      expect(error.status).toBe(403);
      expect(error.code).toBe("ROLE_FORBIDDEN");
    } finally {
      store.close();
    }
  });

  it("admits LocalOwner through the gate and executes the task inside the queue", async () => {
    const vault = createTempVault("cheeses-cmd-auth-owner-");
    const store = new SqliteFtsReadModelStore(vault.realDir);
    const command = new CommandService(vault.realDir, store);
    try {
      await command.rebuildIndex();
      const result = await command.runExclusive(async (ctx) => {
        // 在队列内可拿到解锁原子批处理原语
        expect(typeof ctx.syncSourcesBatch).toBe("function");
        expect(typeof ctx.cleanDanglingRelations).toBe("function");
        return "owner-ok";
      }, LOCAL_OWNER_AUTH_CONTEXT);
      expect(result).toBe("owner-ok");
    } finally {
      store.close();
    }
  });

  it("keeps the legacy no-auth call path byte-for-byte compatible", async () => {
    const vault = createTempVault("cheeses-cmd-auth-legacy-");
    const store = new SqliteFtsReadModelStore(vault.realDir);
    const command = new CommandService(vault.realDir, store);
    try {
      await command.rebuildIndex();
      // 不传 auth：既有 domains 调用点零改动继续可用
      const result = await command.runExclusive(async (ctx) => {
        expect(typeof ctx.syncSourcesBatch).toBe("function");
        return 42;
      });
      expect(result).toBe(42);
    } finally {
      store.close();
    }
  });
});
