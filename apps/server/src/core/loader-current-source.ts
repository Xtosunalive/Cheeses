import fs from "node:fs";
import { CheesesError, MAX_SOURCE_FILE_BYTES } from "@cheeses/shared";
import { assertSourceFilePath } from "../boot/sandbox.js";
import { sha256Hex } from "./loader-truth.js";

function unavailable(): never {
  throw new CheesesError(422, "VALIDATION_ERROR", "暂时无法核对出处，请检查来源后重试。");
}

/** 调用者先按文档 ID 核实范围与作者。只读已登记路径，拒绝路径重定向和超限文件。 */
export function loadCurrentSource(root: string, relativePath: string) {
  try {
    const { absPath, relPath } = assertSourceFilePath(root, relativePath);
    if (relPath !== relativePath) unavailable();
    const before = fs.statSync(absPath, { bigint: true });
    if (!before.isFile() || before.size > BigInt(MAX_SOURCE_FILE_BYTES)) unavailable();
    const raw = fs.readFileSync(absPath, "utf8");
    const assertUnchanged = () => {
      try {
        const current = fs.statSync(absPath, { bigint: true });
        if (
          current.dev === before.dev &&
          current.ino === before.ino &&
          current.ctimeNs === before.ctimeNs &&
          current.mtimeNs === before.mtimeNs &&
          current.size === before.size
        )
          return;
      } catch {
        /* 同步过程中来源可能短暂消失 */
      }
      unavailable();
    };
    return { raw, hash: sha256Hex(raw), assertUnchanged };
  } catch (error) {
    if (error instanceof CheesesError && error.status === 403)
      throw new CheesesError(403, "PATH_FORBIDDEN", "无法访问该出处。");
    unavailable();
  }
}
