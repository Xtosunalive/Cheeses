import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { expect, test } from "@playwright/test";
import { startIsolatedFullStack, writeTextFile } from "./fixtures.js";

test("整包备份：下载、预检和确认恢复使用同一文件，保留已有笔记", async ({ page }, testInfo) => {
  const stack = await startIsolatedFullStack({
    seedNotes: false,
    seedInitialConcept: false,
    seedExcludedNoise: false,
    prepareVault(dir) {
      writeTextFile(dir, "现场.md", "四月的观察");
      writeTextFile(dir, "复查.md", "五月的更正");
    },
  });
  try {
    await page.goto(`${stack.webBaseUrl}/#/settings/backup`);
    const download = page.waitForEvent("download", { timeout: 10000 });
    await page.getByTestId("btn-backup-export").click();
    const archive = await download;
    expect(archive.suggestedFilename()).toMatch(/^cheeses-backup-.*\.tar\.gz$/);
    const file = testInfo.outputPath(archive.suggestedFilename());
    await archive.saveAs(file);
    const digest = createHash("sha256").update(fs.readFileSync(file)).digest("hex");
    await expect(page.getByTestId("backup-export-sha256")).toHaveText(digest);

    const missing = path.join(stack.vault.dir, "复查.md");
    fs.unlinkSync(missing);
    writeTextFile(stack.vault.dir, "现场.md", "保留我的修改");
    const picker = page.getByTestId("backup-restore-file-input");
    await picker.setInputFiles(file);
    await page.getByTestId("btn-backup-check").click();
    await expect(page.getByTestId("backup-check-sha256")).toHaveText(digest);
    await expect(page.getByTestId("backup-check-restore-docs")).toHaveText("1");
    expect(fs.existsSync(missing)).toBe(false);
    await page.getByTestId("btn-backup-run").click();
    await page.getByRole("button", { name: "执行恢复" }).click();
    await expect(page.getByTestId("backup-run-result")).toBeVisible();
    expect(fs.readFileSync(missing, "utf8")).toBe("五月的更正");
    expect(fs.readFileSync(path.join(stack.vault.dir, "现场.md"), "utf8")).toBe("保留我的修改");
  } finally {
    await stack.stop();
  }
});
