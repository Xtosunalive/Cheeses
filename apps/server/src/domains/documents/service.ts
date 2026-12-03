import fs from "node:fs";
import {
  type AcknowledgeDocumentResponse,
  CheesesError,
  type DocumentDetailResponse,
  type ListDocumentsQuery,
  type ListDocumentsResponse,
  MAX_SOURCE_FILE_BYTES,
  type RegisterDocumentResponse,
  type ScanLibraryResponse,
} from "@cheeses/shared";
import { assertPathInSandbox } from "../../boot/sandbox.js";
import type { CommandService } from "../../core/command.js";
import { sha256Hex } from "../../core/loader-truth.js";
import type { ReadModelStore } from "../../core/read-model.js";
import type { DiscovererPort } from "../discovery/index.js";
import { getDocumentDetailCore } from "./detail.js";
import { scanLibraryCore } from "./scan.js";
import { refreshDiscoveryForAllActiveDocuments, upsertSingleSourceDocument } from "./scanner.js";
import { listDocumentsProjection } from "./tree.js";

/**
 * Documents domain facade (Query side + scan orchestration). Public method signatures are
 * the domain contract; the heavy kernels live in the sibling modules (`scanner` / `scan` /
 * `tree` / `detail`) and all truth writes go exclusively through `CommandService`.
 */
export class DocumentService {
  private readonly libraryRealDir: string;
  private readonly store: ReadModelStore;
  private readonly command: CommandService;
  private readonly discoverer: DiscovererPort;

  constructor(
    libraryRealDir: string,
    store: ReadModelStore,
    command: CommandService,
    discoverer: DiscovererPort,
  ) {
    this.libraryRealDir = libraryRealDir;
    this.store = store;
    this.command = command;
    this.discoverer = discoverer;
  }

  refreshDiscoveryForAllActiveDocuments(): void {
    refreshDiscoveryForAllActiveDocuments(this.libraryRealDir, this.store, this.discoverer);
  }

  /**
   * Registers a single existing `.md` source file in place (zero copy) and refreshes AST discovery.
   */
  async registerAndScanDocument(relativePath: string): Promise<RegisterDocumentResponse> {
    const previousPendingKeys = new Set(this.store.pendingConcepts.keys());

    const document = await upsertSingleSourceDocument(
      this.libraryRealDir,
      this.store,
      this.command,
      relativePath,
    );
    this.refreshDiscoveryForAllActiveDocuments();

    let newlyDiscoveredPendingCount = 0;
    for (const key of this.store.pendingConcepts.keys()) {
      if (!previousPendingKeys.has(key)) {
        newlyDiscoveredPendingCount++;
      }
    }

    return {
      document,
      newly_discovered_pending_count: newlyDiscoveredPendingCount,
    };
  }

  /**
   * Full library scan (`POST /api/library/scan`); kernel in `scan.ts`.
   */
  async scanLibrary(): Promise<ScanLibraryResponse> {
    return scanLibraryCore(this.libraryRealDir, this.store, this.command, this.discoverer);
  }

  /**
   * Acknowledges drift on a source document (`POST /api/documents/:id/acknowledge`):
   * updates `acknowledged_hash` to current disk sha256 (`drifted -> synced`).
   */
  async acknowledgeDocument(id: string): Promise<AcknowledgeDocumentResponse> {
    const runtimeDoc = this.store.getDocumentById(id);
    if (!runtimeDoc) {
      throw new CheesesError(404, "NOT_FOUND", `未找到原始文档 "${id}"。`);
    }

    const absPath = assertPathInSandbox(this.libraryRealDir, runtimeDoc.document.relative_path);
    if (!fs.existsSync(absPath)) {
      throw new CheesesError(
        404,
        "NOT_FOUND",
        `原始文档 "${runtimeDoc.document.relative_path}" 已在磁盘上不存在。`,
        {
          remediation: "请点击「扫描目录」自动清退已缺失文档。",
        },
      );
    }

    const stat = fs.statSync(absPath);
    if (stat.size > MAX_SOURCE_FILE_BYTES) {
      throw new CheesesError(
        413,
        "PAYLOAD_TOO_LARGE",
        `原始文档 "${runtimeDoc.document.relative_path}" 体积超过 10 MB 上限。`,
      );
    }

    const rawMarkdown = fs.readFileSync(absPath, "utf8");
    const currentHash = sha256Hex(rawMarkdown);
    const updatedDoc = await this.command.acknowledgeSourceDocument(id, currentHash);

    this.store.setRuntimeDocument({
      document: updatedDoc,
      content_markdown: rawMarkdown,
      wikilinks: runtimeDoc.wikilinks,
    });
    this.refreshDiscoveryForAllActiveDocuments();

    return { document: updatedDoc };
  }

  listDocuments(query?: ListDocumentsQuery): ListDocumentsResponse {
    return listDocumentsProjection(this.store, this.discoverer, query);
  }

  getDocumentDetail(id: string): DocumentDetailResponse {
    return getDocumentDetailCore(this.libraryRealDir, this.store, this.discoverer, id);
  }
}
