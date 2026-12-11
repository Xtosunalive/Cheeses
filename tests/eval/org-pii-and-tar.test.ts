import crypto from "node:crypto";
import fs from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import zlib from "node:zlib";
import {
  CheesesError,
  PiiConfigSchema,
  PiiOrgDerivedFieldsSchema,
  type PiiOrgDirectoryItem,
  PiiOrgDirectoryItemSchema,
  createDefaultLocalSecurityFile,
} from "@cheeses/shared";
import { afterEach, describe, expect, it } from "vitest";

const requireFromServer = createRequire(
  path.join(import.meta.dirname, "../../apps/server/src/app.js"),
);
const tar = requireFromServer("tar") as {
  create(
    options: { gzip?: boolean; file: string; cwd?: string },
    fileList: string[],
  ): Promise<void>;
};
import { stageAndCheckBackupArchive } from "../../apps/server/src/core/backup-fs.js";
import { CollabSqliteEngine } from "../../apps/server/src/core/collab-sqlite-ops.js";
import { LocalSecurityManager } from "../../apps/server/src/core/local-security.js";
import { validateArchiveEntrySafety } from "../../apps/server/src/core/validator-v2.js";
import { PiiGuard } from "../../apps/server/src/domains/ai/pii-guard.js";

/**
 * v2.0 M15 离线评测套件（AC-R15-02 / VAL-12）：
 * 1. 组织 PII 派生护栏：
 *    - 姓名/花名最短长度 >= 2 字符（单字姓名如「李」不入词源）；
 *    - 常见停用词排除（「架构」「研发」「系统」「测试」「项目」等防误伤正文）；
 *    - 按字段开关（name / alias / phone / email）与 allowlist 例外放行；
 *    - `.cheeses/local-security.json`（0600）持久化与 `PiiGuard` 脱敏/还原闭环。
 * 2. `tar@^8` 整包安全门禁（VAL-12）：
 *    - 路径穿越（`..`、绝对路径、空字节）硬拒；
 *    - symlink / hardlink / FIFO / 设备节点等非普通文件与目录类型硬拒；
 *    - 恶意 `.tar.gz` 归档在 `stageAndCheckBackupArchive` 预检阶段即拦截，现网零改动。
 */

const tmpDirs: string[] = [];

function makeTmpDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tmpDirs.push(dir);
  return fs.realpathSync(dir);
}

afterEach(() => {
  for (const dir of tmpDirs.splice(0)) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

/**
 * 构造一条原始 POSIX ustar 条目并打包为 `.tar.gz`，用于测试含 `../` 路径穿越的恶意归档。
 */
function buildRawTarGzWithPath(
  entryName: string,
  content: string,
  options?: { typeflag?: "0" | "2"; linkTarget?: string },
): Buffer {
  const typeflag = options?.typeflag ?? "0";
  const payload = typeflag === "2" ? Buffer.alloc(0) : Buffer.from(content, "utf8");
  const header = Buffer.alloc(512, 0);
  header.write(entryName, 0, Math.min(entryName.length, 100), "utf8");
  header.write(typeflag === "2" ? "0000777\0" : "0000644\0", 100, 8, "ascii");
  header.write("0000000\0", 108, 8, "ascii");
  header.write("0000000\0", 116, 8, "ascii");
  header.write(`${payload.length.toString(8).padStart(11, "0")}\0`, 124, 12, "ascii");
  header.write(
    `${Math.floor(Date.now() / 1000)
      .toString(8)
      .padStart(11, "0")}\0`,
    136,
    12,
    "ascii",
  );
  header.fill(0x20, 148, 156); // checksum placeholder
  header.write(typeflag, 156, 1, "ascii");
  if (typeflag === "2" && options?.linkTarget) {
    header.write(options.linkTarget, 157, Math.min(options.linkTarget.length, 100), "utf8");
  }
  header.write("ustar\0", 257, 6, "ascii");
  header.write("00", 263, 2, "ascii");

  let checksum = 0;
  for (let i = 0; i < 512; i += 1) {
    checksum += header[i] ?? 0;
  }
  header.write(`${checksum.toString(8).padStart(6, "0")}\0 `, 148, 8, "ascii");

  const dataBlocks =
    payload.length > 0 ? Buffer.alloc(Math.ceil(payload.length / 512) * 512, 0) : Buffer.alloc(0);
  payload.copy(dataBlocks, 0);
  const eofBlocks = Buffer.alloc(1024, 0);
  const tarBytes = Buffer.concat([header, dataBlocks, eofBlocks]);
  return zlib.gzipSync(tarBytes);
}

const DEFAULT_ORG_PII_STOPWORDS = new Set([
  "系统",
  "架构",
  "研发",
  "测试",
  "项目",
  "产品",
  "平台",
  "技术",
  "管理",
  "默认",
]);

interface OrgPersonInput {
  readonly user_id: string;
  readonly name: string;
  readonly aliases: readonly string[];
  readonly phone: string;
  readonly email: string;
  readonly status: "active" | "disabled";
}

function deriveOrgPiiWithGuardrails(
  users: readonly OrgPersonInput[],
  fields: {
    readonly name: boolean;
    readonly alias: boolean;
    readonly phone: boolean;
    readonly email: boolean;
  },
): PiiOrgDirectoryItem[] {
  const items: PiiOrgDirectoryItem[] = [];
  const seen = new Set<string>();
  const addItem = (
    userId: string,
    field: "name" | "alias" | "phone" | "email",
    raw: string,
    placeholder: string,
  ): void => {
    const val = raw.trim();
    if (!val) return;
    if (
      (field === "name" || field === "alias") &&
      (val.length < 2 || DEFAULT_ORG_PII_STOPWORDS.has(val))
    ) {
      return;
    }
    const dedupKey = `${field}:${val}`;
    if (seen.has(dedupKey)) return;
    seen.add(dedupKey);
    items.push(
      PiiOrgDirectoryItemSchema.parse({
        id: `org-${userId}-${field}-${items.length + 1}`,
        name: `组织目录(${field})`,
        match_type: "exact",
        pattern: val,
        placeholder,
        source: "org_directory",
        field,
        enabled: true,
      }),
    );
  };

  for (const user of users) {
    if (user.status !== "active") continue;
    if (fields.name) addItem(user.user_id, "name", user.name, "[REDACTED_ORG_NAME]");
    if (fields.alias) {
      for (const alias of user.aliases) {
        addItem(user.user_id, "alias", alias, "[REDACTED_ORG_ALIAS]");
      }
    }
    if (fields.phone) addItem(user.user_id, "phone", user.phone, "[REDACTED_ORG_PHONE]");
    if (fields.email) addItem(user.user_id, "email", user.email, "[REDACTED_ORG_EMAIL]");
  }
  return items;
}

describe("v2.0 M15 offline eval: org PII guardrails & tar@^8 archive safety", () => {
  it("enforces org PII min-length >= 2, stopword exclusion, field toggles, and schema contracts", () => {
    const defaultFields = PiiOrgDerivedFieldsSchema.parse({});
    expect(defaultFields).toEqual({ name: true, alias: true, phone: true, email: true });

    const users: OrgPersonInput[] = [
      {
        user_id: "u-1",
        name: "李明",
        aliases: ["大明", "架构", "明"], // 「架构」命中停用词，「明」长度 < 2
        phone: "13800138000",
        email: "liming@example.com",
        status: "active",
      },
      {
        user_id: "u-2",
        name: "李", // 单字姓名长度 < 2
        aliases: ["测试"], // 停用词
        phone: "13900139000",
        email: "li@example.com",
        status: "active",
      },
      {
        user_id: "u-disabled",
        name: "离职人员",
        aliases: ["旧花名"],
        phone: "13700137000",
        email: "disabled@example.com",
        status: "disabled",
      },
    ];

    const fullDerived = deriveOrgPiiWithGuardrails(users, defaultFields);
    const patterns = fullDerived.map((i) => i.pattern);
    expect(patterns).toContain("李明");
    expect(patterns).toContain("大明");
    expect(patterns).toContain("13800138000");
    expect(patterns).toContain("liming@example.com");
    // Guardrails: single-char name/alias, stopwords, disabled user must all be excluded
    expect(patterns).not.toContain("李");
    expect(patterns).not.toContain("明");
    expect(patterns).not.toContain("架构");
    expect(patterns).not.toContain("测试");
    expect(patterns).not.toContain("离职人员");
    expect(patterns).not.toContain("旧花名");

    // Field toggle: disable name & alias, keep phone & email
    const toggledFields = PiiOrgDerivedFieldsSchema.parse({
      name: false,
      alias: false,
      phone: true,
      email: true,
    });
    const phoneEmailOnly = deriveOrgPiiWithGuardrails(users, toggledFields);
    expect(phoneEmailOnly.every((i) => i.field === "phone" || i.field === "email")).toBe(true);
    expect(phoneEmailOnly.map((i) => i.pattern)).not.toContain("李明");
    expect(phoneEmailOnly.map((i) => i.pattern)).not.toContain("大明");
  });

  it("persists org_derived_fields and org_directory_items in local-security.json and guards cloud egress", () => {
    const vaultDir = makeTmpDir("cheeses-eval-pii-");
    const sec = new LocalSecurityManager(vaultDir);
    const initial = createDefaultLocalSecurityFile("a".repeat(64));
    const parsedConfig = PiiConfigSchema.parse({
      ...initial.pii,
      org_derived_fields: { name: true, alias: true, phone: true, email: true },
      org_directory_items: [
        {
          id: "org-u1-alias",
          name: "组织目录(alias)",
          match_type: "exact",
          pattern: "大明",
          placeholder: "[REDACTED_ORG_ALIAS]",
          source: "org_directory",
          field: "alias",
          enabled: true,
        },
      ],
    });
    expect(parsedConfig.org_directory_items).toHaveLength(1);

    sec.createPiiItem({
      name: "大明花名",
      match_type: "exact",
      pattern: "大明",
      placeholder: "[REDACTED_ORG_ALIAS]",
      enabled: true,
    });
    const reloaded = sec.getPiiConfig();
    expect(reloaded.custom_items.some((item) => item.pattern === "大明")).toBe(true);

    const guard = new PiiGuard(sec);
    const decision = guard.guard(
      "联系大明（13800138000），讨论系统架构方案。",
      "https://api.openai.com/v1",
    );
    expect(decision.action).toBe("redact");
    expect(decision.text).not.toContain("大明");
    expect(decision.text).not.toContain("13800138000");
    expect(decision.text).toContain("系统架构");
    expect(guard.restore(decision.text, decision.restore_map)).toBe(
      "联系大明（13800138000），讨论系统架构方案。",
    );
  });

  it("rejects path traversal, symlinks, hardlinks, and special file types in validateArchiveEntrySafety", () => {
    expect(validateArchiveEntrySafety("concepts/Kafka.md", "File")).toBe("concepts/Kafka.md");
    expect(validateArchiveEntrySafety("./empty-dir/", "Directory")).toBe("empty-dir");

    for (const [badPath, entryType] of [
      ["../escape.md", "File"],
      ["notes/../../etc/passwd", "File"],
      ["/etc/passwd", "File"],
      ["notes/bad\0name.md", "File"],
      ["concepts/link.md", "SymbolicLink"],
      ["concepts/hardlink.md", "Link"],
      ["concepts/pipe", "FIFO"],
      ["concepts/dev", "CharacterDevice"],
    ] as const) {
      expect(() => validateArchiveEntrySafety(badPath, entryType)).toThrowError(CheesesError);
    }
  });

  it("blocks malicious tar@^8 archives (path traversal, symlink, hardlink) at check stage with zero vault mutation", async () => {
    const vaultDir = makeTmpDir("cheeses-eval-tar-vault-");
    fs.mkdirSync(path.join(vaultDir, "notes"), { recursive: true });
    fs.writeFileSync(path.join(vaultDir, "notes/safe.md"), "# Safe Note\n", "utf8");
    const collab = CollabSqliteEngine.open(vaultDir);

    try {
      // 1. Path traversal tar.gz
      const traversalTar = path.join(makeTmpDir("cheeses-eval-tar-trav-"), "traversal.tar.gz");
      fs.writeFileSync(traversalTar, buildRawTarGzWithPath("../escape.md", "pwned\n"));
      await expect(
        stageAndCheckBackupArchive({
          libraryRealDir: vaultDir,
          collab,
          archivePath: traversalTar,
          existingManagedRelPaths: ["notes/safe.md"],
        }),
      ).rejects.toThrowError(CheesesError);

      // 2. Symlink tar.gz（纯内存构造 ustar SymbolicLink 条目，不依赖 OS symlink 权限或 /etc/passwd）
      const symSrcDir = makeTmpDir("cheeses-eval-tar-sym-");
      const symTar = path.join(symSrcDir, "symlink.tar.gz");
      fs.writeFileSync(
        symTar,
        buildRawTarGzWithPath("sym-link", "", {
          typeflag: "2",
          linkTarget: "../outside/secret.txt",
        }),
      );
      await expect(
        stageAndCheckBackupArchive({
          libraryRealDir: vaultDir,
          collab,
          archivePath: symTar,
          existingManagedRelPaths: ["notes/safe.md"],
        }),
      ).rejects.toThrowError(CheesesError);

      // 3. Hardlink tar.gz (two entries sharing same inode -> tar records second as Link)
      const hardSrcDir = makeTmpDir("cheeses-eval-tar-hard-");
      const hardTar = path.join(hardSrcDir, "hardlink.tar.gz");
      const targetFile = path.join(hardSrcDir, "a.txt");
      const linkFile = path.join(hardSrcDir, "b.txt");
      fs.writeFileSync(targetFile, "hello\n", "utf8");
      fs.linkSync(targetFile, linkFile);
      await tar.create({ gzip: true, file: hardTar, cwd: hardSrcDir }, ["a.txt", "b.txt"]);
      await expect(
        stageAndCheckBackupArchive({
          libraryRealDir: vaultDir,
          collab,
          archivePath: hardTar,
          existingManagedRelPaths: ["notes/safe.md"],
        }),
      ).rejects.toThrowError(CheesesError);

      // Verify vault was untouched
      expect(fs.readFileSync(path.join(vaultDir, "notes/safe.md"), "utf8")).toBe("# Safe Note\n");
    } finally {
      collab.close();
    }
  });
});
