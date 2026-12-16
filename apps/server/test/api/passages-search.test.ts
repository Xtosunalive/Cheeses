import fs from "node:fs";
import path from "node:path";
import { API_PATHS, PassageSearchResponseSchema } from "@cheeses/shared";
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
) {
  const res = await app.request(urlPath, { method });
  const text = await res.text();
  return { status: res.status, json: text ? (JSON.parse(text) as unknown) : null };
}

describe("GET /api/passages/search tutorial_mode HTTP 排序回归（F4）", () => {
  it("tutorial_mode=false / 0 保持实践优先，tutorial_mode=true / 1 切为教程优先，非法值返 422", async () => {
    const vault = createTempVault();

    writeVaultFile(
      vault.realDir,
      "notes/tutorial.md",
      "# 官方教程\n\n> 教程引语：同步缓存排查步骤说明。\n",
    );
    writeVaultFile(
      vault.realDir,
      "notes/practice.md",
      "# 实操复盘\n\n本人线上同步缓存排查结论：先清本地队列。\n",
    );

    const { app, services } = createApp({ libraryRealDir: vault.realDir });
    await services.system.initializeOnBoot();
    await jsonRequest(app, "POST", API_PATHS.LIBRARY_SCAN);

    const query = encodeURIComponent("同步缓存排查");
    const omitted = PassageSearchResponseSchema.strict().parse(
      (await jsonRequest(app, "GET", `${API_PATHS.PASSAGES_SEARCH}?q=${query}`)).json,
    );
    expect(omitted.items[0]?.relative_path).toBe("notes/practice.md");

    const strFalse = PassageSearchResponseSchema.strict().parse(
      (await jsonRequest(app, "GET", `${API_PATHS.PASSAGES_SEARCH}?q=${query}&tutorial_mode=false`))
        .json,
    );
    expect(strFalse.items[0]?.relative_path).toBe("notes/practice.md");

    const strZero = PassageSearchResponseSchema.strict().parse(
      (await jsonRequest(app, "GET", `${API_PATHS.PASSAGES_SEARCH}?q=${query}&tutorial_mode=0`))
        .json,
    );
    expect(strZero.items[0]?.relative_path).toBe("notes/practice.md");

    const strTrue = PassageSearchResponseSchema.strict().parse(
      (await jsonRequest(app, "GET", `${API_PATHS.PASSAGES_SEARCH}?q=${query}&tutorial_mode=true`))
        .json,
    );
    expect(strTrue.items[0]?.relative_path).toBe("notes/tutorial.md");

    const strOne = PassageSearchResponseSchema.strict().parse(
      (await jsonRequest(app, "GET", `${API_PATHS.PASSAGES_SEARCH}?q=${query}&tutorial_mode=1`))
        .json,
    );
    expect(strOne.items[0]?.relative_path).toBe("notes/tutorial.md");

    const invalid = await jsonRequest(
      app,
      "GET",
      `${API_PATHS.PASSAGES_SEARCH}?q=${query}&tutorial_mode=bad`,
    );
    expect(invalid.status).toBe(422);
  });
});
