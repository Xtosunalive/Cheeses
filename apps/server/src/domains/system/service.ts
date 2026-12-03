import type { RebuildIndexResponse, SystemStatusResponse } from "@cheeses/shared";
import type { CommandService } from "../../core/command.js";
import type { ReadModelStore } from "../../core/read-model.js";
// Cross-domain consumption goes through the documents facade barrel (ARCHITECTURE §3.2).
import type { DocumentService } from "../documents/index.js";

export class SystemService {
  private readonly store: ReadModelStore;
  private readonly command: CommandService;
  private readonly documents: DocumentService;

  constructor(store: ReadModelStore, command: CommandService, documents: DocumentService) {
    this.store = store;
    this.command = command;
    this.documents = documents;
  }

  /**
   * Boot-time initialization: loads truth files and builds in-memory index + AST discovery.
   * Preserves `meta.loadError` instead of crashing so `/api/system/status` can report
   * anti-fake-zero error states when a truth file is malformed.
   */
  async initializeOnBoot(): Promise<void> {
    const result = await this.store.rebuildFromDisk({
      cleanDanglingRelations: (danglingIds) => this.command.cleanDanglingRelations(danglingIds),
    });
    if (!result.load_error) {
      this.documents.refreshDiscoveryForAllActiveDocuments();
    }
  }

  /**
   * `GET /api/system/status`: returns safe vault summary (basename only, never absolute paths).
   */
  getStatus(): SystemStatusResponse {
    const meta = this.store.getMeta();
    const conceptsSummary = this.store.listConcepts();
    const allDocs = this.store.listDocuments();
    const driftedDocs = allDocs.filter((d) => d.document.status === "drifted").length;

    return {
      library_name: meta.libraryDirName,
      ontology_version: meta.currentOntologyVersion,
      last_scanned_at: meta.lastScannedAt,
      counts: {
        docs: allDocs.length,
        drifted_docs: driftedDocs,
        concepts: conceptsSummary.counts.certified,
        pending_concepts: conceptsSummary.counts.pending,
        invalid_concepts: conceptsSummary.counts.invalid,
        relations: this.store.listRelations().length,
      },
      load_error: meta.loadError,
    };
  }

  /**
   * `POST /api/library/rebuild-index`:
   * Clears in-memory read model, reloads truth files (cascade-cleaning dangling relations via Command),
   * and re-runs AST wikilink discovery across all active documents while respecting `decisions.yaml`.
   */
  async rebuildIndex(): Promise<RebuildIndexResponse> {
    const rebuilt = await this.command.rebuildIndex();
    this.documents.refreshDiscoveryForAllActiveDocuments();
    return rebuilt;
  }
}
