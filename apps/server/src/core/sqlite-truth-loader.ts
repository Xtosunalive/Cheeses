import fs from "node:fs";
import type { DecisionEntry, OntologyFile, Relation, SourceDocument } from "@cheeses/shared";
import { assertPathInSandbox } from "../boot/sandbox.js";
import { isBlacklistedRelPath } from "./ignore-paths.js";
import { loadAllConcepts } from "./loader-concepts.js";
import {
  loadDecisionsFile,
  loadOntologyFile,
  loadRelationsFile,
  loadSourcesFile,
  sha256Hex,
} from "./loader-truth.js";
import { resolveDocumentAuthorFromDirs } from "./member-source-dirs.js";
import type { RuntimeConcept, RuntimeDocument } from "./read-model.js";

export interface DiskTruthSnapshot {
  readonly ontology: OntologyFile;
  readonly decisions: DecisionEntry[];
  readonly maxVersion: number;
  readonly concepts: RuntimeConcept[];
  readonly documents: RuntimeDocument[];
  readonly missingDocumentIds: string[];
  readonly activeRelations: Relation[];
  readonly danglingRelations: Relation[];
}

/**
 * Pure read-only loader for rebuilding the derived read model from local YAML/Markdown truth
 * (contract 06 §五): computes ADR-039 orthogonal document flags and detects missing files /
 * dangling relations without performing any disk writes.
 */
export function loadDiskTruthSnapshot(
  libraryRealDir: string,
  defaultOwnerUserId?: string | null,
): DiskTruthSnapshot {
  const rootStat = fs.statSync(libraryRealDir);
  if (!rootStat.isDirectory()) {
    throw new Error("知识库根目录不可用或不是目录。");
  }

  const { file: ontologyFile } = loadOntologyFile(libraryRealDir);
  const { file: relationsFile } = loadRelationsFile(libraryRealDir);
  const { file: sourcesFile } = loadSourcesFile(libraryRealDir);
  const { file: decisionsFile } = loadDecisionsFile(libraryRealDir);
  const loadedConcepts = loadAllConcepts(libraryRealDir);

  let maxVersion = Math.max(ontologyFile.ontology_version, relationsFile.ontology_version);
  const conceptIds = new Set<string>();
  for (const rec of loadedConcepts) {
    conceptIds.add(rec.concept.id);
    if (rec.concept.format_status === "valid" && rec.concept.ontology_version > maxVersion) {
      maxVersion = rec.concept.ontology_version;
    }
  }

  const documents: RuntimeDocument[] = [];
  const missingDocumentIds: string[] = [];
  for (const entry of sourcesFile.documents) {
    const absPath = assertPathInSandbox(libraryRealDir, entry.relative_path);
    if (!fs.existsSync(absPath)) {
      missingDocumentIds.push(entry.id);
      continue;
    }
    const raw = fs.readFileSync(absPath, "utf8");
    const contentHash = sha256Hex(raw);
    const status = contentHash === entry.acknowledged_hash ? "synced" : "drifted";
    const derivedAuthor = resolveDocumentAuthorFromDirs(
      entry.relative_path,
      ontologyFile.member_source_dirs,
      entry.author_user_id,
      defaultOwnerUserId,
    );
    const document: SourceDocument = {
      ...entry,
      source_root: entry.source_root ?? "default",
      mount_status: "mounted",
      excluded_by_blacklist: isBlacklistedRelPath(entry.relative_path, ontologyFile.ignore_paths),
      author_user_id: derivedAuthor.author_user_id,
      author_locked: derivedAuthor.author_locked,
      content_hash: contentHash,
      status,
    };
    documents.push({
      document,
      content_markdown: raw,
      wikilinks: [],
    });
  }

  const activeRelations: Relation[] = [];
  const danglingRelations: Relation[] = [];
  for (const rel of relationsFile.relations) {
    if (!conceptIds.has(rel.source_id) || !conceptIds.has(rel.target_id)) {
      danglingRelations.push(rel);
    } else {
      activeRelations.push(rel);
    }
  }

  return {
    ontology: { ...ontologyFile, ontology_version: maxVersion },
    decisions: decisionsFile.decisions,
    maxVersion,
    concepts: loadedConcepts,
    documents,
    missingDocumentIds,
    activeRelations,
    danglingRelations,
  };
}
