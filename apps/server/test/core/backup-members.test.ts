import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { collectUserEmptyDirs, computeFileSha256 } from "../../src/core/backup-members.js";

describe("core/backup-members（无数据库纯单测）", () => {
  it("computeFileSha256 计算稳定哈希且 collectUserEmptyDirs 仅收录非隐藏空目录", () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "cheeses-backup-members-"));
    try {
      const f = path.join(tmp, "a.txt");
      fs.writeFileSync(f, "hello", "utf8");
      expect(computeFileSha256(f)).toBe(
        "2cf24dba5fb0a30e26e83b2ac5b9e29e1b161e5c1fa7425e73043362938b9824",
      );

      fs.mkdirSync(path.join(tmp, "notes/empty-sub"), { recursive: true });
      fs.mkdirSync(path.join(tmp, "notes/.hidden-empty"), { recursive: true });
      const out: string[] = [];
      collectUserEmptyDirs(tmp, "notes", out);
      expect(out).toEqual(["notes/empty-sub"]);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });
});
