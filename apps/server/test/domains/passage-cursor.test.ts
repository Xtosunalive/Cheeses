import { describe, expect, it } from "vitest";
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
});
