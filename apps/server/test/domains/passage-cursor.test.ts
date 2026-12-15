import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { createTempVault } from "../../../../vitest.setup.js";
import { createApp } from "../../src/app.js";
import {
  decodeCursor,
  encodeCursor,
  resolveCursorOffset,
} from "../../src/domains/passages/cursor.js";

describe("domains/passages/cursor (pure)", () => {
  it("encodes and decodes a valid cursor payload", () => {
    const raw = encodeCursor({ library_id: "lib-1", index_epoch: "1:2026", offset: 20 });
    expect(decodeCursor(raw)).toEqual({
      library_id: "lib-1",
      index_epoch: "1:2026",
      offset: 20,
    });
  });

  it("returns null for malformed or schema-invalid cursors", () => {
    expect(decodeCursor("not-valid-base64-json")).toBeNull();
    const bad = Buffer.from(JSON.stringify({ library_id: "", offset: -1 }), "utf8").toString(
      "base64url",
    );
    expect(decodeCursor(bad)).toBeNull();
  });

  it("invalidates cursor on library switch or index epoch change", () => {
    const raw = encodeCursor({ library_id: "lib-1", index_epoch: "1:t1", offset: 10 });
    expect(resolveCursorOffset(undefined, "lib-1", "1:t1")).toEqual({ ok: true, offset: 0 });
    expect(resolveCursorOffset(raw, "lib-1", "1:t1")).toEqual({ ok: true, offset: 10 });
    expect(resolveCursorOffset(raw, "lib-2", "1:t1")).toEqual({ ok: false });
    expect(resolveCursorOffset(raw, "lib-1", "1:t2")).toEqual({ ok: false });
  });

  it("encodes registry active_library_id instead of local directory path in retrieval cursor (#130)", async () => {
    const vault = createTempVault("cheeses-m36-cursor-");
    fs.mkdirSync(path.join(vault.realDir, "notes"), { recursive: true });
    fs.writeFileSync(path.join(vault.realDir, "notes/a.md"), "检索关键字 alpha 第一段。", "utf8");
    fs.writeFileSync(path.join(vault.realDir, "notes/b.md"), "检索关键字 alpha 第二段。", "utf8");
    const { app, services } = createApp({
      libraryRealDir: vault.realDir,
      authMode: "disabled_local_only",
      watcherEnabled: false,
    });
    await services.system.initializeOnBoot();
    try {
      const res = await app.request("/api/passages/search?q=alpha&limit=1");
      expect(res.status).toBe(200);
      const activeLibraryId = res.headers.get("x-cheeses-active-library-id");
      expect(activeLibraryId).toBeTruthy();

      const body = (await res.json()) as { next_cursor: string | null };
      expect(body.next_cursor).toBeTruthy();
      const decoded = JSON.parse(Buffer.from(body.next_cursor!, "base64url").toString("utf8")) as {
        library_id: string;
      };
      expect(decoded.library_id).toBe(activeLibraryId);
      expect(decoded.library_id).not.toContain(vault.realDir);
    } finally {
      services.documentLinkIndex.clear();
      services.collab.close();
      if ("close" in services.store && typeof services.store.close === "function") {
        services.store.close();
      }
    }
  });
});
