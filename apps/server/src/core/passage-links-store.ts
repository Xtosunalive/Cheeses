import fs from "node:fs";
import path from "node:path";
import { CheesesError, type PassageLink, PassageLinkSchema } from "@cheeses/shared";
import writeFileAtomic from "write-file-atomic";
import { z } from "zod";
import type { AuditChainManager } from "./audit-chain.js";
import type { SqlitePassageEngine } from "./sqlite-passage-ops.js";

/**
 * `.cheeses/passage-links.json` 唯一原子落盘存储与单写队列（v3.6 M36 / 契约 06 §1.4 / VAL-20）：
 * - 所有写者（HTTP 增/删/重指认 + 后台重定位）统一经 `writeQueue` 串行；
 * - 写入协议：留旧快照 → 原子写盘 JSON → 更新 `passage_links_index` 投影 → 写 `hash_audit_entries`（L1）；
 *   任一步失败自动回滚 JSON 与投影；
 * - 启动/切库失配自动按 JSON 重建 SQLite 投影；后台任务绑定启动时库实例（切库后晚到结果丢弃）。
 */

const PASSAGE_LINKS_REL = ".cheeses/passage-links.json";

const PassageLinksFileSchema = z.strictObject({
  schema_version: z.literal("3.6.0"),
  links: z.array(PassageLinkSchema),
});

interface PassageLinkAuditMeta {
  readonly actorUserId: string;
  readonly actorRole: string;
  readonly actionId: string;
  readonly targetRef: string;
  readonly detailSummary: string;
}

export interface PassageLinksMutationResult<T> {
  readonly nextLinks: PassageLink[];
  readonly audit: PassageLinkAuditMeta | null;
  readonly result: T;
}

export class PassageLinksStore {
  private readonly filePath: string;
  private writeQueue: Promise<unknown> = Promise.resolve();
  private disposed = false;

  constructor(
    private readonly libraryRealDir: string,
    private readonly getPassagesEngine: () => SqlitePassageEngine | undefined,
    private readonly auditChain: AuditChainManager,
    private readonly isCurrentInstance: () => boolean = () => true,
  ) {
    this.filePath = path.join(libraryRealDir, PASSAGE_LINKS_REL);
  }

  dispose(): void {
    this.disposed = true;
  }

  private assertActiveInstance(): boolean {
    return !this.disposed && this.isCurrentInstance();
  }

  readAllLinks(): PassageLink[] {
    if (!fs.existsSync(this.filePath)) {
      return [];
    }
    const raw = fs.readFileSync(this.filePath, "utf8");
    const parsed = PassageLinksFileSchema.safeParse(JSON.parse(raw));
    if (!parsed.success) {
      throw new Error(`Invalid passage-links.json format: ${parsed.error.message}`);
    }
    return parsed.data.links;
  }

  /** 容错读取关联文件：文件损坏时返回空列表与错误信息，不阻断原段检索、扫盘与问题文件列表。 */
  readAllLinksSafe(): { links: PassageLink[]; corruptError: string | null } {
    if (!fs.existsSync(this.filePath)) {
      return { links: [], corruptError: null };
    }
    try {
      const raw = fs.readFileSync(this.filePath, "utf8");
      const parsed = PassageLinksFileSchema.safeParse(JSON.parse(raw));
      if (!parsed.success) {
        return {
          links: [],
          corruptError: `关联索引文件校验失败：${parsed.error.issues[0]?.message ?? parsed.error.message}`,
        };
      }
      return { links: parsed.data.links, corruptError: null };
    } catch (err) {
      return {
        links: [],
        corruptError: `关联索引文件 JSON 解析失败：${err instanceof Error ? err.message : String(err)}`,
      };
    }
  }

  /** 启动或备份恢复后核对 JSON 与 SQLite 投影一致性，失配则自动重建。 */
  reconcileProjection(): void {
    if (!this.assertActiveInstance()) return;
    const engine = this.getPassagesEngine();
    if (!engine) return;
    const { links, corruptError } = this.readAllLinksSafe();
    if (corruptError) return;
    const rows = engine.listPassageLinksProjectionStatus();

    const matches =
      rows.length === links.length &&
      (() => {
        const byId = new Map(rows.map((r) => [r.link_id, r]));
        return links.every((l) => {
          const r = byId.get(l.id);
          return r !== undefined && r.updated_at === l.updated_at && r.status === l.status;
        });
      })();

    if (!matches) {
      engine.replacePassageLinksProjection(links);
    }
  }

  /** 串行执行关联写操作（HTTP 增/删/重指认或后台重定位），失败完整回滚。 */
  enqueueWrite<T>(
    mutator: (currentLinks: readonly PassageLink[]) => PassageLinksMutationResult<T>,
  ): Promise<T | null> {
    const run = async (): Promise<T | null> => {
      if (!this.assertActiveInstance()) {
        return null;
      }

      const { links: prevLinks, corruptError } = this.readAllLinksSafe();
      if (corruptError !== null) {
        throw new CheesesError(
          409,
          "PASSAGE_LINKS_CORRUPT",
          "原段关联文件已损坏，暂不能建立、撤销或重指认关联。",
          {
            remediation: "请到「数据源 → 问题文件」查看提示，修复关联文件或从备份恢复后再试。",
          },
        );
      }
      const prevRaw = fs.existsSync(this.filePath) ? fs.readFileSync(this.filePath, "utf8") : null;
      const { nextLinks, audit, result } = mutator(prevLinks);

      if (!this.assertActiveInstance()) {
        return null;
      }

      if (audit === null && nextLinks === prevLinks) {
        return result;
      }

      const engine = this.getPassagesEngine();

      try {
        fs.mkdirSync(path.dirname(this.filePath), { recursive: true });
        writeFileAtomic.sync(
          this.filePath,
          JSON.stringify({ schema_version: "3.6.0", links: nextLinks }, null, 2),
          { mode: 0o600 },
        );

        engine?.replacePassageLinksProjection(nextLinks);

        if (audit) {
          this.auditChain.appendAndFlush({
            actorUserId: audit.actorUserId,
            actorRole: audit.actorRole,
            actionId: audit.actionId,
            riskTier: "L1",
            targetRef: audit.targetRef,
            outcome: "success",
            detailSummary: audit.detailSummary,
          });
        }
        return result;
      } catch (err) {
        this.rollbackFileAndProjection(prevRaw, prevLinks);
        throw err;
      }
    };

    const nextTask = this.writeQueue.then(run, run);
    this.writeQueue = nextTask.catch(() => undefined);
    return nextTask;
  }

  private rollbackFileAndProjection(
    prevRaw: string | null,
    prevLinks: readonly PassageLink[],
  ): void {
    try {
      if (prevRaw === null) {
        fs.rmSync(this.filePath, { force: true });
      } else {
        fs.mkdirSync(path.dirname(this.filePath), { recursive: true });
        writeFileAtomic.sync(this.filePath, prevRaw, { mode: 0o600 });
      }
    } catch {
      // best effort file rollback
    }
    try {
      this.getPassagesEngine()?.replacePassageLinksProjection(prevLinks);
    } catch {
      // best effort projection rollback
    }
  }
}
